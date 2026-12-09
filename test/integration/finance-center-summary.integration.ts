import type { Manager } from '../../src/generated/prisma/client';
import {
  Currency,
  MatchType,
  OrderChannel,
  OrderStatus,
  Prisma,
} from '../../src/generated/prisma/client';
import {
  type FinanceSummary,
  FinanceCenterService,
  type Totals,
} from '../../src/modules/finance-center/finance-center.service';
import {
  createIntegrationContext,
  createTestManager,
  deleteManagers,
  deleteOrders,
  type IntegrationContext,
  testOrderNumber,
} from './setup';

// A period no real data lives in, so the period totals are exactly what this test creates; the
// totals without a period (outstanding, questionable) are compared before and after.
const start = new Date('2099-01-01T00:00:00+02:00');
const end = new Date('2099-01-02T00:00:00+02:00');
const inPeriod = new Date('2099-01-01T12:00:00+02:00');

const amountOf = (totals: Totals[], currency: Currency): Prisma.Decimal =>
  new Prisma.Decimal(totals.find((total) => total.currency === currency)?.amount ?? '0');
const countOf = (totals: Totals[], currency: Currency): number =>
  totals.find((total) => total.currency === currency)?.count ?? 0;

describe('FinanceCenterService.summary (integration)', () => {
  let ctx: IntegrationContext;
  let center: FinanceCenterService;
  let manager: Manager;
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
        amountDue: '0',
        managerId: manager.id,
        createdAt: inPeriod,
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
        amount: '0',
        paidAt: inPeriod,
        matchType: MatchType.MANUAL,
        ...data,
      },
    });
    paymentIds.push(created.id);
    return created;
  };

  it('should split plan, fact, reconciliation, debt and questionable money by currency', async () => {
    const before: FinanceSummary = await center.summary({ start, end });

    const ours = await order({ amountDue: '1000', channel: OrderChannel.OUR_ACCOUNT });
    await order({
      amountDue: '500',
      channel: OrderChannel.CASH,
      clientName: 'Оплата готівкою',
      verifiedAt: inPeriod,
    });
    await order({
      amountDue: '100',
      currency: Currency.EUR,
      channel: OrderChannel.FOREIGN,
    });
    await order({ amountDue: '777', status: OrderStatus.CANCELLED });
    await payment({
      amount: '600',
      orderId: ours.id,
      receivingAccount: 'integration-test ФОП А',
      matchType: MatchType.MATCHED_BY_PROVIDER,
    });
    await ctx.prisma.order.update({
      where: { id: ours.id },
      data: { status: OrderStatus.PARTIALLY_PAID },
    });
    await payment({
      amount: '100',
      currency: Currency.EUR,
      receivingAccount: 'integration-test ТОВ EUR',
    });
    await payment({ amount: '50' });
    await payment({
      amount: '70',
      dismissedAt: inPeriod,
      dismissedByName: 'test',
      dismissReason: 'x',
    });

    const after = await center.summary({ start, end });

    expect(amountOf(after.planned, Currency.UAH).toFixed(2)).toBe('1500.00');
    expect(amountOf(after.planned, Currency.EUR).toFixed(2)).toBe('100.00');
    expect(amountOf(after.received, Currency.UAH).toFixed(2)).toBe('720.00');
    expect(amountOf(after.received, Currency.EUR).toFixed(2)).toBe('100.00');
    expect(amountOf(after.verified, Currency.UAH).toFixed(2)).toBe('500.00');
    expect(
      amountOf(after.outstanding, Currency.UAH)
        .minus(amountOf(before.outstanding, Currency.UAH))
        .toFixed(2),
    ).toBe('400.00');
    expect(
      amountOf(after.outstanding, Currency.EUR)
        .minus(amountOf(before.outstanding, Currency.EUR))
        .toFixed(2),
    ).toBe('100.00');
    expect(
      amountOf(after.questionable, Currency.UAH)
        .minus(amountOf(before.questionable, Currency.UAH))
        .toFixed(2),
    ).toBe('50.00');
    expect(
      countOf(after.questionable, Currency.UAH) - countOf(before.questionable, Currency.UAH),
    ).toBe(1);
    expect(
      amountOf(after.questionable, Currency.EUR)
        .minus(amountOf(before.questionable, Currency.EUR))
        .toFixed(2),
    ).toBe('100.00');
    expect(after.byAccount).toContainEqual({
      account: 'integration-test ФОП А',
      currency: Currency.UAH,
      count: 1,
      amount: '600.00',
    });
  });
});
