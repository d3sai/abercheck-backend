import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { type OrderRequisite, Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import type { Initiator } from '../refunds/refund.events';
import { markManagerActed } from '../orders/order-ledger';
import { type ManagerChange, OrderEvents } from '../orders/order.events';
import { formatKyivDateTime, formatMoneyIn } from '../telegram/core/format';

export interface RequisiteInput {
  payerName: string;
  account: string | null;
  amount: string;
  /** Null until the payment arrives. */
  paidAt: Date | null;
}

@Injectable()
export class RequisitesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventEmitter2,
  ) {}

  async addMany(
    orderId: number,
    items: RequisiteInput[],
    addedBy: Initiator,
  ): Promise<OrderRequisite[]> {
    const created: OrderRequisite[] = [];
    for (const item of items) {
      created.push(
        await this.prisma.orderRequisite.create({
          data: {
            orderId,
            payerName: item.payerName,
            account: item.account,
            amount: item.amount,
            paidAt: item.paidAt,
            addedByTelegramId: addedBy.telegramId,
            addedByName: addedBy.name,
          },
        }),
      );
    }
    await markManagerActed(this.prisma, [orderId]);
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { currency: true },
    });
    this.report({
      orderIds: [orderId],
      codes: ['requisites', 'sum'],
      changes: items.map(
        (item) =>
          `додано оплату: ${[
            item.payerName,
            item.account,
            order ? formatMoneyIn(new Prisma.Decimal(item.amount), order.currency) : item.amount,
          ]
            .filter(Boolean)
            .join(' · ')}`,
      ),
      by: addedBy,
    });
    return created;
  }

  /** The client paid: stamps the date on the payments of `orderIds` that have none yet. */
  async fillPaidAt(orderIds: number[], paidAt: Date): Promise<void> {
    await this.prisma.orderRequisite.updateMany({
      where: { orderId: { in: orderIds }, paidAt: null },
      data: { paidAt },
    });
  }

  /** What the payments of the orders add up to against what the orders are due. */
  async progress(orderIds: number[]): Promise<{ paid: Prisma.Decimal; due: Prisma.Decimal }> {
    const [payments, orders] = await Promise.all([
      this.prisma.orderRequisite.aggregate({
        where: { orderId: { in: orderIds } },
        _sum: { amount: true },
      }),
      this.prisma.order.aggregate({ where: { id: { in: orderIds } }, _sum: { amountDue: true } }),
    ]);
    return {
      paid: payments._sum.amount ?? new Prisma.Decimal(0),
      due: orders._sum.amountDue ?? new Prisma.Decimal(0),
    };
  }

  forOrders(orderIds: number[]): Promise<OrderRequisite[]> {
    return this.prisma.orderRequisite.findMany({
      where: { orderId: { in: orderIds } },
      orderBy: [{ paidAt: 'asc' }, { id: 'asc' }],
    });
  }

  async setPaidAt(
    changes: { id: number; paidAt: Date }[],
    by: Initiator | null = null,
  ): Promise<void> {
    const before = await this.before(changes.map((change) => change.id));
    const updated = await this.prisma.$transaction(
      changes.map(({ id, paidAt }) =>
        this.prisma.orderRequisite.update({ where: { id }, data: { paidAt } }),
      ),
    );
    await markManagerActed(this.prisma, [...new Set(updated.map((row) => row.orderId))]);
    this.report({
      orderIds: [...new Set(updated.map((row) => row.orderId))],
      codes: ['date', 'time'],
      changes: changes.map(({ id, paidAt }) => {
        const row = before.get(id);
        const was = row?.paidAt ? formatKyivDateTime(row.paidAt) : 'без дати';
        return `дата оплати ${row?.payerName ?? ''}: ${was} → ${formatKyivDateTime(paidAt)}`;
      }),
      by,
    });
  }

  async setAmounts(
    changes: { id: number; amount: string }[],
    by: Initiator | null = null,
  ): Promise<void> {
    const before = await this.before(changes.map((change) => change.id));
    const updated = await this.prisma.$transaction(
      changes.map(({ id, amount }) =>
        this.prisma.orderRequisite.update({ where: { id }, data: { amount } }),
      ),
    );
    await markManagerActed(this.prisma, [...new Set(updated.map((row) => row.orderId))]);
    this.report({
      orderIds: [...new Set(updated.map((row) => row.orderId))],
      codes: ['sum'],
      changes: changes.map(({ id, amount }) => {
        const row = before.get(id);
        if (!row) return `оплата: → ${amount}`;
        const money = (value: Prisma.Decimal) => formatMoneyIn(value, row.order.currency);
        return `оплата ${row.payerName}: ${money(row.amount)} → ${money(new Prisma.Decimal(amount))}`;
      }),
      by,
    });
  }

  private async before(ids: number[]) {
    const rows = await this.prisma.orderRequisite.findMany({
      where: { id: { in: ids } },
      include: { order: { select: { currency: true } } },
    });
    return new Map((rows ?? []).map((row) => [row.id, row]));
  }

  private report(change: ManagerChange): void {
    this.events.emit(OrderEvents.ManagerChanged, change);
  }

  list(orderId: number): Promise<OrderRequisite[]> {
    return this.prisma.orderRequisite.findMany({
      where: { orderId },
      orderBy: [{ paidAt: 'asc' }, { id: 'asc' }],
    });
  }
}
