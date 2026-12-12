import { OrderChannel, OrderStatus, PaymentHoldReason } from '../../../src/generated/prisma/client';
import { holdReasonFor, numberLooksLikeDate } from '../../../src/modules/payments/payment-hold';

describe('numberLooksLikeDate', () => {
  it.each([
    ['0000-031126', 'Оплата за 03.11.26'],
    ['0000-031126', 'оплата 03.11.2026 рахунок'],
    ['0000-031126', 'за 03-11-26'],
    ['0000-031126', 'за 03/11/26'],
    ['0000-31126', 'за 3.11.26'],
    ['0003112026', 'від 03.11.2026'],
    ['0000-031126(1)', 'за 03.11.26'],
    ['№0000-031126 від 03.11.26', 'за 03.11.26'],
  ])('treats %s as the date in «%s»', (number, purpose) => {
    expect(numberLooksLikeDate(number, purpose)).toBe(true);
  });

  it.each([
    ['0000-078381', 'оплата за 03.11.26, замовлення 0000-078381'],
    ['0000-078381', 'Оплата за замовлення'],
    ['0000-031126', ''],
    ['0000-031126', null],
    ['0000-031127', 'за 03.11.26'],
  ])('keeps %s as a real number for «%s»', (number, purpose) => {
    expect(numberLooksLikeDate(number, purpose)).toBe(false);
  });
});

describe('holdReasonFor', () => {
  const live = (
    status: OrderStatus,
    channel: OrderChannel = OrderChannel.OUR_ACCOUNT,
    verifiedAt: Date | null = null,
  ) => ({ status, channel, verifiedAt });

  it('holds a payment for a group with no live parts', () => {
    expect(holdReasonFor([live(OrderStatus.CANCELLED)], '0000-066717', 'x')).toBe(
      PaymentHoldReason.ORDER_CLOSED,
    );
  });

  it.each([OrderStatus.PAID, OrderStatus.OVERPAID])('holds a payment for a %s order', (status) => {
    expect(holdReasonFor([live(status)], '0000-066717', 'x')).toBe(PaymentHoldReason.ORDER_CLOSED);
  });

  it('holds a number that is the date in the purpose', () => {
    expect(holdReasonFor([live(OrderStatus.AWAITING_PAYMENT)], '0000-031126', 'за 03.11.26')).toBe(
      PaymentHoldReason.DATE_IN_PURPOSE,
    );
  });

  it.each([OrderStatus.AWAITING_PAYMENT, OrderStatus.PARTIALLY_PAID, OrderStatus.UNDERPAID])(
    'lets a payment through to a %s order',
    (status) => {
      expect(holdReasonFor([live(status)], '0000-078381', 'оплата за 03.11.26')).toBeNull();
    },
  );

  it('holds a payment for a reconciled Kit order: the bank cannot pay it again', () => {
    const verified = live(OrderStatus.AWAITING_PAYMENT, OrderChannel.KIT, new Date());
    expect(holdReasonFor([verified], '0000-066717', 'x')).toBe(PaymentHoldReason.ORDER_CLOSED);
  });

  it('lets a payment through to a reconciled order paid to our own account', () => {
    const verified = live(OrderStatus.AWAITING_PAYMENT, OrderChannel.OUR_ACCOUNT, new Date());
    expect(holdReasonFor([verified], '0000-066717', 'x')).toBeNull();
  });

  it('lets a cash payment from the accounting through after the financier reconciled the order', () => {
    const verified = live(OrderStatus.AWAITING_PAYMENT, OrderChannel.CASH, new Date());
    expect(holdReasonFor([verified], '0000-066717', 'x')).toBeNull();
  });

  it('holds a payment for a reconciled foreign order: it never comes through the bank', () => {
    const verified = live(OrderStatus.AWAITING_PAYMENT, OrderChannel.FOREIGN, new Date());
    expect(holdReasonFor([verified], '0000-066717', 'x')).toBe(PaymentHoldReason.ORDER_CLOSED);
  });
});
