import type { Manager } from '../../src/generated/prisma/client';
import {
  Currency,
  MatchType,
  OrderChannel,
  OrderStatus,
  type Prisma,
} from '../../src/generated/prisma/client';
import {
  type FinanceAttention,
  FinanceCenterService,
} from '../../src/modules/finance-center/finance-center.service';
import { markManagerActed } from '../../src/modules/orders/order-ledger';
import {
  createIntegrationContext,
  createTestManager,
  deleteManagers,
  deleteOrders,
  type IntegrationContext,
  testOrderNumber,
} from './setup';

const DAY = 86_400_000;

describe('FinanceCenterService.attention (integration)', () => {
  let ctx: IntegrationContext;
  let center: FinanceCenterService;
  let manager: Manager;
  const now = new Date();
  const ago = (days: number) => new Date(now.getTime() - days * DAY);
  const orderIds: number[] = [];
  const paymentIds: number[] = [];

  beforeAll(async () => {
    ctx = await createIntegrationContext();
    center = new FinanceCenterService(ctx.prisma, null as never, null as never, null as never);
    manager = await createTestManager(ctx.prisma);
  });

  afterAll(async () => {
    await ctx.prisma.payment.deleteMany({ where: { id: { in: paymentIds } } });
    await deleteOrders(ctx.prisma, orderIds);
    await deleteManagers(ctx.prisma, [manager.id]);
    await ctx.close();
  });

  const order = async (data: Partial<Prisma.OrderUncheckedCreateInput>) => {
    const number = testOrderNumber();
    const created = await ctx.prisma.order.create({
      data: {
        orderNumber: number,
        baseNumber: number,
        clientName: 'test',
        amountDue: '100',
        managerId: manager.id,
        ...data,
      },
    });
    orderIds.push(created.id);
    return created;
  };

  const payment = async (data: Partial<Prisma.PaymentUncheckedCreateInput>) => {
    const created = await ctx.prisma.payment.create({
      data: {
        externalTransactionId: `integration-test-${Date.now()}-${paymentIds.length}`,
        amount: '100',
        paidAt: now,
        matchType: MatchType.MANUAL,
        ...data,
      },
    });
    paymentIds.push(created.id);
    return created;
  };

  const group = (attention: FinanceAttention, key: string) =>
    attention.myTurn.find((candidate) => candidate.key === key)!;
  const ids = (items: { id: number }[]) => items.map((item) => item.id);

  it('should keep the last 14 days of unreconciled requisites and count the older ones', async () => {
    const before = await center.attention(now);
    const fresh = await order({ channel: OrderChannel.REQUISITES, createdAt: ago(3) });
    const old = await order({ channel: OrderChannel.REQUISITES, createdAt: ago(20) });
    const done = await order({
      channel: OrderChannel.REQUISITES,
      createdAt: ago(2),
      verifiedAt: ago(1),
    });

    const after = await center.attention(now);
    expect(ids(group(after, 'requisites').items)).toContain(fresh.id);
    expect(ids(group(after, 'requisites').items)).not.toContain(old.id);
    expect(ids(group(after, 'requisites').items)).not.toContain(done.id);
    expect(group(after, 'requisites').olderCount - group(before, 'requisites').olderCount).toBe(1);

    const all = await center.attention(now, 'requisites');
    expect(ids(group(all, 'requisites').items)).toContain(old.id);
  });

  it('should wait for the manager after a problem and come back once he fixed the order', async () => {
    const waiting = await order({
      channel: OrderChannel.CASH,
      createdAt: ago(3),
      problem: 'date',
      problemAt: ago(2),
    });
    const fixed = await order({
      channel: OrderChannel.CASH,
      createdAt: ago(3),
      problem: 'date',
      problemAt: ago(2),
      managerActedAt: ago(1),
    });

    const attention = await center.attention(now);
    expect(ids(attention.waitingManager.items)).toContain(waiting.id);
    expect(ids(group(attention, 'cash').items)).not.toContain(waiting.id);
    expect(ids(group(attention, 'cash').items)).toContain(fixed.id);
    expect(ids(attention.waitingManager.items)).not.toContain(fixed.id);
    expect(attention.waitingManager.items.find((item) => item.id === waiting.id)?.problems).toEqual(
      ['date'],
    );
  });

  it('should show the manager comment and when the manager acted', async () => {
    const actedAt = ago(1);
    const fixed = await order({
      channel: OrderChannel.CASH,
      createdAt: ago(3),
      comment: 'Передав Олені',
      problem: 'cash',
      problemAt: ago(2),
      managerActedAt: actedAt,
    });

    const attention = await center.attention(now);
    const item = group(attention, 'cash').items.find((candidate) => candidate.id === fixed.id);
    expect(item?.comment).toBe('Передав Олені');
    expect(item?.managerActedAt).toBe(actedAt.toISOString());
    expect(group(attention, 'requisites').title).toBe('Чужі реквізити і заборгованості');
  });

  it('should list what the manager fixed after the problem and which reasons are closed', async () => {
    const flagged = await order({
      channel: OrderChannel.CASH,
      createdAt: ago(3),
      problem: 'date,sum',
      problemAt: ago(2),
    });
    await ctx.prisma.orderFix.createMany({
      data: [
        { orderId: flagged.id, codes: ['date'], changes: ['old'], createdAt: ago(3) },
        {
          orderId: flagged.id,
          codes: ['sum'],
          changes: ['сума 1 → 2'],
          byName: 'Уляна',
          createdAt: ago(1),
        },
      ],
    });

    const attention = await center.attention(now);
    const item = attention.waitingManager.items.find((candidate) => candidate.id === flagged.id);
    expect(item?.fixedCodes).toEqual(['sum']);
    expect(item?.fixes).toEqual([
      { codes: ['sum'], changes: ['сума 1 → 2'], byName: 'Уляна', at: ago(1).toISOString() },
    ]);
  });

  it('should list orders paid to our account until the bank brings the money', async () => {
    const waiting = await order({ channel: OrderChannel.OUR_ACCOUNT, paidAt: ago(1) });
    const paid = await order({
      channel: OrderChannel.OUR_ACCOUNT,
      paidAt: ago(1),
      status: OrderStatus.PAID,
    });
    const foreign = await order({
      channel: OrderChannel.FOREIGN,
      currency: Currency.EUR,
      paidAt: ago(1),
    });

    const attention = await center.attention(now);
    expect(ids(attention.awaitingBank.items)).toContain(waiting.id);
    expect(ids(attention.awaitingBank.items)).not.toContain(paid.id);
    expect(ids(group(attention, 'foreign').items)).toContain(foreign.id);

    const reconciled = await order({
      channel: OrderChannel.FOREIGN,
      currency: Currency.EUR,
      paidAt: ago(1),
      verifiedAt: ago(0.5),
    });
    const after = await center.attention(now);
    expect(ids(group(after, 'foreign').items)).not.toContain(reconciled.id);
    expect(ids(after.awaitingBank.items)).not.toContain(foreign.id);
  });

  it('should flag a fresh match to an order much older than the payment until it is reviewed', async () => {
    const stale = await order({ createdAt: ago(40) });
    const flagged = await payment({ orderId: stale.id, matchType: MatchType.MATCHED_BY_PROVIDER });
    const reviewed = await payment({
      orderId: stale.id,
      matchType: MatchType.MATCHED_BY_PROVIDER,
      reviewedAt: now,
      reviewedByName: 'test',
    });

    const attention = await center.attention(now);
    expect(ids(attention.oldOrders.items)).toContain(flagged.id);
    expect(ids(attention.oldOrders.items)).not.toContain(reviewed.id);
    expect(attention.oldOrders.items.find((item) => item.id === flagged.id)?.orderNumber).toBe(
      stale.orderNumber,
    );
  });

  it('should suggest the only order of our account with the same sum paid the same day', async () => {
    const unknown = await payment({ amount: '1234.56' });
    const candidate = await order({
      channel: OrderChannel.OUR_ACCOUNT,
      amountDue: '1234.56',
      paidAt: now,
    });

    let attention = await center.attention(now);
    let item = attention.questionable.items.find((entry) => entry.id === unknown.id);
    expect(item?.suggestedOrderNumber).toBe(candidate.orderNumber);

    await order({ channel: OrderChannel.OUR_ACCOUNT, amountDue: '1234.56', paidAt: now });
    attention = await center.attention(now);
    item = attention.questionable.items.find((entry) => entry.id === unknown.id);
    expect(item?.suggestedOrderNumber).toBeNull();
  });

  it('should keep a flagged order with the manager until its reasons are fixed, whatever he edits', async () => {
    const flagged = await order({
      channel: OrderChannel.CASH,
      createdAt: ago(3),
      problem: 'date',
      problemAt: ago(1),
    });

    await markManagerActed(ctx.prisma, [flagged.id]);

    const attention = await center.attention(now);
    expect(ids(attention.waitingManager.items)).toContain(flagged.id);
    expect(ids(group(attention, 'cash').items)).not.toContain(flagged.id);
  });

  it('should leave a debt the bank is already paying in parts out of «Очікує зарахування»', async () => {
    const partial = await order({
      channel: OrderChannel.OUR_ACCOUNT,
      paidAt: ago(30),
      status: OrderStatus.PARTIALLY_PAID,
    });

    const attention = await center.attention(now);
    expect(ids(attention.awaitingBank.items)).not.toContain(partial.id);
  });

  it('should show the newest questionable payment even when more than 200 older ones wait', async () => {
    const stamp = Date.now();
    await ctx.prisma.payment.createMany({
      data: Array.from({ length: 201 }, (_, index) => ({
        externalTransactionId: `integration-test-bulk-${stamp}-${index}`,
        amount: '1',
        paidAt: ago(10),
        matchType: MatchType.MANUAL,
      })),
    });
    const bulk = await ctx.prisma.payment.findMany({
      where: { externalTransactionId: { startsWith: `integration-test-bulk-${stamp}-` } },
      select: { id: true },
    });
    paymentIds.push(...bulk.map((row) => row.id));
    const fresh = await payment({ amount: '77.00', paidAt: now });

    const attention = await center.attention(now);
    expect(ids(attention.questionable.items)).toContain(fresh.id);
  });

  it('should keep 14 days of orders awaiting the bank and count the older ones', async () => {
    const before = await center.attention(now);
    const fresh = await order({ channel: OrderChannel.OUR_ACCOUNT, paidAt: ago(2) });
    const stale = await order({ channel: OrderChannel.OUR_ACCOUNT, paidAt: ago(20) });

    const after = await center.attention(now);
    expect(ids(after.awaitingBank.items)).toContain(fresh.id);
    expect(ids(after.awaitingBank.items)).not.toContain(stale.id);
    expect(after.awaitingBank.olderCount - before.awaitingBank.olderCount).toBe(1);

    const all = await center.attention(now, 'awaiting');
    expect(ids(all.awaitingBank.items)).toContain(stale.id);
  });

  it('should wait for «Оплачено» before a foreign FOP order needs reconciling', async () => {
    const unpaid = await order({ channel: OrderChannel.FOREIGN_FOP });
    const paid = await order({ channel: OrderChannel.FOREIGN_FOP, paidAt: ago(1) });

    const requisites = group(await center.attention(now), 'requisites');
    expect(ids(requisites.items)).not.toContain(unpaid.id);
    expect(ids(requisites.items)).toContain(paid.id);
  });

  it('should show the oldest debts on request and say how many did not fit', async () => {
    const stamp = Date.now();
    await ctx.prisma.order.createMany({
      data: Array.from({ length: 1001 }, (_, index) => ({
        orderNumber: `bulk-${stamp}-${index}`,
        baseNumber: `bulk-${stamp}-${index}`,
        clientName: 'test',
        amountDue: '1',
        managerId: manager.id,
        channel: OrderChannel.OUR_ACCOUNT,
        paidAt: ago(30 + index / 100),
      })),
    });
    const bulk = await ctx.prisma.order.findMany({
      where: { orderNumber: { startsWith: `bulk-${stamp}-` } },
      select: { id: true },
    });
    orderIds.push(...bulk.map((row) => row.id));
    const total = await ctx.prisma.order.count({
      where: {
        channel: OrderChannel.OUR_ACCOUNT,
        status: OrderStatus.AWAITING_PAYMENT,
        paidAt: { not: null },
      },
    });

    const all = await center.attention(now, 'awaiting');
    expect(all.awaitingBank.items).toHaveLength(1000);
    expect(all.awaitingBank.olderCount).toBe(total - 1000);
  });
});
