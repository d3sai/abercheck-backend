import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectBot } from 'nestjs-telegraf';
import { Telegraf } from 'telegraf';
import type { Convenience, Message } from 'telegraf/types';
import type { EnvironmentVariables } from '../../common/config/env.validation';
import { optionalPositiveInt } from '../../common/config/optional-config';
import type { Order, OrderAttachment } from '../../generated/prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import type { Initiator } from '../refunds/refund.events';
import {
  escapeHtml,
  formatKyivDateTime,
  formatKyivPaidAt,
  formatMoneyIn,
} from '../telegram/core/format';
import { formatRate } from '../telegram/notifications/order-templates';
import { AttachmentNotFoundError, AttachmentStorageError } from './attachments.errors';
import { markManagerActed } from '../orders/order-ledger';
import { OrderEvents } from '../orders/order.events';

type CaptionOrder = Pick<
  Order,
  'orderNumber' | 'clientName' | 'amountDue' | 'currency' | 'exchangeRate' | 'comment' | 'paidAt'
>;

export interface TelegramFileRef {
  fileId: string;
  filename: string;
  mimeType: string;
  size: number;
  kind: 'photo' | 'document';
}

type SentMedia = Message.DocumentMessage | Message.PhotoMessage;

function fileIdOf(sent: SentMedia): string {
  return 'document' in sent ? sent.document.file_id : sent.photo[sent.photo.length - 1]!.file_id;
}

// the whole order, so the file in «Оплати» reads on its own
function caption(order: CaptionOrder, uploader: Initiator): string {
  return [
    `📎 <b>${escapeHtml(order.clientName)}</b>`,
    `№ ${escapeHtml(order.orderNumber)}`,
    `Сума: ${formatMoneyIn(order.amountDue, order.currency)}`,
    ...(order.exchangeRate ? [`Курс: ${formatRate(order.exchangeRate)}`] : []),
    ...(order.paidAt ? [`Дата оплати: ${formatKyivPaidAt(order.paidAt)}`] : []),
    ...(order.comment ? [`Коментар: ${escapeHtml(order.comment.slice(0, 300))}`] : []),
    `Завантажено: ${escapeHtml(uploader.name)} · ${formatKyivDateTime(new Date())}`,
  ].join('\n');
}

const replyTo = (messageId: number | undefined) =>
  messageId === undefined
    ? {}
    : { reply_parameters: { message_id: messageId, allow_sending_without_reply: true } };

@Injectable()
export class AttachmentsService {
  private readonly logger = new Logger(AttachmentsService.name);
  private readonly storageChatId: number;
  // files live in the «Оплати» topic next to the order notices, not in the group's general topic
  private readonly storageThreadId: number | undefined;

  constructor(
    private readonly prisma: PrismaService,
    @InjectBot() private readonly bot: Telegraf,
    config: ConfigService<EnvironmentVariables, true>,
    private readonly events: EventEmitter2,
  ) {
    this.storageChatId = config.get('TELEGRAM_ADMIN_CHAT_ID', { infer: true });
    this.storageThreadId = optionalPositiveInt(config, 'TELEGRAM_TOPIC_PAYMENTS_ID');
  }

  /** The notice of the order in the chat, or its first file when the notice went with it. */
  private async anchorOf(orderId: number): Promise<number | undefined> {
    const row = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        adminMessageId: true,
        attachments: { orderBy: { id: 'asc' }, take: 1, select: { telegramMessageId: true } },
      },
    });
    return row?.adminMessageId ?? row?.attachments[0]?.telegramMessageId ?? undefined;
  }

  async save(
    order: CaptionOrder & { id: number },
    files: Express.Multer.File[],
    uploader: Initiator,
    keepMessageOnDelete: boolean,
  ): Promise<OrderAttachment[]> {
    const anchor = await this.anchorOf(order.id);
    // in parallel: one by one, a few phone photos outlast the Mini App's wait for the upload
    const saved = await Promise.all(
      files.map((file) =>
        this.store(
          order,
          uploader,
          keepMessageOnDelete,
          { filename: file.originalname, mimeType: file.mimetype, size: file.size },
          () =>
            this.bot.telegram.sendDocument(
              this.storageChatId,
              { source: file.buffer, filename: file.originalname },
              {
                caption: caption(order, uploader),
                parse_mode: 'HTML',
                message_thread_id: this.storageThreadId,
                ...replyTo(anchor),
              },
            ),
        ),
      ),
    );
    await markManagerActed(this.prisma, [order.id]);
    this.reportFiles(
      order.id,
      files.map((file) => file.originalname),
      uploader,
    );
    return saved;
  }

  async saveFromTelegram(
    order: CaptionOrder & { id: number },
    files: TelegramFileRef[],
    uploader: Initiator,
    keepMessageOnDelete: boolean,
    groupCaption?: string,
  ): Promise<OrderAttachment[]> {
    if (files.length === 0) {
      return [];
    }

    // a caption from the caller means the notice goes with the files; otherwise they answer the notice
    const anchor = groupCaption === undefined ? await this.anchorOf(order.id) : undefined;
    const groups = (['photo', 'document'] as const)
      .map((kind) => ({ kind, files: files.filter((f) => f.kind === kind) }))
      .filter((group) => group.files.length > 0);

    const attachments: OrderAttachment[] = [];
    for (const [index, group] of groups.entries()) {
      const captionText =
        index === groups.length - 1 ? (groupCaption ?? caption(order, uploader)) : undefined;
      attachments.push(
        ...(await this.saveGroup(
          order,
          uploader,
          keepMessageOnDelete,
          group.kind,
          group.files,
          captionText,
          anchor,
        )),
      );
    }
    await markManagerActed(this.prisma, [order.id]);
    this.reportFiles(
      order.id,
      files.map((file) => file.filename),
      uploader,
    );
    return attachments;
  }

  private reportFiles(orderId: number, names: string[], by: Initiator): void {
    this.events.emit(OrderEvents.ManagerChanged, {
      orderIds: [orderId],
      codes: ['receipt', 'processing'],
      changes: [`додано файли: ${names.join(', ')}`],
      by,
    });
  }

  private async saveGroup(
    order: CaptionOrder & { id: number },
    uploader: Initiator,
    keepMessageOnDelete: boolean,
    kind: 'photo' | 'document',
    files: TelegramFileRef[],
    captionText: string | undefined,
    anchor: number | undefined,
  ): Promise<OrderAttachment[]> {
    if (files.length === 1) {
      const file = files[0]!;
      return [
        await this.store(order, uploader, keepMessageOnDelete, file, () =>
          kind === 'photo'
            ? this.bot.telegram.sendPhoto(this.storageChatId, file.fileId, {
                caption: captionText,
                parse_mode: 'HTML',
                message_thread_id: this.storageThreadId,
                ...replyTo(anchor),
              })
            : this.bot.telegram.sendDocument(this.storageChatId, file.fileId, {
                caption: captionText,
                parse_mode: 'HTML',
                message_thread_id: this.storageThreadId,
                ...replyTo(anchor),
              }),
        ),
      ];
    }

    const media = files.map((file, index) => ({
      type: kind,
      media: file.fileId,
      ...(index === files.length - 1 && captionText
        ? { caption: captionText, parse_mode: 'HTML' as const }
        : {}),
    })) as unknown as Convenience.MediaGroup;
    let sent: SentMedia[];
    try {
      sent = (await this.bot.telegram.sendMediaGroup(this.storageChatId, media, {
        message_thread_id: this.storageThreadId,
        ...replyTo(anchor),
      })) as SentMedia[];
    } catch (error) {
      this.logger.error(`Failed to store attachments for order #${order.id} in Telegram`, error);
      throw new AttachmentStorageError(error);
    }

    return Promise.all(
      files.map((file, index) =>
        this.record(order, uploader, keepMessageOnDelete, file, sent[index]!),
      ),
    );
  }

  private async store(
    order: CaptionOrder & { id: number },
    uploader: Initiator,
    keepMessageOnDelete: boolean,
    meta: Pick<TelegramFileRef, 'filename' | 'mimeType' | 'size'>,
    send: () => Promise<SentMedia>,
  ): Promise<OrderAttachment> {
    let sent: SentMedia;
    try {
      sent = await send();
    } catch (error) {
      this.logger.error(`Failed to store an attachment for order #${order.id} in Telegram`, error);
      throw new AttachmentStorageError(error);
    }
    return this.record(order, uploader, keepMessageOnDelete, meta, sent);
  }

  private record(
    order: CaptionOrder & { id: number },
    uploader: Initiator,
    keepMessageOnDelete: boolean,
    meta: Pick<TelegramFileRef, 'filename' | 'mimeType' | 'size'>,
    sent: SentMedia,
  ): Promise<OrderAttachment> {
    return this.prisma.orderAttachment.create({
      data: {
        orderId: order.id,
        filename: meta.filename,
        mimeType: meta.mimeType,
        size: meta.size,
        telegramFileId: fileIdOf(sent),
        telegramMessageId: sent.message_id,
        uploadedByTelegramId: uploader.telegramId,
        uploadedByName: uploader.name,
        keepMessageOnDelete,
      },
    });
  }

  list(orderId: number): Promise<OrderAttachment[]> {
    return this.prisma.orderAttachment.findMany({
      where: { orderId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async find(orderId: number, id: number): Promise<OrderAttachment> {
    const attachment = await this.prisma.orderAttachment.findFirst({ where: { id, orderId } });
    if (!attachment) {
      throw new AttachmentNotFoundError(id);
    }
    return attachment;
  }

  async readFile(attachment: OrderAttachment): Promise<Buffer> {
    let url: URL;
    try {
      url = await this.bot.telegram.getFileLink(attachment.telegramFileId);
    } catch (error) {
      throw new AttachmentStorageError(error);
    }
    const response = await fetch(url);
    if (!response.ok) {
      throw new AttachmentStorageError(
        new Error(`Telegram file download responded ${response.status}`),
      );
    }
    return Buffer.from(await response.arrayBuffer());
  }

  async remove(orderId: number, id: number): Promise<void> {
    const attachment = await this.find(orderId, id);
    await this.prisma.orderAttachment.delete({ where: { id: attachment.id } });
    await this.discardMessage(attachment);
  }

  async discardMessage(attachment: OrderAttachment): Promise<void> {
    if (attachment.keepMessageOnDelete) {
      return;
    }
    await this.bot.telegram
      .deleteMessage(this.storageChatId, attachment.telegramMessageId)
      .catch((error) =>
        this.logger.warn(
          `Failed to delete Telegram message for attachment #${attachment.id}`,
          error,
        ),
      );
  }
}
