import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  Currency,
  type Manager,
  type Order,
  type OrderChannel,
  OrderType,
  type OrderStatus,
  type Payment,
  Prisma,
  type Refund,
} from '../../generated/prisma/client';
import { isRecordNotFound, isUniqueViolation } from '../../common/prisma/prisma-errors';
import { PrismaService } from '../../common/prisma/prisma.service';
import type { Initiator } from '../refunds/refund.events';
import type { CreateOrderDto } from './dto/create-order.dto';
import type { UpdateOrderDto } from './dto/update-order.dto';
import { allocateShares, liveParts, nextPartIndex, rollUp } from './order-group';
import {
  groupNetPaid,
  lockGroup,
  lockOrderByNumber,
  markManagerActed,
  resolveBaseNumber,
  syncGroupStatus,
} from './order-ledger';
import {
  baseNumberOf,
  generateClosingOrderNumber,
  normalizeBaseNumber,
  normalizePartNumber,
  partNumber,
} from './order-number';
import { type ManagerChange, type OrderCreated, OrderEvents } from './order.events';
import { formatKyivDateTime, formatMoneyIn } from '../telegram/core/format';
import type { ProblemCode } from '../telegram/verification/verification.messages';
import { UNPAID_STATUSES } from './order-status';
import {
  OrderCurrencyMismatchError,
  OrderNotFoundError,
  OrderNumberTakenError,
} from './orders.errors';
import { channelOf } from './order-channel';

export interface OrderFilter {
  managerId?: number;
  statuses?: OrderStatus[];
}

export interface OrderWithPaid<T extends Order = Order> {
  order: T;
  amountPaid: Prisma.Decimal;
  orderNumbers?: string[];
}

export interface GroupOrderItem {
  orderNumber: string;
  amountDue: string;
  clientName?: string;
  exchangeRate?: string;
}

export type OrderWithManager = Order & { manager: Manager };

export type OrderSort = 'createdAt' | 'amountDue' | 'orderNumber';

export interface OrderSearch extends OrderFilter {
  text?: string;
  sort: OrderSort;
  direction: Prisma.SortOrder;
  skip: number;
  take: number;
}

export interface OrderGroupView {
  baseNumber: string;
  amountDue: Prisma.Decimal;
  amountPaid: Prisma.Decimal;
  status: OrderStatus;
  parts: OrderWithManager[];
}

export interface ClosingDetails {
  channel?: OrderChannel;
  paidAt?: Date;
  ourFop?: string;
  period?: string;
  sheetUrl?: string;
}

export interface OrderLedger extends OrderWithPaid<OrderWithManager> {
  payments: Payment[];
  refunds: Refund[];
  group: OrderGroupView;
}

interface LoadedGroup {
  parts: OrderWithManager[];
  paid: Prisma.Decimal;
}

function orderBy(sort: OrderSort, direction: Prisma.SortOrder) {
  switch (sort) {
    case 'amountDue':
      return [{ amountDue: direction }, { id: direction }];
    case 'orderNumber':
      return [{ orderNumber: direction }];
    case 'createdAt':
      return [{ createdAt: direction }, { id: direction }];
  }
}

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventEmitter2,
  ) {}

  async create(
    managerId: number,
    dto: CreateOrderDto & ClosingDetails,
    options?: { notify?: boolean; addPart?: boolean },
  ): Promise<Order> {
    const baseNumber = dto.orderNumber
      ? normalizeBaseNumber(dto.orderNumber)
      : generateClosingOrderNumber();
    let order: Order;
    try {
      order = await this.prisma.$transaction(async (tx) => {
        const parts = await lockGroup(tx, baseNumber);
        if (parts.length > 0 && !options?.addPart) {
          throw new OrderNumberTakenError(baseNumber);
        }
        if (parts.some((part) => part.currency !== (dto.currency ?? Currency.UAH))) {
          throw new OrderCurrencyMismatchError(baseNumber);
        }
        const orderNumber = partNumber(baseNumber, nextPartIndex(parts));
        const created = await tx.order.create({
          data: {
            ...dto,
            channel: dto.channel ?? channelOf(dto),
            orderNumber,
            baseNumber,
            managerId,
          },
        });
        if (parts.length === 0) {
          return created;
        }
        const paid = await groupNetPaid(tx, baseNumber);
        const synced = await syncGroupStatus(tx, [...parts, created], paid);
        return synced.parts[synced.parts.length - 1]!;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new OrderNumberTakenError(baseNumber);
      }
      throw error;
    }
    if (options?.notify ?? true) {
      this.events.emit(OrderEvents.Created, { order } satisfies OrderCreated);
    }
    return order;
  }

  async createGroup(
    managerId: number,
    items: GroupOrderItem[],
    common: {
      clientName: string;
      currency?: Currency;
      exchangeRate?: string;
      comment?: string;
      paidAt?: Date;
      channel?: OrderChannel;
    },
    options?: { notify?: boolean },
  ): Promise<Order[]> {
    const numbers = items.map((item) => baseNumberOf(normalizeBaseNumber(item.orderNumber)));
    const baseNumber = numbers[0];
    if (baseNumber === undefined || new Set(numbers).size !== numbers.length) {
      throw new OrderNumberTakenError(baseNumber ?? '');
    }

    let orders: Order[];
    try {
      orders = await this.prisma.$transaction(async (tx) => {
        const taken = await tx.order.findMany({
          where: { OR: [{ orderNumber: { in: numbers } }, { baseNumber: { in: numbers } }] },
          select: { orderNumber: true },
        });
        if (taken.length > 0) {
          throw new OrderNumberTakenError(taken[0]!.orderNumber);
        }
        const created: Order[] = [];
        for (const [index, item] of items.entries()) {
          created.push(
            await tx.order.create({
              data: {
                orderType: OrderType.REGULAR,
                orderNumber: numbers[index]!,
                baseNumber,
                clientName: item.clientName ?? common.clientName,
                channel:
                  common.channel ?? channelOf({ clientName: item.clientName ?? common.clientName }),
                amountDue: item.amountDue,
                currency: common.currency,
                exchangeRate: item.exchangeRate ?? common.exchangeRate,
                paidAt: common.paidAt,
                comment: index === 0 ? common.comment : `Оплата разом із № ${baseNumber}`,
                managerId,
              },
            }),
          );
        }
        return created;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new OrderNumberTakenError(baseNumber);
      }
      throw error;
    }
    if (options?.notify ?? false) {
      for (const order of orders) {
        this.events.emit(OrderEvents.Created, { order } satisfies OrderCreated);
      }
    }
    return orders;
  }

  async findUnpaid(
    limit: number,
    cursor?: number,
  ): Promise<{ items: OrderWithPaid[]; nextCursor: number | null }> {
    const heads = await this.prisma.order.groupBy({
      by: ['baseNumber'],
      where: { status: { in: UNPAID_STATUSES } },
      _min: { id: true },
      having: cursor === undefined ? undefined : { id: { _min: { gt: cursor } } },
      orderBy: { _min: { id: 'asc' } },
      take: limit + 1,
    });

    const hasMore = heads.length > limit;
    const page = hasMore ? heads.slice(0, limit) : heads;
    const nextCursor = hasMore ? (page[page.length - 1]!._min.id ?? null) : null;
    return { items: await this.groupsWithBalance(page.map((head) => head.baseNumber)), nextCursor };
  }

  async findWithBalance(orderNumber: string): Promise<OrderWithPaid<OrderWithManager> | null> {
    const [group] = await this.groupsWithBalance([
      await resolveBaseNumber(this.prisma, orderNumber),
    ]);
    return group ?? null;
  }

  async findWithBalanceById(id: number): Promise<OrderWithPaid<OrderWithManager> | null> {
    const order = await this.prisma.order.findUnique({
      where: { id },
      select: { baseNumber: true },
    });
    if (!order) {
      return null;
    }
    const [group] = await this.groupsWithBalance([order.baseNumber]);
    return group ?? null;
  }

  async findGroupsByOrderIds(ids: number[]): Promise<OrderWithPaid<OrderWithManager>[]> {
    if (ids.length === 0) {
      return [];
    }
    const orders = await this.prisma.order.findMany({
      where: { id: { in: ids } },
      select: { baseNumber: true },
      orderBy: { id: 'asc' },
    });
    return this.groupsWithBalance([...new Set(orders.map((order) => order.baseNumber))]);
  }

  /** Order numbers for ids, in the order of `ids`; an id that no longer exists is skipped. */
  async numbersByIds(ids: number[]): Promise<string[]> {
    if (ids.length === 0) {
      return [];
    }
    const found = await this.prisma.order.findMany({
      where: { id: { in: ids } },
      select: { id: true, orderNumber: true },
    });
    const byId = new Map(found.map((order) => [order.id, order.orderNumber]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  }

  findById(id: number): Promise<Order | null> {
    return this.prisma.order.findUnique({ where: { id } });
  }

  /** The client paid: stamps the date on every order of `ids`. */
  async setPaidAt(ids: number[], paidAt: Date, by: Initiator | null = null): Promise<void> {
    await this.prisma.order.updateMany({ where: { id: { in: ids } }, data: { paidAt } });
    await markManagerActed(this.prisma, ids);
    this.events.emit(OrderEvents.ManagerChanged, {
      orderIds: ids,
      codes: ['date', 'time'],
      changes: [`дата оплати → ${formatKyivDateTime(paidAt)}`],
      by,
    } satisfies ManagerChange);
  }

  /** The first payment dates the orders: later ones leave it as it is. */
  async fillPaidAt(ids: number[], paidAt: Date): Promise<void> {
    await this.prisma.order.updateMany({
      where: { id: { in: ids }, paidAt: null },
      data: { paidAt },
    });
  }

  /** The message of the orders' notice in «Оплати»: deleting an order removes it from the chat. */
  async setAdminMessageId(ids: number[], adminMessageId: number): Promise<void> {
    await this.prisma.order.updateMany({ where: { id: { in: ids } }, data: { adminMessageId } });
  }

  /** The latest payment date among the orders, or null when none has one. */
  async latestPaidAt(ids: number[]): Promise<Date | null> {
    if (ids.length === 0) {
      return null;
    }
    const { _max } = await this.prisma.order.aggregate({
      where: { id: { in: ids } },
      _max: { paidAt: true },
    });
    return _max.paidAt;
  }

  async list(
    { managerId, statuses }: OrderFilter,
    limit: number,
  ): Promise<{ items: OrderWithPaid<OrderWithManager>[]; total: number }> {
    const where = { managerId, status: statuses ? { in: statuses } : undefined };
    const [orders, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        include: { manager: true },
        orderBy: { createdAt: 'desc' },
        take: limit,
      }),
      this.prisma.order.count({ where }),
    ]);
    return { items: await this.withBalances(orders), total };
  }

  async search({
    managerId,
    statuses,
    text,
    sort,
    direction,
    skip,
    take,
  }: OrderSearch): Promise<{ items: OrderWithPaid<OrderWithManager>[]; total: number }> {
    const where: Prisma.OrderWhereInput = {
      managerId,
      status: statuses?.length ? { in: statuses } : undefined,
      OR: text
        ? [
            { orderNumber: { contains: text, mode: 'insensitive' } },
            { clientName: { contains: text, mode: 'insensitive' } },
          ]
        : undefined,
    };
    const [orders, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        include: { manager: true },
        orderBy: orderBy(sort, direction),
        skip,
        take,
      }),
      this.prisma.order.count({ where }),
    ]);
    return { items: await this.withBalances(orders), total };
  }

  async findLedger(orderNumber: string): Promise<OrderLedger | null> {
    const order = await this.prisma.order.findUnique({
      where: { orderNumber: normalizePartNumber(orderNumber) },
      select: { baseNumber: true },
    });
    if (!order) {
      return null;
    }
    const { baseNumber } = order;
    const [groups, payments, refunds] = await Promise.all([
      this.loadGroups([baseNumber]),
      this.prisma.payment.findMany({
        where: { order: { baseNumber } },
        orderBy: [{ paidAt: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.refund.findMany({
        where: { order: { baseNumber } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
    ]);
    const group = groups.get(baseNumber);
    const part = group?.parts.find((p) => p.orderNumber === normalizePartNumber(orderNumber));
    if (!group || !part) {
      return null;
    }
    const rolled = rollUp(group.parts);
    return {
      order: part,
      amountPaid: allocateShares(group.parts, group.paid).get(part.id) ?? new Prisma.Decimal(0),
      payments,
      refunds,
      group: {
        baseNumber,
        amountDue: rolled.amountDue,
        amountPaid: group.paid,
        status: rolled.status,
        parts: group.parts,
      },
    };
  }

  async update(orderNumber: string, dto: UpdateOrderDto, initiator: Initiator): Promise<Order> {
    const { amountDue } = dto;
    if (amountDue === undefined) {
      try {
        const updated = await this.prisma.order.update({ where: { orderNumber }, data: dto });
        await markManagerActed(this.prisma, [updated.id]);
        this.reportEdit(updated.id, dto, [], initiator);
        return updated;
      } catch (error) {
        if (isRecordNotFound(error)) {
          throw new OrderNotFoundError(orderNumber);
        }
        throw error;
      }
    }

    let previous: Prisma.Decimal | null = null;
    let currency: Currency | null = null;
    const changed = await this.prisma.$transaction(async (tx) => {
      const order = await lockOrderByNumber(tx, orderNumber);
      if (!order) {
        throw new OrderNotFoundError(orderNumber);
      }
      const parts = await lockGroup(tx, order.baseNumber);
      previous = order.amountDue;
      currency = order.currency;

      const newAmountDue = new Prisma.Decimal(amountDue);
      await tx.orderAmountChange.create({
        data: {
          orderId: order.id,
          previousAmountDue: order.amountDue,
          newAmountDue,
          changedByTelegramId: initiator.telegramId,
          changedByName: initiator.name,
        },
      });

      const updated = await tx.order.update({
        where: { id: order.id },
        data: { ...dto, amountDue: newAmountDue },
      });
      const paid = await groupNetPaid(tx, order.baseNumber);
      const synced = await syncGroupStatus(
        tx,
        parts.map((part) => (part.id === updated.id ? updated : part)),
        paid,
      );
      return synced.parts.find((part) => part.id === updated.id) ?? updated;
    });
    await markManagerActed(this.prisma, [changed.id]);
    const money = (value: Prisma.Decimal) =>
      currency ? formatMoneyIn(value, currency) : value.toFixed(2);
    this.reportEdit(
      changed.id,
      dto,
      previous
        ? [`сума замовлення ${money(previous)} → ${money(new Prisma.Decimal(amountDue))}`]
        : [],
      initiator,
    );
    return changed;
  }

  private reportEdit(orderId: number, dto: UpdateOrderDto, sum: string[], by: Initiator): void {
    const codes: ProblemCode[] = [
      ...(dto.amountDue !== undefined ? (['sum'] as const) : []),
      ...(dto.comment !== undefined ? (['payee', 'cash', 'requisites'] as const) : []),
      ...(dto.sheetUrl !== undefined ? (['sheet'] as const) : []),
      ...(dto.period !== undefined ? (['period'] as const) : []),
    ];
    const changes = [
      ...sum,
      ...(dto.clientName !== undefined ? [`клієнт: ${dto.clientName}`] : []),
      ...(dto.comment !== undefined ? [`коментар: «${dto.comment}»`] : []),
      ...(dto.sheetUrl !== undefined ? [`таблиця: ${dto.sheetUrl}`] : []),
      ...(dto.period !== undefined ? [`період: ${dto.period}`] : []),
    ];
    this.events.emit(OrderEvents.ManagerChanged, {
      orderIds: [orderId],
      codes,
      changes,
      by,
    } satisfies ManagerChange);
  }

  private async loadGroups(baseNumbers: string[]): Promise<Map<string, LoadedGroup>> {
    const parts = await this.prisma.order.findMany({
      where: { baseNumber: { in: baseNumbers } },
      include: { manager: true },
      orderBy: { id: 'asc' },
    });
    const where = { orderId: { in: parts.map((part) => part.id) } };
    const [payments, refunds] = await Promise.all([
      this.prisma.payment.groupBy({ by: ['orderId'], where, _sum: { amount: true } }),
      this.prisma.refund.groupBy({ by: ['orderId'], where, _sum: { amount: true } }),
    ]);

    const zero = new Prisma.Decimal(0);
    const paid = new Map(payments.map((sum) => [sum.orderId, sum._sum.amount ?? zero]));
    const refunded = new Map(refunds.map((sum) => [sum.orderId, sum._sum.amount ?? zero]));

    const groups = new Map<string, LoadedGroup>();
    for (const part of parts) {
      const group = groups.get(part.baseNumber) ?? { parts: [], paid: zero };
      group.parts.push(part);
      group.paid = group.paid.plus(paid.get(part.id) ?? zero).minus(refunded.get(part.id) ?? zero);
      groups.set(part.baseNumber, group);
    }
    return groups;
  }

  private async groupsWithBalance(
    baseNumbers: string[],
  ): Promise<OrderWithPaid<OrderWithManager>[]> {
    if (baseNumbers.length === 0) {
      return [];
    }
    const groups = await this.loadGroups(baseNumbers);
    return baseNumbers.flatMap((baseNumber) => {
      const group = groups.get(baseNumber);
      return group
        ? [
            {
              order: rollUp(group.parts),
              amountPaid: group.paid,
              orderNumbers: liveParts(group.parts).map((part) => part.orderNumber),
            },
          ]
        : [];
    });
  }

  private async withBalances<T extends Order>(orders: T[]): Promise<OrderWithPaid<T>[]> {
    if (orders.length === 0) {
      return [];
    }
    const groups = await this.loadGroups([...new Set(orders.map((order) => order.baseNumber))]);
    const zero = new Prisma.Decimal(0);
    const shares = new Map<string, Map<number, Prisma.Decimal>>();
    return orders.map((order) => {
      let byOrder = shares.get(order.baseNumber);
      if (!byOrder) {
        const group = groups.get(order.baseNumber);
        byOrder = group ? allocateShares(group.parts, group.paid) : new Map();
        shares.set(order.baseNumber, byOrder);
      }
      return { order, amountPaid: byOrder.get(order.id) ?? zero };
    });
  }
}
