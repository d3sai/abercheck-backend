import { HttpStatus, Injectable } from '@nestjs/common';
import { ApiError } from '../../common/api-error';
import { PrismaService } from '../../common/prisma/prisma.service';
import type { Manager } from '../../generated/prisma/client';
import { AttachmentsService } from '../attachments/attachments.service';
import { initiatorOf } from '../cabinet/cabinet-access';
import { OrdersService } from '../orders/orders.service';
import { RequisitesService } from '../requisites/requisites.service';
import {
  type ProblemCode,
  fixedCodesOf,
  problemsOf,
} from '../telegram/verification/verification.messages';
import type { OrderFixMiniappDto } from './miniapp.dto';
import { RequestCompletionService } from './request-completion.service';

export interface OrderFixView {
  id: number;
  orderNumber: string;
  clientName: string;
  currency: string;
  problems: ProblemCode[];
  fixed: ProblemCode[];
  amountDue: string;
  paidAt: string | null;
  comment: string | null;
  sheetUrl: string | null;
  period: string | null;
  requestId: string | null;
  requisites:
    | {
        id: number;
        payerName: string;
        account: string | null;
        amount: string;
        paidAt: string | null;
      }[]
    | null;
  progress: { paid: string; due: string } | null;
}

const ALLOWED: Record<keyof OrderFixMiniappDto, ProblemCode[]> = {
  amountDue: ['sum'],
  amounts: ['sum'],
  comment: ['payee', 'cash', 'requisites'],
  sheetUrl: ['sheet'],
  period: ['period'],
};

const invalid = (message: string): ApiError =>
  new ApiError(HttpStatus.BAD_REQUEST, 'invalid-request', message);

@Injectable()
export class OrderFixService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    private readonly requisites: RequisitesService,
    private readonly completion: RequestCompletionService,
    private readonly attachments: AttachmentsService,
  ) {}

  async view(manager: Manager, orderId: number): Promise<OrderFixView> {
    const { order, card } = await this.own(manager, orderId);
    const fixed = fixedCodesOf(order.problem, order.problemAt, order.fixes ?? []);
    const [rows, progress] = card
      ? await Promise.all([
          this.requisites.forOrders(card.orderIds),
          this.requisites.progress(card.orderIds),
        ])
      : [null, null];
    return {
      id: order.id,
      orderNumber: order.orderNumber,
      clientName: order.clientName,
      currency: order.currency,
      problems: problemsOf(order.problem).filter((code) => !fixed.includes(code)),
      fixed,
      amountDue: order.amountDue.toFixed(2),
      paidAt: order.paidAt?.toISOString() ?? null,
      comment: order.comment,
      sheetUrl: order.sheetUrl,
      period: order.period,
      requestId: card?.requestId ?? null,
      requisites:
        rows?.map((row) => ({
          id: row.id,
          payerName: row.payerName,
          account: row.account,
          amount: row.amount.toFixed(2),
          paidAt: row.paidAt?.toISOString() ?? null,
        })) ?? null,
      progress: progress && { paid: progress.paid.toFixed(2), due: progress.due.toFixed(2) },
    };
  }

  async fix(manager: Manager, orderId: number, dto: OrderFixMiniappDto): Promise<OrderFixView> {
    const { order, card } = await this.own(manager, orderId);
    const problems = problemsOf(order.problem);
    if (problems.length === 0) {
      throw new ApiError(HttpStatus.CONFLICT, 'no-problem', 'Фінансист не позначав проблем');
    }
    const given = (Object.keys(ALLOWED) as (keyof OrderFixMiniappDto)[]).filter(
      (field) => dto[field] !== undefined,
    );
    if (given.length === 0) throw invalid('Ви нічого не змінили.');
    if (given.some((field) => !ALLOWED[field].some((code) => problems.includes(code)))) {
      throw new ApiError(
        HttpStatus.BAD_REQUEST,
        'not-flagged',
        'Фінансист не позначав проблем із цим полем',
      );
    }
    if (dto.amounts && !card) throw invalid('У замовлення немає оплат запиту.');

    const { amounts, ...fields } = dto;
    const update = Object.fromEntries(
      Object.entries(fields).filter(([, value]) => value !== undefined),
    );
    if (amounts && card) {
      await this.completion.editPaymentAmounts(manager, card.requestId, amounts);
    }
    if (Object.keys(update).length > 0) {
      await this.orders.update(order.orderNumber, update, initiatorOf(manager));
      if (card && update.amountDue !== undefined) await this.completion.syncClosing(card);
    }
    return this.view(manager, orderId);
  }

  async addFiles(
    manager: Manager,
    orderId: number,
    files: Express.Multer.File[],
  ): Promise<{ attached: number }> {
    const { order } = await this.own(manager, orderId);
    if (files.length === 0) {
      throw new ApiError(HttpStatus.BAD_REQUEST, 'no-files', 'Додайте хоча б один файл');
    }
    const saved = await this.attachments.save(order, files, initiatorOf(manager), true);
    return { attached: saved.length };
  }

  private async own(manager: Manager, orderId: number) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { fixes: { select: { codes: true, createdAt: true } } },
    });
    if (order?.managerId !== manager.id) {
      throw new ApiError(HttpStatus.NOT_FOUND, 'not-found', 'Замовлення не знайдено');
    }
    const card = await this.prisma.financeRequestCard.findFirst({
      where: { orderIds: { has: orderId }, managerId: manager.id },
    });
    return { order, card };
  }
}
