import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import { Currency, OrderStatus, Prisma } from '../../generated/prisma/client';
import { BANK_CHANNELS, VERIFY_CHANNELS } from '../orders/order-channel';
import { UNPAID_STATUSES } from '../orders/order-status';
import { type FinanceAttention, type GroupKey, loadAttention } from './finance-attention';
import type { PeriodRange } from '../reports/stats.service';
import { PaymentsService } from '../payments/payments.service';
import type { Initiator } from '../refunds/refund.events';
import { TelegramSender } from '../telegram/core/telegram-sender';
import {
  OrderVerificationService,
  type VerifyResult,
} from '../telegram/verification/order-verification.service';
import type { ProblemCode } from '../telegram/verification/verification.messages';

export type { FinanceAttention, GroupKey } from './finance-attention';

export interface Totals {
  currency: Currency;
  count: number;
  amount: string;
}

export interface FinanceSummary {
  planned: Totals[];
  received: Totals[];
  verified: Totals[];
  outstanding: Totals[];
  questionable: Totals[];
  byAccount: (Totals & { account: string | null })[];
}

interface Grouped {
  currency: Currency;
  _count: { _all: number };
  _sum: { amount?: Prisma.Decimal | null; amountDue?: Prisma.Decimal | null };
}

const zero = new Prisma.Decimal(0);

const totalsOf = (groups: Grouped[]): Totals[] =>
  groups.map(({ currency, _count, _sum }) => ({
    currency,
    count: _count._all,
    amount: (_sum.amount ?? _sum.amountDue ?? zero).toFixed(2),
  }));

export interface ActionResult {
  ok: true;
  botUpdated: boolean | null;
  delivered?: boolean;
}

@Injectable()
export class FinanceCenterService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly verification: OrderVerificationService,
    private readonly sender: TelegramSender,
    private readonly payments: PaymentsService,
  ) {}

  async summary({ start, end }: PeriodRange): Promise<FinanceSummary> {
    const period = { gte: start, lt: end };
    const live = { not: OrderStatus.CANCELLED };
    const [planned, received, verified, questionable, byAccount, outstanding] = await Promise.all([
      this.prisma.order.groupBy({
        by: ['currency'],
        where: { status: live, createdAt: period },
        _count: { _all: true },
        _sum: { amountDue: true },
      }),
      this.prisma.payment.groupBy({
        by: ['currency'],
        where: { paidAt: period },
        _count: { _all: true },
        _sum: { amount: true },
      }),
      this.prisma.order.groupBy({
        by: ['currency'],
        where: { status: live, channel: { in: VERIFY_CHANNELS }, verifiedAt: period },
        _count: { _all: true },
        _sum: { amountDue: true },
      }),
      this.prisma.payment.groupBy({
        by: ['currency'],
        where: { orderId: null, dismissedAt: null },
        _count: { _all: true },
        _sum: { amount: true },
      }),
      this.prisma.payment.groupBy({
        by: ['receivingAccount', 'currency'],
        where: { paidAt: period },
        _count: { _all: true },
        _sum: { amount: true },
        orderBy: [{ receivingAccount: 'asc' }, { currency: 'asc' }],
      }),
      Promise.all(Object.values(Currency).map((currency) => this.outstanding(currency))),
    ]);
    return {
      planned: totalsOf(planned),
      received: totalsOf(received),
      verified: totalsOf(verified),
      questionable: totalsOf(questionable),
      outstanding: outstanding.filter((totals) => totals.count > 0),
      byAccount: byAccount.map((group) => ({
        account: group.receivingAccount,
        ...totalsOf([group])[0]!,
      })),
    };
  }

  attention(now: Date, older?: GroupKey): Promise<FinanceAttention> {
    return loadAttention(this.prisma, now, older);
  }

  private async outstanding(currency: Currency): Promise<Totals> {
    const unpaid = { status: { in: UNPAID_STATUSES }, channel: { in: BANK_CHANNELS }, currency };
    const [due, paid, refunded] = await Promise.all([
      this.prisma.order.aggregate({ where: unpaid, _count: true, _sum: { amountDue: true } }),
      this.prisma.payment.aggregate({ where: { order: unpaid }, _sum: { amount: true } }),
      this.prisma.refund.aggregate({ where: { order: unpaid }, _sum: { amount: true } }),
    ]);
    const amount = (due._sum.amountDue ?? zero)
      .minus(paid._sum.amount ?? zero)
      .plus(refunded._sum.amount ?? zero);
    return { currency, count: due._count, amount: amount.toFixed(2) };
  }

  verify(orderId: number, by: Initiator): Promise<ActionResult> {
    return this.act(orderId, () => this.verification.verify(orderId, by));
  }

  unverify(orderId: number): Promise<ActionResult> {
    return this.act(orderId, () => this.verification.undo(orderId));
  }

  problem(orderId: number, codes: ProblemCode[], by: Initiator): Promise<ActionResult> {
    return this.act(orderId, () => this.verification.problem(orderId, codes, by));
  }

  dismiss(ids: number[], reason: string, by: Initiator): Promise<number> {
    return this.payments.dismiss(ids, reason, by);
  }

  markReviewed(paymentId: number, by: Initiator): Promise<void> {
    return this.payments.markReviewed(paymentId, by);
  }

  private async act(
    orderId: number,
    run: () => Promise<VerifyResult & { delivered?: boolean }>,
  ): Promise<ActionResult> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { verifyMessageId: true },
    });
    if (!order) throw new NotFoundException('Замовлення не знайдено');
    const result = await run();
    if ('error' in result) throw new NotFoundException(result.error);
    const botUpdated =
      order.verifyMessageId === null
        ? null
        : await this.sender.editButtons(
            this.sender.adminChatId,
            order.verifyMessageId,
            result.buttons,
          );
    return { ok: true, botUpdated, ...('delivered' in result && { delivered: result.delivered }) };
  }
}
