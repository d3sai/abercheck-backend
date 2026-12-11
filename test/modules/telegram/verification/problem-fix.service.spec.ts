import { Logger } from '@nestjs/common';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { kyivDateTime } from '../../../../src/common/kyiv-time';
import type { PrismaService } from '../../../../src/common/prisma/prisma.service';
import { Currency, Prisma } from '../../../../src/generated/prisma/client';
import type { TelegramSender } from '../../../../src/modules/telegram/core/telegram-sender';
import { ProblemFixService } from '../../../../src/modules/telegram/verification/problem-fix.service';

const ADMIN_CHAT = -100500;
const anyDate = expect.any(Date) as unknown as Date;
const problemAt = kyivDateTime(2026, 12, 11, 10, 0);
const uliana = { telegramId: 555n, name: 'Уляна' };

describe('ProblemFixService', () => {
  const prisma = {
    order: { findMany: jest.fn(), updateMany: jest.fn() },
    orderFix: { createMany: jest.fn() },
  };
  const sender = {
    adminChatId: ADMIN_CHAT,
    miniAppUrl: 'https://app.test/tg/request' as string | undefined,
    sendToTopic: jest.fn(),
    editButtons: jest.fn(),
    editMessage: jest.fn(),
  };
  const events = { emit: jest.fn() };
  const service = new ProblemFixService(
    prisma as unknown as PrismaService,
    sender as unknown as TelegramSender,
    events as unknown as EventEmitter2,
  );

  const flagged = (id: number, patch: Record<string, unknown> = {}) => ({
    id,
    orderNumber: `0000-${id}`,
    clientName: 'Оплата готівкою',
    amountDue: new Prisma.Decimal('123'),
    currency: Currency.UAH,
    verifiedAt: null,
    verifiedByName: null,
    problem: 'date,sum',
    problemAt,
    problemByName: 'Марʼяна',
    verifyMessageId: 900,
    problemMessageId: 77,
    manager: { telegramId: 555n, name: 'Уляна' },
    fixes: [] as { codes: string[]; createdAt: Date }[],
    ...patch,
  });

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    prisma.order.findMany.mockResolvedValueOnce([{ baseNumber: '0000-1', verifyMessageId: 900 }]);
  });

  afterEach(() => {
    jest.resetAllMocks();
    jest.restoreAllMocks();
    sender.miniAppUrl = 'https://app.test/tg/request';
  });

  it('should log the fix of the whole verify group and keep it with the manager while a reason is left', async () => {
    prisma.order.findMany.mockResolvedValueOnce([flagged(1), flagged(2)]);

    await service.record({
      orderIds: [1],
      codes: ['sum', 'receipt'],
      changes: ['сума замовлення 123 → 150 грн'],
      by: uliana,
    });

    expect(prisma.order.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: {
          problem: { not: null },
          OR: [{ baseNumber: { in: ['0000-1'] } }, { verifyMessageId: { in: [900] } }],
        },
      }),
    );
    expect(prisma.orderFix.createMany).toHaveBeenCalledWith({
      data: [1, 2].map((orderId) => ({
        orderId,
        codes: ['sum'],
        changes: ['сума замовлення 123 → 150 грн'],
        byName: 'Уляна',
        createdAt: anyDate,
      })),
    });
    expect(prisma.order.updateMany).not.toHaveBeenCalled();
    const [topic, html, , options] = sender.sendToTopic.mock.calls[0] as unknown[];
    expect([topic, options]).toEqual(['payments', { replyTo: 900 }]);
    expect(html).toContain('№ 0000-1, 0000-2');
    expect(html).toContain('⏳ Залишилось: немає дати');
    expect(sender.editButtons).toHaveBeenCalledWith(ADMIN_CHAT, 900, [
      [{ text: '⏳ Немає дати · ✅ 1 з 2', callback_data: 'vf:bad:1' }],
      [{ text: '✅ Звірено', callback_data: 'vf:ok:1' }],
    ]);
    expect(sender.editMessage).toHaveBeenCalledWith(
      555n,
      77,
      expect.stringContaining('⏳ немає дати\n✅ сума не збігається'),
      [[{ text: '✏️ Виправити', web_app: { url: 'https://app.test/tg/request?mode=fix&id=1' } }]],
    );
  });

  it('should send the order back to the financier once every reason is fixed', async () => {
    prisma.order.findMany.mockResolvedValueOnce([
      flagged(1, { fixes: [{ codes: ['date'], createdAt: kyivDateTime(2026, 12, 11, 11, 0) }] }),
    ]);

    await service.record({ orderIds: [1], codes: ['sum'], changes: ['x'], by: uliana });

    expect(prisma.order.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [1] } },
      data: { managerActedAt: anyDate },
    });
    const [, report] = sender.sendToTopic.mock.calls[0] as unknown[];
    expect(report).toContain('✅ Усі проблеми виправлено');
    const [, , buttons0] = sender.editButtons.mock.calls[0] as [
      unknown,
      unknown,
      { text: string }[][],
    ];
    expect(buttons0[0]![0]!.text).toMatch(/^✏️ Виправлено · Уляна · /);
    const [, , notice, buttons] = sender.editMessage.mock.calls[0] as unknown[];
    expect(notice).toContain('✅ Надіслано фінансисту на звірку');
    expect(buttons).toBeUndefined();
  });

  it('should ignore a fix made before the problem was flagged', async () => {
    prisma.order.findMany.mockResolvedValueOnce([
      flagged(1, { fixes: [{ codes: ['date'], createdAt: kyivDateTime(2026, 12, 11, 9, 0) }] }),
    ]);

    await service.record({ orderIds: [1], codes: ['sum'], changes: [], by: uliana });

    expect(prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it('should do nothing for orders without an open problem', async () => {
    prisma.order.findMany.mockResolvedValueOnce([]);

    await service.record({ orderIds: [1], codes: ['sum'], changes: [], by: uliana });

    expect(prisma.orderFix.createMany).not.toHaveBeenCalled();
    expect(sender.sendToTopic).not.toHaveBeenCalled();
  });

  it('should still stamp the fix when Telegram refuses', async () => {
    prisma.order.findMany.mockResolvedValueOnce([flagged(1, { problem: 'sum' })]);
    sender.sendToTopic.mockRejectedValue(new Error('telegram down'));

    await service.onChange({ orderIds: [1], codes: ['sum'], changes: [], by: uliana });

    expect(prisma.order.updateMany).toHaveBeenCalled();
    expect(events.emit).toHaveBeenCalledWith('finance.changed');
  });
});
