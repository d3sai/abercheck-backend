import type { EventEmitter2 } from '@nestjs/event-emitter';
import { kyivDateTime } from '../../../src/common/kyiv-time';
import { PrismaService } from '../../../src/common/prisma/prisma.service';
import { Currency, Prisma } from '../../../src/generated/prisma/client';
import { OrderEvents } from '../../../src/modules/orders/order.events';
import { RequisitesService } from '../../../src/modules/requisites/requisites.service';

describe('RequisitesService', () => {
  const orderRequisite = {
    create: jest.fn(),
    findMany: jest.fn(),
    aggregate: jest.fn(),
    update: jest.fn(),
  };
  const order = { aggregate: jest.fn(), findUnique: jest.fn() };
  const $executeRaw = jest.fn();
  const $transaction = jest.fn((operations: unknown[]) => Promise.all(operations));
  const prisma = { orderRequisite, order, $executeRaw, $transaction };
  const events = { emit: jest.fn() };
  const service = new RequisitesService(
    prisma as unknown as PrismaService,
    events as unknown as EventEmitter2,
  );

  afterEach(() => jest.resetAllMocks());

  describe('telling what the manager fixed', () => {
    const uliana = { telegramId: 1n, name: 'Уляна' };

    it('should report a new payment as requisites and sum', async () => {
      orderRequisite.create.mockResolvedValue({ id: 1, orderId: 5 });
      order.findUnique.mockResolvedValue({ currency: Currency.UAH });

      await service.addMany(
        5,
        [{ payerName: 'Іван', account: '5168', amount: '700.00', paidAt: null }],
        uliana,
      );

      expect(events.emit).toHaveBeenCalledWith(OrderEvents.ManagerChanged, {
        orderIds: [5],
        codes: ['requisites', 'sum'],
        changes: ['додано оплату: Іван · 5168 · 700 грн'],
        by: uliana,
      });
    });

    it('should report a changed amount with what it was', async () => {
      orderRequisite.findMany.mockResolvedValue([
        {
          id: 3,
          orderId: 8,
          payerName: 'Іван',
          amount: new Prisma.Decimal('700'),
          paidAt: null,
          order: { currency: Currency.UAH },
        },
      ]);
      orderRequisite.update.mockResolvedValue({ id: 3, orderId: 8 });
      $transaction.mockImplementation((operations: unknown[]) => Promise.all(operations));

      await service.setAmounts([{ id: 3, amount: '100' }], uliana);

      expect(events.emit).toHaveBeenCalledWith(OrderEvents.ManagerChanged, {
        orderIds: [8],
        codes: ['sum'],
        changes: ['оплата Іван: 700 грн → 100 грн'],
        by: uliana,
      });
    });

    it('should report a changed payment time with what it was', async () => {
      orderRequisite.findMany.mockResolvedValue([
        {
          id: 3,
          orderId: 8,
          payerName: 'Іван',
          amount: new Prisma.Decimal('700'),
          paidAt: null,
          order: { currency: Currency.UAH },
        },
      ]);
      orderRequisite.update.mockResolvedValue({ id: 3, orderId: 8 });
      $transaction.mockImplementation((operations: unknown[]) => Promise.all(operations));

      await service.setPaidAt([{ id: 3, paidAt: kyivDateTime(2026, 12, 11, 9, 30) }], uliana);

      expect(events.emit).toHaveBeenCalledWith(OrderEvents.ManagerChanged, {
        orderIds: [8],
        codes: ['date', 'time'],
        changes: ['дата оплати Іван: без дати → 09:30 11.12.2026'],
        by: uliana,
      });
    });
  });

  describe('remembering that someone fixed the order', () => {
    it('should stamp the order when payments are added', async () => {
      orderRequisite.create.mockResolvedValue({ id: 1, orderId: 5 });

      await service.addMany(5, [{ payerName: 'X', account: null, amount: '1.00', paidAt: null }], {
        telegramId: 1n,
        name: 'Уляна',
      });

      expect($executeRaw.mock.calls.map((call: unknown[]) => call.slice(2))).toEqual([[[5]]]);
    });

    it('should keep the saved payments when the stamp fails', async () => {
      orderRequisite.create.mockResolvedValue({ id: 1, orderId: 5 });
      $executeRaw.mockRejectedValue(new Error('db hiccup'));

      await expect(
        service.addMany(5, [{ payerName: 'X', account: null, amount: '1.00', paidAt: null }], {
          telegramId: 1n,
          name: 'Уляна',
        }),
      ).resolves.toHaveLength(1);
    });

    it('should stamp the orders whose payment times are corrected', async () => {
      orderRequisite.update.mockResolvedValue({ id: 1, orderId: 6 });
      $transaction.mockImplementation((operations: unknown[]) => Promise.all(operations));

      await service.setPaidAt([{ id: 1, paidAt: new Date('2026-11-04T12:30:00Z') }]);

      expect($executeRaw.mock.calls.map((call: unknown[]) => call.slice(2))).toEqual([[[6]]]);
    });
  });

  describe('setAmounts', () => {
    it('should change the amounts and stamp the manager action', async () => {
      orderRequisite.update.mockResolvedValue({ id: 3, orderId: 8 });
      $transaction.mockImplementation((operations: unknown[]) => Promise.all(operations));

      await service.setAmounts([{ id: 3, amount: '150.00' }]);

      expect(orderRequisite.update).toHaveBeenCalledWith({
        where: { id: 3 },
        data: { amount: '150.00' },
      });
      expect($executeRaw.mock.calls.map((call: unknown[]) => call.slice(2))).toEqual([[[8]]]);
    });
  });

  describe('addMany', () => {
    it('should create one row per item, in order, stamped with who added them', async () => {
      orderRequisite.create.mockImplementation(({ data }: { data: object }) => ({
        id: 1,
        ...data,
      }));
      const items = [
        {
          payerName: 'Носенко Роман',
          account: '5168 7451 7598 8366',
          amount: '4527.00',
          paidAt: new Date('2026-09-07T11:57:00Z'),
        },
        {
          payerName: 'Андріанов Олександр',
          account: '4441 1110 6964 5962',
          amount: '2140.00',
          paidAt: new Date('2026-09-07T11:59:00Z'),
        },
      ];

      const created = await service.addMany(5, items, { telegramId: 111n, name: 'Христина' });

      expect(created).toHaveLength(2);
      expect(orderRequisite.create).toHaveBeenNthCalledWith(1, {
        data: {
          orderId: 5,
          payerName: 'Носенко Роман',
          account: '5168 7451 7598 8366',
          amount: '4527.00',
          paidAt: items[0]!.paidAt,
          addedByTelegramId: 111n,
          addedByName: 'Христина',
        },
      });
      expect(orderRequisite.create).toHaveBeenNthCalledWith(2, {
        data: expect.objectContaining({ orderId: 5, payerName: 'Андріанов Олександр' }) as unknown,
      });
    });

    it('should create nothing for an empty list', async () => {
      const created = await service.addMany(5, [], { telegramId: 111n, name: 'Христина' });

      expect(created).toEqual([]);
      expect(orderRequisite.create).not.toHaveBeenCalled();
    });
  });

  describe('progress', () => {
    it('should sum the payments and the amounts due of the orders', async () => {
      orderRequisite.aggregate.mockResolvedValue({ _sum: { amount: new Prisma.Decimal('80000') } });
      order.aggregate.mockResolvedValue({ _sum: { amountDue: new Prisma.Decimal('200000') } });

      const { paid, due } = await service.progress([10, 11]);

      expect(orderRequisite.aggregate).toHaveBeenCalledWith({
        where: { orderId: { in: [10, 11] } },
        _sum: { amount: true },
      });
      expect(order.aggregate).toHaveBeenCalledWith({
        where: { id: { in: [10, 11] } },
        _sum: { amountDue: true },
      });
      expect([paid.toFixed(2), due.toFixed(2)]).toEqual(['80000.00', '200000.00']);
    });

    it('should count nothing as zero', async () => {
      orderRequisite.aggregate.mockResolvedValue({ _sum: { amount: null } });
      order.aggregate.mockResolvedValue({ _sum: { amountDue: null } });

      const { paid, due } = await service.progress([10]);

      expect([paid.toFixed(2), due.toFixed(2)]).toEqual(['0.00', '0.00']);
    });
  });

  describe('list', () => {
    it("should list an order's requisites in chronological order", async () => {
      orderRequisite.findMany.mockResolvedValue([{ id: 1 }]);

      const result = await service.list(5);

      expect(orderRequisite.findMany).toHaveBeenCalledWith({
        where: { orderId: 5 },
        orderBy: [{ paidAt: 'asc' }, { id: 'asc' }],
      });
      expect(result).toEqual([{ id: 1 }]);
    });
  });
});
