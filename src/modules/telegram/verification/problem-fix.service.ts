import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { PrismaService } from '../../../common/prisma/prisma.service';
import type { Prisma } from '../../../generated/prisma/client';
import { FinanceEvents } from '../../finance-center/finance.events';
import { webApp } from '../../finance-sync/request-card.messages';
import { type ManagerChange, OrderEvents } from '../../orders/order.events';
import { TelegramSender } from '../core/telegram-sender';
import {
  type ProblemCode,
  fixReport,
  fixedCodesOf,
  problemNotice,
  problemsOf,
  verifyButtons,
} from './verification.messages';

const FLAGGED_SELECT = {
  id: true,
  orderNumber: true,
  clientName: true,
  amountDue: true,
  currency: true,
  verifiedAt: true,
  verifiedByName: true,
  problem: true,
  problemAt: true,
  problemByName: true,
  verifyMessageId: true,
  problemMessageId: true,
  manager: { select: { telegramId: true, name: true } },
  fixes: { select: { codes: true, createdAt: true } },
} satisfies Prisma.OrderSelect;

type Flagged = Prisma.OrderGetPayload<{ select: typeof FLAGGED_SELECT }>;

@Injectable()
export class ProblemFixService {
  private readonly logger = new Logger(ProblemFixService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sender: TelegramSender,
    private readonly events: EventEmitter2,
  ) {}

  @OnEvent(OrderEvents.ManagerChanged, { async: true })
  async onChange(change: ManagerChange): Promise<void> {
    try {
      await this.record(change);
    } catch (error) {
      this.logger.error(`Failed to record the fix of orders ${change.orderIds.join(', ')}`, error);
    }
    this.events.emit(FinanceEvents.Changed);
  }

  async record({ orderIds, codes, changes, by }: ManagerChange): Promise<void> {
    if (orderIds.length === 0) return;
    const seeds = await this.prisma.order.findMany({
      where: { id: { in: orderIds } },
      select: { baseNumber: true, verifyMessageId: true },
    });
    const verifyIds = [
      ...new Set(
        seeds.flatMap((seed) => (seed.verifyMessageId === null ? [] : [seed.verifyMessageId])),
      ),
    ];
    const orders = await this.prisma.order.findMany({
      where: {
        problem: { not: null },
        OR: [
          { baseNumber: { in: [...new Set(seeds.map((seed) => seed.baseNumber))] } },
          ...(verifyIds.length > 0 ? [{ verifyMessageId: { in: verifyIds } }] : []),
        ],
      },
      select: FLAGGED_SELECT,
      orderBy: { id: 'asc' },
    });
    if (orders.length === 0) return;

    const now = new Date();
    const byName = by?.name ?? null;
    await this.prisma.orderFix.createMany({
      data: orders.map((order) => ({
        orderId: order.id,
        codes: codes.filter((code) => problemsOf(order.problem).includes(code)),
        changes,
        byName,
        createdAt: now,
      })),
    });

    const groups = new Map<string, Flagged[]>();
    for (const order of orders) {
      const key =
        order.verifyMessageId === null ? `order:${order.id}` : `card:${order.verifyMessageId}`;
      groups.set(key, [...(groups.get(key) ?? []), order]);
    }
    const states = [...groups.values()].map((group) => {
      const first = group[0]!;
      const fixed = fixedCodesOf(first.problem, first.problemAt, [
        ...first.fixes,
        { codes, createdAt: now },
      ]);
      const remaining = problemsOf(first.problem).filter((code) => !fixed.includes(code));
      return { group, first, fixed, remaining };
    });
    const done = states.filter((state) => state.remaining.length === 0);
    if (done.length > 0) {
      await this.prisma.order.updateMany({
        where: { id: { in: done.flatMap((state) => state.group.map((order) => order.id)) } },
        data: { managerActedAt: now },
      });
    }

    for (const state of states) {
      await this.notify(state, changes, byName ?? state.first.manager.name, now);
    }
  }

  private async notify(
    {
      group,
      first,
      fixed,
      remaining,
    }: {
      group: Flagged[];
      first: Flagged;
      fixed: ProblemCode[];
      remaining: ProblemCode[];
    },
    changes: string[],
    managerName: string,
    now: Date,
  ): Promise<void> {
    if (first.verifyMessageId !== null) {
      const verifyMessageId = first.verifyMessageId;
      await this.safely(first.id, 'fix report', () =>
        this.sender.sendToTopic(
          'payments',
          fixReport({
            orderNumbers: group.map((order) => order.orderNumber),
            managerName,
            changes,
            remaining,
          }),
          undefined,
          { replyTo: verifyMessageId },
        ),
      );
      await this.safely(first.id, 'verify buttons', () =>
        this.sender.editButtons(
          this.sender.adminChatId,
          verifyMessageId,
          verifyButtons({ ...first, fixed, fixedByName: managerName, fixedAt: now }),
        ),
      );
    }
    if (first.problemMessageId !== null) {
      const problemMessageId = first.problemMessageId;
      const miniAppUrl = this.sender.miniAppUrl;
      await this.safely(first.id, 'manager notice', () =>
        this.sender.editMessage(
          first.manager.telegramId,
          problemMessageId,
          problemNotice(first, problemsOf(first.problem), fixed),
          remaining.length > 0 && miniAppUrl
            ? [[webApp('✏️ Виправити', miniAppUrl, 'fix', String(first.id))]]
            : undefined,
        ),
      );
    }
  }

  private async safely(orderId: number, what: string, step: () => Promise<unknown>): Promise<void> {
    try {
      await step();
    } catch (error) {
      this.logger.error(`Order #${orderId}: ${what} failed`, error);
    }
  }
}
