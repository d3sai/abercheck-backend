import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ApiError } from '../../common/api-error';
import {
  Currency,
  type Manager,
  OrderChannel,
  OrderType,
  Prisma,
} from '../../generated/prisma/client';
import type { TelegramFileRef } from '../attachments/attachments.service';
import { FinanceClient } from '../finance-sync/finance.client';
import { OrdersService } from '../orders/orders.service';
import type { BotReply } from '../telegram/core/bot-reply';
import { escapeHtml, formatKyivDateTime, formatMoneyIn } from '../telegram/core/format';
import { DraftAttachmentNotifier } from '../telegram/order-draft/draft-attachment-notifier';
import type { DirectOrdersResult } from './direct-orders.service';
import { fopPaymentLimit } from './fop-payment-access';

const LABEL = 'Скидання оплати';

/** A payment to our own FOP the manager already knows; the bank confirms it, not a request. */
export interface FopPaymentPlan {
  number: string;
  amount: Prisma.Decimal;
  fop: string;
  officialDocs: boolean;
  paidAt: Date;
  comment: string | null;
  warnings: string[];
}

export interface FopPaymentAccess {
  allowed: boolean;
  maxAmount: string | null;
  fops: { label: string; leftMonthWithReserve: string | null }[];
}

const CLOSED: FopPaymentAccess = { allowed: false, maxAmount: null, fops: [] };

const refuse = (status: HttpStatus, code: string, message: string) =>
  new ApiError(status, code, message);

function lines(plan: FopPaymentPlan): string[] {
  return [
    `🏦 <b>${LABEL}</b>`,
    `Замовлення: № <b>${escapeHtml(plan.number)}</b>`,
    `Сума: ${formatMoneyIn(plan.amount, Currency.UAH)}`,
    `На: ${escapeHtml(plan.fop)}`,
    `Офіційні документи: ${plan.officialDocs ? 'так' : 'ні'}`,
    `Дата та час: ${formatKyivDateTime(plan.paidAt)}`,
    ...(plan.comment ? [`Коментар: ${escapeHtml(plan.comment)}`] : []),
  ];
}

@Injectable()
export class FopPaymentService {
  private readonly logger = new Logger(FopPaymentService.name);

  constructor(
    private readonly finance: FinanceClient,
    private readonly orders: OrdersService,
    private readonly notifier: DraftAttachmentNotifier,
  ) {}

  async access(manager: Manager): Promise<FopPaymentAccess> {
    return (await this.load(manager)) ?? CLOSED;
  }

  /** null when finance did not answer: the form hides the kind, a submit hears «try later». */
  private async load(manager: Manager): Promise<FopPaymentAccess | null> {
    let fops;
    try {
      fops = await this.finance.fops(Number(manager.telegramId));
    } catch {
      return null;
    }
    const { allowed, maxAmount } = fopPaymentLimit(fops.project, manager.rozetka);
    if (!allowed) return CLOSED;
    return {
      allowed,
      maxAmount: maxAmount?.toFixed(2) ?? null,
      fops: fops.fops.map(({ label, leftMonthWithReserve }) => ({
        label: label.trim(),
        leftMonthWithReserve,
      })),
    };
  }

  /** The form checks the same, but the body can be sent without it. */
  async assertAllowed(manager: Manager, plan: FopPaymentPlan): Promise<void> {
    const access = await this.load(manager);
    if (access === null) {
      throw refuse(
        HttpStatus.SERVICE_UNAVAILABLE,
        'finance-unavailable',
        'Фінанси зараз не відповідають. Спробуйте за кілька хвилин.',
      );
    }
    if (!access.allowed) {
      throw refuse(
        HttpStatus.FORBIDDEN,
        'fop-payment-forbidden',
        'Для вашого проєкту оплату оформлюють через запит «Наш ФОП».',
      );
    }
    if (access.maxAmount !== null && plan.amount.greaterThan(access.maxAmount)) {
      throw refuse(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'fop-payment-over-limit',
        `Без запиту — до ${formatMoneyIn(new Prisma.Decimal(access.maxAmount), Currency.UAH)}. Більшу суму оформіть запитом «Наш ФОП».`,
      );
    }
    if (!access.fops.some((fop) => fop.label === plan.fop)) {
      throw refuse(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'fop-payment-unknown-fop',
        'Оберіть ФОП чи ТОВ зі списку вашого проєкту.',
      );
    }
  }

  /** Refuses what `create` would refuse about the number, before the manager attaches a receipt. */
  async preview(plan: FopPaymentPlan): Promise<BotReply> {
    await this.refuseTaken(plan);
    return {
      html: [
        ...lines(plan),
        '',
        'Додайте квитанцію й натисніть «Прийняти»: створю замовлення.',
      ].join('\n'),
    };
  }

  async create(
    manager: Manager,
    plan: FopPaymentPlan,
    files: TelegramFileRef[],
  ): Promise<DirectOrdersResult> {
    await this.assertAllowed(manager, plan);
    if (files.length === 0) {
      throw refuse(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'receipt-required',
        'Додайте квитанцію до картки, потім натисніть «Прийняти».',
      );
    }
    await this.refuseTaken(plan);
    const order = await this.orders.create(
      manager.id,
      {
        orderNumber: plan.number,
        clientName: plan.fop,
        amountDue: plan.amount.toFixed(2),
        orderType: OrderType.REGULAR,
        channel: OrderChannel.OUR_ACCOUNT,
        ourFop: plan.fop,
        paidAt: plan.paidAt,
        comment: [LABEL, `оф. документи: ${plan.officialDocs ? 'так' : 'ні'}`, plan.comment]
          .filter(Boolean)
          .join(' · '),
      },
      { notify: false },
    );
    const notice = [
      ...lines(plan),
      '',
      `Менеджер: ${escapeHtml(manager.name)}`,
      `Створено: ${formatKyivDateTime(new Date())}`,
    ].join('\n');
    try {
      // no verify buttons: the bank confirms a payment to our own account
      await this.notifier.notify(order, manager, files, notice, []);
    } catch (error) {
      this.logger.error(`Notice of fop payment ${plan.number} failed`, error);
      return {
        orderNumbers: [plan.number],
        skipped: [],
        note: `Замовлення № ${plan.number} створено, але квитанція не дійшла до «Оплати». Надішліть її відповіддю на картку.`,
      };
    }
    return { orderNumbers: [plan.number], skipped: [] };
  }

  private async refuseTaken(plan: FopPaymentPlan): Promise<void> {
    if (await this.orders.findWithBalance(plan.number)) {
      throw refuse(
        HttpStatus.CONFLICT,
        'order-taken',
        `№ ${plan.number} вже є в системі. Оформіть оплату запитом.`,
      );
    }
  }
}
