import { Injectable } from '@nestjs/common';
import type { TelegramFileRef } from '../../attachments/attachments.service';
import { Currency, type Manager, type Order } from '../../../generated/prisma/client';
import { OrderNumberTakenError } from '../../orders/orders.errors';
import { OrdersService } from '../../orders/orders.service';
import type { BotReply } from '../core/bot-reply';
import { escapeHtml } from '../core/format';
import { TelegramSender } from '../core/telegram-sender';
import { DraftAttachmentNotifier } from './draft-attachment-notifier';
import { DraftModeStore } from './draft-mode.store';
import { adminKitMessage, kitCreatedReply, kitHint, kitPreview } from './kit.messages';
import { type KitPlan, parseKit } from './kit.parser';
import { PendingFilesStore } from './pending-files.store';
import { requisitesErrors } from './requisites.messages';
import { KIT_LABEL } from '../../orders/order-channel';

export interface KitDraft {
  plan: KitPlan;
  existing: string[];
  expiresAt: number;
}

@Injectable()
export class KitDraftStore extends DraftModeStore<KitDraft> {}

const KIT_DRAFT_TTL_MS = 10 * 60_000;

const KIT_MODE_TTL_MS = 30 * 60_000;

@Injectable()
export class KitDraftService {
  constructor(
    private readonly orders: OrdersService,
    private readonly pendingFiles: PendingFilesStore,
    private readonly drafts: KitDraftStore,
    private readonly sender: TelegramSender,
    private readonly notifier: DraftAttachmentNotifier,
  ) {}

  start(userId: bigint): BotReply {
    this.drafts.clearDraft(userId);
    this.drafts.arm(userId, Date.now() + KIT_MODE_TTL_MS);
    return kitHint();
  }

  isArmed(userId: bigint): boolean {
    return this.drafts.isArmed(userId);
  }

  leave(userId: bigint): boolean {
    return this.drafts.leave(userId);
  }

  edit(userId: bigint): BotReply {
    this.drafts.clearDraft(userId);
    this.drafts.arm(userId, Date.now() + KIT_MODE_TTL_MS);
    return { html: 'Гаразд. Надішліть виправлене повідомлення.' };
  }

  async handle(manager: Manager, text: string): Promise<BotReply> {
    const parsed = parseKit(text.trim());
    if (!parsed.ok) {
      return requisitesErrors(parsed.errors);
    }
    const { plan } = parsed;
    const existing = await this.existingNumbers(plan);
    this.drafts.setDraft(manager.telegramId, {
      plan,
      existing,
      expiresAt: Date.now() + KIT_DRAFT_TTL_MS,
    });
    return kitPreview(plan, existing, this.pendingFiles.list(manager.telegramId).length);
  }

  /** The plan's numbers the system already has. */
  async existingNumbers(plan: KitPlan): Promise<string[]> {
    const found = await Promise.all(
      plan.items.map((item) => this.orders.findWithBalance(item.number)),
    );
    return plan.items.filter((_, index) => found[index]).map((item) => item.number);
  }

  /** Creates the numbers the system does not have yet; throws OrderNumberTakenError if one just appeared. */
  async createOrders(manager: Manager, plan: KitPlan, existing: string[]): Promise<Order[]> {
    const fresh = plan.items.filter((item) => !existing.includes(item.number));
    if (fresh.length === 0) return [];
    return this.orders.createGroup(
      manager.id,
      fresh.map((item) => ({
        orderNumber: item.number,
        amountDue: item.amount.toFixed(2),
      })),
      {
        clientName: KIT_LABEL,
        currency: Currency.USD,
        paidAt: plan.paidAt ?? undefined,
        comment: [`${KIT_LABEL} · код доступу ${plan.accessCode}`, plan.comment]
          .filter(Boolean)
          .join(' · '),
      },
    );
  }

  /** Tells the admins; the files, if any, go with the notice on the first order. */
  async announce(
    manager: Manager,
    plan: KitPlan,
    existing: string[],
    created: Order[],
    files: TelegramFileRef[] = [],
  ): Promise<void> {
    const notice = adminKitMessage(plan, existing, manager.name);
    const fileOrder =
      files.length > 0
        ? (created[0] ?? (await this.orders.findWithBalance(existing[0]!))?.order)
        : undefined;
    if (fileOrder) {
      await this.notifier.notify(fileOrder, manager, files, notice, created);
    } else {
      await this.notifier.notice(created, notice);
    }
  }

  async confirm(manager: Manager): Promise<BotReply> {
    const draft = this.drafts.takeDraft(manager.telegramId);
    if (!draft || draft.expiresAt < Date.now()) {
      return { html: '⚠️ Немає даних для відправки. Надішліть повідомлення ще раз.' };
    }
    const { plan, existing } = draft;

    let created: Order[];
    try {
      created = await this.createOrders(manager, plan, existing);
    } catch (error) {
      if (error instanceof OrderNumberTakenError) {
        this.drafts.arm(manager.telegramId, Date.now() + KIT_MODE_TTL_MS);
        return {
          html: `⚠️ Номер ${escapeHtml(error.orderNumber)} щойно з'явився в системі. Надішліть повідомлення ще раз.`,
        };
      }
      throw error;
    }
    this.drafts.disarm(manager.telegramId);

    await this.announce(
      manager,
      plan,
      existing,
      created,
      this.pendingFiles.take(manager.telegramId),
    );
    return kitCreatedReply(plan, created.length, created[0]?.orderNumber);
  }

  pendingUserIds(now: number): bigint[] {
    return this.drafts.pendingUserIds(now);
  }
}
