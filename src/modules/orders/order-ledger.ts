import { type Order, OrderStatus, Prisma } from '../../generated/prisma/client';
import { type GroupSummary, summarizeGroup } from './order-group';
import { normalizeBaseNumber, normalizePartNumber } from './order-number';
import { Logger } from '@nestjs/common';

export async function lockOrderByNumber(
  tx: Prisma.TransactionClient,
  orderNumber: string,
): Promise<Order | null> {
  const rows = await tx.$queryRaw<{ id: number }[]>`
    SELECT id FROM orders WHERE order_number = ${orderNumber} FOR UPDATE`;
  const id = rows[0]?.id;
  return id === undefined ? null : tx.order.findUnique({ where: { id } });
}

export async function lockOrderById(
  tx: Prisma.TransactionClient,
  id: number,
): Promise<Order | null> {
  const rows = await tx.$queryRaw<{ id: number }[]>`
    SELECT id FROM orders WHERE id = ${id} FOR UPDATE`;
  return rows.length === 0 ? null : tx.order.findUnique({ where: { id } });
}

export async function resolveBaseNumber(
  db: Pick<Prisma.TransactionClient, 'order'>,
  raw: string,
): Promise<string> {
  const found = await db.order.findUnique({
    where: { orderNumber: normalizePartNumber(raw) },
    select: { baseNumber: true },
  });
  return found?.baseNumber ?? normalizeBaseNumber(raw);
}

export async function lockGroup(
  tx: Prisma.TransactionClient,
  baseNumber: string,
): Promise<Order[]> {
  await tx.$queryRaw`SELECT id FROM orders WHERE base_number = ${baseNumber} ORDER BY id FOR UPDATE`;
  return tx.order.findMany({ where: { baseNumber }, orderBy: { id: 'asc' } });
}

export async function groupNetPaid(
  tx: Prisma.TransactionClient,
  baseNumber: string,
): Promise<Prisma.Decimal> {
  const where = { order: { baseNumber } };
  const [payments, refunds] = await Promise.all([
    tx.payment.aggregate({ where, _sum: { amount: true } }),
    tx.refund.aggregate({ where, _sum: { amount: true } }),
  ]);
  const zero = new Prisma.Decimal(0);
  return (payments._sum.amount ?? zero).minus(refunds._sum.amount ?? zero);
}

export async function syncGroupStatus(
  tx: Prisma.TransactionClient,
  parts: Order[],
  paid: Prisma.Decimal,
): Promise<{ parts: Order[]; summary: GroupSummary }> {
  const summary = summarizeGroup(parts, paid);
  const synced: Order[] = [];
  for (const part of parts) {
    const stale = part.status !== OrderStatus.CANCELLED && part.status !== summary.status;
    synced.push(
      stale
        ? await tx.order.update({ where: { id: part.id }, data: { status: summary.status } })
        : part,
    );
  }
  return { parts: synced, summary };
}

const logger = new Logger('OrderLedger');

// after the caller's write: a failed stamp must not turn a saved change into an error the user retries
export async function markManagerActed(
  db: Pick<Prisma.TransactionClient, '$executeRaw'>,
  orderIds: number[],
  at: Date = new Date(),
): Promise<void> {
  if (orderIds.length === 0) return;
  try {
    await db.$executeRaw`UPDATE orders SET manager_acted_at = ${at} WHERE problem IS NULL AND base_number IN (SELECT base_number FROM orders WHERE id = ANY(${orderIds}::int[]))`;
  } catch (error) {
    logger.error(`Failed to stamp manager action on orders ${orderIds.join(', ')}`, error);
  }
}
