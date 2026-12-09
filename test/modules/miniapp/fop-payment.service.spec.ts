import { ApiError } from '../../../src/common/api-error';
import {
  type Manager,
  OrderChannel,
  OrderType,
  Prisma,
} from '../../../src/generated/prisma/client';
import type { TelegramFileRef } from '../../../src/modules/attachments/attachments.service';
import {
  type FopPaymentPlan,
  FopPaymentService,
} from '../../../src/modules/miniapp/fop-payment.service';

const manager = { id: 7, telegramId: 5000000000n, name: 'Христина' } as Manager;
const receipt: TelegramFileRef = {
  fileId: 'f1',
  filename: 'receipt.pdf',
  mimeType: 'application/pdf',
  size: 100,
  kind: 'document',
};

const plan = (overrides: Partial<FopPaymentPlan> = {}): FopPaymentPlan => ({
  number: '0000-078381',
  amount: new Prisma.Decimal('2000.00'),
  fop: 'ФОП Гук В.С',
  officialDocs: true,
  paidAt: new Date('2026-12-08T10:30:00Z'),
  comment: null,
  warnings: [],
  ...overrides,
});

const statusOf = (error: unknown) => (error instanceof ApiError ? error.getStatus() : null);

describe('FopPaymentService', () => {
  const finance = { fops: jest.fn() };
  const orders = { findWithBalance: jest.fn(), create: jest.fn() };
  const notifier = { notify: jest.fn() };
  const service = new FopPaymentService(finance as never, orders as never, notifier as never);

  const project = (name: string | null) =>
    finance.fops.mockResolvedValue({
      limitsEnabled: true,
      limitsStatus: 'ok',
      project: name,
      fops: [
        { fopId: 1, label: 'ФОП Гук В.С', leftMonthWithReserve: '150000.00' },
        { fopId: 2, label: 'ТОВ Абертайм', leftMonthWithReserve: null },
      ],
    });

  beforeEach(() => {
    project('Abertime');
    orders.findWithBalance.mockResolvedValue(null);
    orders.create.mockImplementation((_id: number, dto: object) => ({ id: 10, ...dto }));
  });

  afterEach(() => jest.resetAllMocks());

  describe('access', () => {
    it('should offer the form with the cap and the FOPs of the project', async () => {
      await expect(service.access(manager)).resolves.toEqual({
        allowed: true,
        maxAmount: '2000.00',
        fops: [
          { label: 'ФОП Гук В.С', leftMonthWithReserve: '150000.00' },
          { label: 'ТОВ Абертайм', leftMonthWithReserve: null },
        ],
      });
      expect(finance.fops).toHaveBeenCalledWith(5000000000);
    });

    it('should keep the request when finance does not answer', async () => {
      finance.fops.mockRejectedValue(new Error('timeout'));

      await expect(service.access(manager)).resolves.toEqual({
        allowed: false,
        maxAmount: null,
        fops: [],
      });
    });

    it('should keep the request for a project without the right', async () => {
      project('Інший');

      await expect(service.access(manager)).resolves.toMatchObject({ allowed: false });
    });
  });

  describe('assertAllowed', () => {
    it('should accept a sum at the cap', async () => {
      await expect(service.assertAllowed(manager, plan())).resolves.toBeUndefined();
    });

    it('should refuse a sum over the cap even when the form was bypassed', async () => {
      const error: unknown = await service
        .assertAllowed(manager, plan({ amount: new Prisma.Decimal('2000.01') }))
        .catch((caught: unknown) => caught);

      expect(statusOf(error)).toBe(422);
    });

    it('should refuse a FOP that is not of the project', async () => {
      const error: unknown = await service
        .assertAllowed(manager, plan({ fop: 'ФОП Чужий' }))
        .catch((caught: unknown) => caught);

      expect(statusOf(error)).toBe(422);
    });

    it('should refuse a manager whose project has no right', async () => {
      project(null);

      const error: unknown = await service
        .assertAllowed(manager, plan())
        .catch((caught: unknown) => caught);

      expect(statusOf(error)).toBe(403);
    });

    it('should let a Rozetka manager of Abertime send any sum', async () => {
      await expect(
        service.assertAllowed(
          { ...manager, rozetka: true },
          plan({ amount: new Prisma.Decimal('95000') }),
        ),
      ).resolves.toBeUndefined();
    });

    it('should let a project without a cap send any sum', async () => {
      project('Awarder');

      await expect(
        service.assertAllowed(manager, plan({ amount: new Prisma.Decimal('95000') })),
      ).resolves.toBeUndefined();
    });
  });

  describe('create', () => {
    it('should create an order to our account and send the receipt to the admins without verify buttons', async () => {
      const result = await service.create(manager, plan({ comment: 'терміново' }), [receipt]);

      expect(orders.create).toHaveBeenCalledWith(
        7,
        {
          orderNumber: '0000-078381',
          clientName: 'ФОП Гук В.С',
          amountDue: '2000.00',
          orderType: OrderType.REGULAR,
          channel: OrderChannel.OUR_ACCOUNT,
          ourFop: 'ФОП Гук В.С',
          paidAt: new Date('2026-12-08T10:30:00Z'),
          comment: 'Скидання оплати · оф. документи: так · терміново',
        },
        { notify: false },
      );
      expect(notifier.notify).toHaveBeenCalledWith(
        expect.objectContaining({ id: 10 }),
        manager,
        [receipt],
        expect.stringContaining('Скидання оплати'),
        [],
      );
      expect(result).toEqual({ orderNumbers: ['0000-078381'], skipped: [] });
    });

    it('should not accept without a receipt', async () => {
      const error: unknown = await service
        .create(manager, plan(), [])
        .catch((caught: unknown) => caught);

      expect(statusOf(error)).toBe(422);
      expect(orders.create).not.toHaveBeenCalled();
    });

    it('should send a number the system already has to the request instead', async () => {
      orders.findWithBalance.mockResolvedValue({ order: { id: 3 } });

      const error: unknown = await service
        .create(manager, plan(), [receipt])
        .catch((caught: unknown) => caught);

      expect(statusOf(error)).toBe(409);
      expect(orders.create).not.toHaveBeenCalled();
    });

    it('should check the right again at «Прийняти»', async () => {
      project('Інший');

      const error: unknown = await service
        .create(manager, plan(), [receipt])
        .catch((caught: unknown) => caught);

      expect(statusOf(error)).toBe(403);
    });
  });

  it('should refuse a taken number already when the card is made, before any receipt', async () => {
    orders.findWithBalance.mockResolvedValue({ order: { id: 3 } });

    const error: unknown = await service.preview(plan()).catch((caught: unknown) => caught);

    expect(statusOf(error)).toBe(409);
  });

  it('should keep the created order when the notice fails, so a retry does not mislead', async () => {
    notifier.notify.mockRejectedValue(new Error('getFile failed'));

    await expect(service.create(manager, plan(), [receipt])).resolves.toMatchObject({
      orderNumbers: ['0000-078381'],
      note: expect.stringContaining('0000-078381') as unknown,
    });
  });

  it('should say finance is unreachable instead of sending the manager to a request', async () => {
    finance.fops.mockRejectedValue(new Error('timeout'));

    const error: unknown = await service
      .assertAllowed(manager, plan())
      .catch((caught: unknown) => caught);

    expect(statusOf(error)).toBe(503);
  });

  it('should match a FOP whose finance label has stray spaces', async () => {
    finance.fops.mockResolvedValue({
      limitsEnabled: true,
      limitsStatus: 'ok',
      project: 'Awarder',
      fops: [{ fopId: 1, label: 'ФОП Гук В.С ', leftMonthWithReserve: null }],
    });

    await expect(service.assertAllowed(manager, plan())).resolves.toBeUndefined();
  });

  it('should write the cap the way managers read money', async () => {
    const error: unknown = await service
      .assertAllowed(manager, plan({ amount: new Prisma.Decimal('2500') }))
      .catch((caught: unknown) => caught);

    expect((error as ApiError).message).toContain('до 2 000 грн');
  });

  it('should show the card with every field the manager gave', async () => {
    const { html } = await service.preview(plan());

    expect(html).toContain('Скидання оплати');
    expect(html).toContain('0000-078381');
    expect(html).toContain('ФОП Гук В.С');
    expect(html).toContain('Офіційні документи: так');
  });
});
