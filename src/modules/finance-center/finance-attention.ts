import type { PrismaService } from '../../common/prisma/prisma.service';
import {
  type Currency,
  type OrderChannel,
  OrderChannel as Channel,
  OrderStatus,
  type Payment,
  type PaymentHoldReason,
  type Prisma,
} from '../../generated/prisma/client';
import { type PaymentView, toPaymentView } from '../cabinet/cabinet.views';
import {
  PROBLEMS,
  type ProblemCode,
  fixedCodesOf,
  problemsOf,
} from '../telegram/verification/verification.messages';

const DAY_MS = 86_400_000;
const WINDOW_DAYS = 14;
const OLD_ORDER_DAYS = 30;
const LIMIT = 200;
const WHOLE_LIMIT = 1000;

export type GroupKey = 'requisites' | 'cash' | 'kit' | 'foreign' | 'waiting' | 'awaiting' | 'old';

export interface AttentionOrder {
  id: number;
  orderNumber: string;
  clientName: string;
  currency: Currency;
  amountDue: string;
  managerName: string;
  status: OrderStatus;
  channel: OrderChannel;
  paidAt: string | null;
  createdAt: string;
  problems: ProblemCode[];
  problemAt: string | null;
  comment: string | null;
  managerActedAt: string | null;
  fixedCodes: ProblemCode[];
  fixes: { codes: ProblemCode[]; changes: string[]; byName: string | null; at: string }[];
  requisites: {
    payerName: string;
    account: string | null;
    amount: string;
    paidAt: string | null;
  }[];
  attachments: { id: number; filename: string; mimeType: string }[];
}

export interface OrderGroup {
  key: GroupKey;
  title: string;
  items: AttentionOrder[];
  olderCount: number;
}

export interface QuestionablePayment extends PaymentView {
  holdReason: PaymentHoldReason | null;
  suggestedOrderNumber: string | null;
}

export interface OldMatch extends PaymentView {
  orderNumber: string;
  orderCreatedAt: string;
}

export interface FinanceAttention {
  myTurn: OrderGroup[];
  waitingManager: OrderGroup;
  awaitingBank: { items: AttentionOrder[]; olderCount: number };
  oldOrders: { items: OldMatch[]; olderCount: number };
  questionable: { items: QuestionablePayment[]; total: number };
  problemCodes: { code: ProblemCode; label: string }[];
}

const ORDER_SELECT = {
  id: true,
  orderNumber: true,
  clientName: true,
  currency: true,
  amountDue: true,
  status: true,
  channel: true,
  paidAt: true,
  createdAt: true,
  problem: true,
  problemAt: true,
  comment: true,
  managerActedAt: true,
  manager: { select: { name: true } },
  fixes: {
    select: { codes: true, changes: true, byName: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  },
  paymentDetails: {
    select: { payerName: true, account: true, amount: true, paidAt: true },
    orderBy: [{ paidAt: 'asc' }, { id: 'asc' }],
  },
  attachments: { select: { id: true, filename: true, mimeType: true }, orderBy: { id: 'asc' } },
} satisfies Prisma.OrderSelect;

type SelectedOrder = Prisma.OrderGetPayload<{ select: typeof ORDER_SELECT }>;

const iso = (date: Date | null): string | null => date?.toISOString() ?? null;

const toAttentionOrder = (order: SelectedOrder): AttentionOrder => ({
  id: order.id,
  orderNumber: order.orderNumber,
  clientName: order.clientName,
  currency: order.currency,
  amountDue: order.amountDue.toFixed(2),
  managerName: order.manager.name,
  status: order.status,
  channel: order.channel,
  paidAt: iso(order.paidAt),
  createdAt: order.createdAt.toISOString(),
  problems: problemsOf(order.problem),
  problemAt: iso(order.problemAt),
  comment: order.comment,
  managerActedAt: iso(order.managerActedAt),
  fixedCodes: fixedCodesOf(order.problem, order.problemAt, order.fixes),
  fixes: order.fixes
    .filter((fix) => order.problemAt !== null && fix.createdAt > order.problemAt)
    .map((fix) => ({
      codes: problemsOf(fix.codes.join(',')),
      changes: fix.changes,
      byName: fix.byName,
      at: fix.createdAt.toISOString(),
    })),
  requisites: order.paymentDetails.map((row) => ({
    payerName: row.payerName,
    account: row.account,
    amount: row.amount.toFixed(2),
    paidAt: iso(row.paidAt),
  })),
  attachments: order.attachments,
});

const MY_TURN: { key: GroupKey; title: string; channels: OrderChannel[] }[] = [
  {
    key: 'requisites',
    title: 'Чужі реквізити і заборгованості',
    channels: [Channel.REQUISITES, Channel.FOREIGN_FOP, Channel.MINUS],
  },
  { key: 'cash', title: 'Готівка', channels: [Channel.CASH] },
  { key: 'kit', title: 'Оплата на Кит', channels: [Channel.KIT] },
  { key: 'foreign', title: 'Оплата закордонного замовлення', channels: [Channel.FOREIGN] },
];

export async function loadAttention(
  prisma: PrismaService,
  now: Date,
  older?: GroupKey,
): Promise<FinanceAttention> {
  const windowStart = new Date(now.getTime() - WINDOW_DAYS * DAY_MS);
  const live = { not: OrderStatus.CANCELLED };
  const problemAt = prisma.order.fields.problemAt;

  const orderGroup = async (
    key: GroupKey,
    title: string,
    where: Prisma.OrderWhereInput,
  ): Promise<OrderGroup> => {
    const whole = older === key;
    const [items, count] = await Promise.all([
      prisma.order.findMany({
        where: whole ? where : { ...where, createdAt: { gte: windowStart } },
        select: ORDER_SELECT,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: whole ? WHOLE_LIMIT : LIMIT,
      }),
      prisma.order.count({ where: whole ? where : { ...where, createdAt: { lt: windowStart } } }),
    ]);
    const olderCount = whole ? count - items.length : count;
    return { key, title, items: items.map(toAttentionOrder), olderCount };
  };

  const myTurn = await Promise.all([
    ...MY_TURN.map(({ key, title, channels }) =>
      orderGroup(key, title, {
        status: live,
        channel: { in: channels },
        verifiedAt: null,
        OR: [{ problem: null }, { managerActedAt: { gt: problemAt } }],
        NOT: { channel: Channel.FOREIGN_FOP, paidAt: null },
      }),
    ),
  ]);

  const awaitingWhere: Prisma.OrderWhereInput = {
    channel: Channel.OUR_ACCOUNT,
    paidAt: { not: null },
    status: OrderStatus.AWAITING_PAYMENT,
  };
  const questionableWhere: Prisma.PaymentWhereInput = { orderId: null, dismissedAt: null };

  const awaitingWhole = older === 'awaiting';
  const awaitingWindow = awaitingWhole ? {} : { paidAt: { gte: windowStart } };
  const [
    waitingManager,
    awaitingItems,
    awaitingOlder,
    questionableItems,
    questionableTotal,
    oldOrders,
  ] = await Promise.all([
    orderGroup('waiting', 'Чекає менеджера', {
      status: live,
      verifiedAt: null,
      problem: { not: null },
      OR: [{ managerActedAt: null }, { managerActedAt: { lte: problemAt } }],
    }),
    prisma.order.findMany({
      where: { ...awaitingWhere, ...awaitingWindow },
      select: ORDER_SELECT,
      orderBy: [{ paidAt: 'desc' }, { id: 'desc' }],
      take: awaitingWhole ? WHOLE_LIMIT : LIMIT,
    }),
    prisma.order.count({
      where: awaitingWhole ? awaitingWhere : { ...awaitingWhere, paidAt: { lt: windowStart } },
    }),
    prisma.payment.findMany({
      where: questionableWhere,
      orderBy: [{ paidAt: 'desc' }, { id: 'desc' }],
      take: LIMIT,
    }),
    prisma.payment.count({ where: questionableWhere }),
    loadOldMatches(prisma, older === 'old' ? null : windowStart),
  ]);

  return {
    myTurn,
    waitingManager,
    awaitingBank: {
      items: awaitingItems.map(toAttentionOrder),
      olderCount: awaitingWhole ? awaitingOlder - awaitingItems.length : awaitingOlder,
    },
    oldOrders,
    questionable: {
      items: await withSuggestions(prisma, questionableItems),
      total: questionableTotal,
    },
    problemCodes: (Object.keys(PROBLEMS) as ProblemCode[]).map((code) => ({
      code,
      label: PROBLEMS[code],
    })),
  };
}

async function loadOldMatches(
  prisma: PrismaService,
  windowStart: Date | null,
): Promise<{ items: OldMatch[]; olderCount: number }> {
  const since = windowStart ?? new Date(0);
  const limit = windowStart === null ? WHOLE_LIMIT : LIMIT;
  const [rows, older] = await Promise.all([
    prisma.$queryRaw<{ id: number }[]>`
      SELECT p.id FROM payments p JOIN orders o ON o.id = p.order_id
      WHERE p.reviewed_at IS NULL AND p.match_type = 'MATCHED_BY_PROVIDER'
        AND o.created_at < p.paid_at - make_interval(days => ${OLD_ORDER_DAYS})
        AND p.paid_at >= ${since}
      ORDER BY p.paid_at DESC, p.id DESC LIMIT ${limit}`,
    prisma.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) AS count FROM payments p JOIN orders o ON o.id = p.order_id
      WHERE p.reviewed_at IS NULL AND p.match_type = 'MATCHED_BY_PROVIDER'
        AND o.created_at < p.paid_at - make_interval(days => ${OLD_ORDER_DAYS})
        AND p.paid_at < ${windowStart ?? new Date('9999-01-01')}`,
  ]);
  const payments = await prisma.payment.findMany({
    where: { id: { in: rows.map((row) => row.id) } },
    include: { order: { select: { orderNumber: true, createdAt: true } } },
    orderBy: [{ paidAt: 'desc' }, { id: 'desc' }],
  });
  return {
    items: payments.map(({ order, ...payment }) => ({
      ...toPaymentView(payment),
      orderNumber: order!.orderNumber,
      orderCreatedAt: order!.createdAt.toISOString(),
    })),
    olderCount: Number(older[0]?.count ?? 0) - (windowStart === null ? rows.length : 0),
  };
}

async function withSuggestions(
  prisma: PrismaService,
  payments: Payment[],
): Promise<QuestionablePayment[]> {
  const candidates =
    payments.length === 0
      ? []
      : await prisma.order.findMany({
          where: {
            channel: Channel.OUR_ACCOUNT,
            status: OrderStatus.AWAITING_PAYMENT,
            paidAt: { not: null },
            amountDue: { in: [...new Set(payments.map((payment) => payment.amount.toFixed(2)))] },
          },
          select: { orderNumber: true, amountDue: true, currency: true, paidAt: true },
        });
  return payments.map((payment) => {
    const matches = candidates.filter(
      (order) =>
        order.currency === payment.currency &&
        order.amountDue.equals(payment.amount) &&
        Math.abs(order.paidAt!.getTime() - payment.paidAt.getTime()) <= DAY_MS,
    );
    return {
      ...toPaymentView(payment),
      holdReason: payment.holdReason,
      suggestedOrderNumber: matches.length === 1 ? matches[0]!.orderNumber : null,
    };
  });
}
