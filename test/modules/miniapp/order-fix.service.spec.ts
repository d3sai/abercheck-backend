import { HttpStatus } from '@nestjs/common';
import type { ApiErrorBody } from '../../../src/common/api-error';
import { ApiError } from '../../../src/common/api-error';
import type { PrismaService } from '../../../src/common/prisma/prisma.service';
import { Currency, type Manager, Prisma } from '../../../src/generated/prisma/client';
import type { AttachmentsService } from '../../../src/modules/attachments/attachments.service';
import { OrderFixService } from '../../../src/modules/miniapp/order-fix.service';
import type { RequestCompletionService } from '../../../src/modules/miniapp/request-completion.service';
import type { OrdersService } from '../../../src/modules/orders/orders.service';
import type { RequisitesService } from '../../../src/modules/requisites/requisites.service';

const manager = { id: 4, telegramId: 555n, name: 'Уляна' } as Manager;
const initiator = { telegramId: 555n, name: 'Уляна' };

const failure = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) {
      const body = error.getResponse() as ApiErrorBody;
      return { status: body.statusCode, code: body.code, message: body.message };
    }
    throw error;
  }
  throw new Error('expected a failure');
};

describe('OrderFixService', () => {
  const prisma = {
    order: { findUnique: jest.fn() },
    financeRequestCard: { findFirst: jest.fn() },
  };
  const orders = { update: jest.fn() };
  const requisites = { forOrders: jest.fn(), progress: jest.fn() };
  const completion = { editPaymentAmounts: jest.fn(), syncClosing: jest.fn() };
  const attachments = { save: jest.fn() };
  const service = new OrderFixService(
    prisma as unknown as PrismaService,
    orders as unknown as OrdersService,
    requisites as unknown as RequisitesService,
    completion as unknown as RequestCompletionService,
    attachments as unknown as AttachmentsService,
  );

  const order = (patch: Record<string, unknown> = {}) => ({
    id: 8,
    orderNumber: '0000-1',
    clientName: 'Оплата готівкою',
    currency: Currency.UAH,
    amountDue: new Prisma.Decimal('123'),
    paidAt: null,
    comment: null,
    sheetUrl: null,
    period: null,
    problem: 'sum',
    managerId: 4,
    ...patch,
  });

  beforeEach(() => {
    prisma.order.findUnique.mockResolvedValue(order());
    prisma.financeRequestCard.findFirst.mockResolvedValue(null);
  });

  afterEach(() => jest.resetAllMocks());

  describe('view', () => {
    it("should show the request's rows and progress for its second order", async () => {
      prisma.financeRequestCard.findFirst.mockResolvedValue({ requestId: 'r1', orderIds: [7, 8] });
      requisites.forOrders.mockResolvedValue([
        {
          id: 3,
          orderId: 7,
          payerName: 'Іван',
          account: null,
          amount: new Prisma.Decimal('100'),
          paidAt: null,
        },
      ]);
      requisites.progress.mockResolvedValue({
        paid: new Prisma.Decimal('100'),
        due: new Prisma.Decimal('223'),
      });

      const view = await service.view(manager, 8);

      expect(prisma.financeRequestCard.findFirst).toHaveBeenCalledWith({
        where: { orderIds: { has: 8 }, managerId: 4 },
      });
      expect(requisites.forOrders).toHaveBeenCalledWith([7, 8]);
      expect(requisites.progress).toHaveBeenCalledWith([7, 8]);
      expect(view).toMatchObject({
        id: 8,
        problems: ['sum'],
        amountDue: '123.00',
        requestId: 'r1',
        requisites: [{ id: 3, payerName: 'Іван', account: null, amount: '100.00', paidAt: null }],
        progress: { paid: '100.00', due: '223.00' },
      });
    });

    it('should offer only the reasons that are not fixed yet', async () => {
      prisma.order.findUnique.mockResolvedValue(
        order({
          problem: 'date,sum',
          problemAt: new Date('2026-12-11T10:00:00Z'),
          fixes: [{ codes: ['sum'], createdAt: new Date('2026-12-11T11:00:00Z') }],
        }),
      );

      const view = await service.view(manager, 8);

      expect(view).toMatchObject({ problems: ['date'], fixed: ['sum'] });
    });

    it('should leave rows out of an order without a request', async () => {
      const view = await service.view(manager, 8);

      expect(view).toMatchObject({ requestId: null, requisites: null, progress: null });
    });

    it("should hide another manager's order", async () => {
      prisma.order.findUnique.mockResolvedValue(order({ managerId: 9 }));

      expect(await failure(service.view(manager, 8))).toMatchObject({
        status: HttpStatus.NOT_FOUND,
        code: 'not-found',
      });
    });
  });

  describe('fix', () => {
    it('should refuse a field the financier did not flag', async () => {
      prisma.order.findUnique.mockResolvedValue(order({ problem: 'date' }));

      expect(await failure(service.fix(manager, 8, { amountDue: '150' }))).toMatchObject({
        status: HttpStatus.BAD_REQUEST,
        code: 'not-flagged',
      });
      expect(orders.update).not.toHaveBeenCalled();
    });

    it('should refuse when no problem is flagged', async () => {
      prisma.order.findUnique.mockResolvedValue(order({ problem: null }));

      expect(await failure(service.fix(manager, 8, { amountDue: '150' }))).toEqual({
        status: HttpStatus.CONFLICT,
        code: 'no-problem',
        message: 'Фінансист не позначав проблем',
      });
    });

    it('should change the order sum and the payment amounts', async () => {
      prisma.financeRequestCard.findFirst.mockResolvedValue({ requestId: 'r1', orderIds: [7, 8] });
      requisites.forOrders.mockResolvedValue([]);
      requisites.progress.mockResolvedValue({
        paid: new Prisma.Decimal('150'),
        due: new Prisma.Decimal('150'),
      });

      const view = await service.fix(manager, 8, {
        amountDue: '150',
        amounts: [{ id: 3, amount: '150' }],
      });

      expect(orders.update).toHaveBeenCalledWith('0000-1', { amountDue: '150' }, initiator);
      expect(completion.editPaymentAmounts).toHaveBeenCalledWith(manager, 'r1', [
        { id: 3, amount: '150' },
      ]);
      expect(view).toMatchObject({ id: 8, requestId: 'r1' });
    });

    it('should re-sync the request when only the order sum changed', async () => {
      const card = { requestId: 'r1', orderIds: [7, 8] };
      prisma.financeRequestCard.findFirst.mockResolvedValue(card);
      requisites.forOrders.mockResolvedValue([]);
      requisites.progress.mockResolvedValue({
        paid: new Prisma.Decimal('100'),
        due: new Prisma.Decimal('250'),
      });

      await service.fix(manager, 8, { amountDue: '250' });

      expect(orders.update).toHaveBeenCalledWith('0000-1', { amountDue: '250' }, initiator);
      expect(completion.editPaymentAmounts).not.toHaveBeenCalled();
      expect(completion.syncClosing).toHaveBeenCalledWith(card);
    });

    it('should check the payments before it changes the order sum', async () => {
      prisma.financeRequestCard.findFirst.mockResolvedValue({ requestId: 'r1', orderIds: [7, 8] });
      completion.editPaymentAmounts.mockRejectedValue(new Error('not this request'));

      await expect(
        service.fix(manager, 8, { amountDue: '150', amounts: [{ id: 99, amount: '150' }] }),
      ).rejects.toThrow('not this request');
      expect(orders.update).not.toHaveBeenCalled();
    });

    it('should refuse amounts on an order without a request', async () => {
      expect(
        await failure(service.fix(manager, 8, { amounts: [{ id: 3, amount: '150' }] })),
      ).toMatchObject({ status: HttpStatus.BAD_REQUEST, code: 'invalid-request' });
      expect(completion.editPaymentAmounts).not.toHaveBeenCalled();
    });

    it('should write the comment for a payee problem', async () => {
      prisma.order.findUnique.mockResolvedValue(order({ problem: 'payee' }));

      await service.fix(manager, 8, { comment: 'ФОП Іванов' });

      expect(orders.update).toHaveBeenCalledWith('0000-1', { comment: 'ФОП Іванов' }, initiator);
    });

    it('should take the requisites into the comment of an order without a request', async () => {
      prisma.order.findUnique.mockResolvedValue(order({ problem: 'requisites' }));

      await service.fix(manager, 8, { comment: 'Картка 5168 7451' });

      expect(orders.update).toHaveBeenCalledWith(
        '0000-1',
        { comment: 'Картка 5168 7451' },
        initiator,
      );
    });

    it('should refuse an empty body', async () => {
      expect(await failure(service.fix(manager, 8, {}))).toEqual({
        status: HttpStatus.BAD_REQUEST,
        code: 'invalid-request',
        message: 'Ви нічого не змінили.',
      });
    });

    it("should hide another manager's order", async () => {
      prisma.order.findUnique.mockResolvedValue(order({ managerId: 9 }));

      expect(await failure(service.fix(manager, 8, { amountDue: '150' }))).toMatchObject({
        status: HttpStatus.NOT_FOUND,
      });
      expect(orders.update).not.toHaveBeenCalled();
    });
  });

  describe('addFiles', () => {
    const file = { originalname: 'receipt.pdf' } as Express.Multer.File;

    it('should attach to the order', async () => {
      attachments.save.mockResolvedValue([{ id: 1 }]);

      expect(await service.addFiles(manager, 8, [file])).toEqual({ attached: 1 });
      expect(attachments.save).toHaveBeenCalledWith(
        expect.objectContaining({ id: 8 }),
        [file],
        initiator,
        true,
      );
    });

    it('should refuse no files', async () => {
      expect(await failure(service.addFiles(manager, 8, []))).toMatchObject({
        status: HttpStatus.BAD_REQUEST,
        code: 'no-files',
      });
    });
  });
});
