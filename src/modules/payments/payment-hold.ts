import { type Order, OrderStatus, PaymentHoldReason } from '../../generated/prisma/client';
import { liveParts, pickAnchor } from '../orders/order-group';
import { NEVER_PAID_BY_API } from '../orders/order-channel';
import { normalizeBaseNumber } from '../orders/order-number';

const DATE = /(?<!\d)(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})(?!\d)/g;
const CLOSED: OrderStatus[] = [OrderStatus.PAID, OrderStatus.OVERPAID];

const significant = (digits: string): string => digits.replace(/^0+/, '');

export function numberLooksLikeDate(
  reportedOrderNumber: string,
  purposeText: string | null,
): boolean {
  const number = significant(normalizeBaseNumber(reportedOrderNumber).replace(/\D/g, ''));
  if (!number || !purposeText) return false;
  for (const [, day, month, year] of purposeText.matchAll(DATE)) {
    const dayMonth = day!.padStart(2, '0') + month!.padStart(2, '0');
    const short = year!.slice(-2);
    const full = year!.length === 4 ? year! : `20${year}`;
    if ([dayMonth + short, dayMonth + full].some((date) => significant(date) === number)) {
      return true;
    }
  }
  return false;
}

const isClosed = (anchor: Pick<Order, 'status' | 'channel' | 'verifiedAt'>): boolean =>
  CLOSED.includes(anchor.status) ||
  (NEVER_PAID_BY_API.includes(anchor.channel) && anchor.verifiedAt !== null);

export function holdReasonFor(
  parts: Pick<Order, 'status' | 'channel' | 'verifiedAt'>[],
  reportedOrderNumber: string,
  purposeText: string | null,
): PaymentHoldReason | null {
  if (liveParts(parts).length === 0 || isClosed(pickAnchor(parts))) {
    return PaymentHoldReason.ORDER_CLOSED;
  }
  return numberLooksLikeDate(reportedOrderNumber, purposeText)
    ? PaymentHoldReason.DATE_IN_PURPOSE
    : null;
}
