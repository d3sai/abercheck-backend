import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import { kyivDateTime } from '../../../../src/common/kyiv-time';
import { PrismaService } from '../../../../src/common/prisma/prisma.service';
import { Currency, OrderStatus, Prisma } from '../../../../src/generated/prisma/client';
import { TelegramSender } from '../../../../src/modules/telegram/core/telegram-sender';
import { OrderVerificationService } from '../../../../src/modules/telegram/verification/order-verification.service';
import {
  reasonButtons,
  verifyButtons,
} from '../../../../src/modules/telegram/verification/verification.messages';

const ADMIN_CHAT = -1001234567890;
const admin = { telegramId: 1n, name: 'Ірина' };
const anyDate = expect.any(Date) as unknown as Date;
const fresh = (id: number) => ({
  id,
  verifiedAt: null,
  verifiedByName: null,
  problem: null,
  problemAt: null,
  problemByName: null,
});

describe('OrderVerificationService', () => {
  const prisma = {
    order: { findUnique: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() },
    financeRequestCard: { findFirst: jest.fn() },
    financeChatMessage: { findFirst: jest.fn() },
  };
  const events = { emit: jest.fn() };
  const sender = {
    adminChatId: ADMIN_CHAT,
    miniAppUrl: undefined as string | undefined,
    editButtons: jest.fn(),
    sendToTopic: jest.fn(),
    send: jest.fn(),
    editMessage: jest.fn(),
  };
  let service: OrderVerificationService;

  const stored = (patch: Record<string, unknown> = {}) => ({
    ...fresh(7),
    verifyMessageId: 500,
    orderNumber: '0000-076454',
    clientName: 'Берчатова Л.О.',
    amountDue: new Prisma.Decimal('13309'),
    currency: Currency.UAH,
    manager: { telegramId: 9n, name: 'Діана' },
    ...patch,
  });

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        OrderVerificationService,
        { provide: PrismaService, useValue: prisma },
        { provide: TelegramSender, useValue: sender },
        { provide: EventEmitter2, useValue: events },
      ],
    }).compile();
    service = moduleRef.get(OrderVerificationService);
  });

  afterEach(() => {
    jest.resetAllMocks();
    sender.miniAppUrl = undefined;
  });

  describe('attachControls', () => {
    it('should put the buttons on the notice and remember it', async () => {
      sender.editButtons.mockResolvedValue(true);

      await service.attachControls([{ id: 7, orderNumber: 'A' }], 500);

      expect(sender.editButtons).toHaveBeenCalledWith(ADMIN_CHAT, 500, verifyButtons(fresh(7)));
      expect(sender.sendToTopic).not.toHaveBeenCalled();
      expect(prisma.order.updateMany).toHaveBeenCalledWith({
        where: { id: { in: [7] } },
        data: { verifyMessageId: 500 },
      });
    });

    it('should post «🔎 Звірка» under an album, which takes no buttons', async () => {
      sender.editButtons.mockResolvedValue(false);
      sender.sendToTopic.mockResolvedValue(501);

      await service.attachControls(
        [
          { id: 7, orderNumber: 'A' },
          { id: 8, orderNumber: 'B' },
        ],
        500,
      );

      expect(sender.sendToTopic).toHaveBeenCalledWith(
        'payments',
        '🔎 Звірка № A, B',
        verifyButtons(fresh(7)),
        { replyTo: 500 },
      );
      expect(prisma.order.updateMany).toHaveBeenCalledWith({
        where: { id: { in: [7, 8] } },
        data: { verifyMessageId: 501 },
      });
    });

    it('should post «🔎 Звірка» on its own when the notice id is unknown', async () => {
      sender.sendToTopic.mockResolvedValue(501);

      await service.attachControls([{ id: 7, orderNumber: 'A' }], null);

      expect(sender.editButtons).not.toHaveBeenCalled();
      expect(sender.sendToTopic).toHaveBeenCalledWith(
        'payments',
        '🔎 Звірка № A',
        verifyButtons(fresh(7)),
        {},
      );
    });

    it('should not throw when Telegram refuses both', async () => {
      sender.editButtons.mockResolvedValue(false);
      sender.sendToTopic.mockResolvedValue(null);

      await expect(service.attachControls([{ id: 7, orderNumber: 'A' }], 500)).resolves.toBe(
        undefined,
      );
      expect(prisma.order.updateMany).not.toHaveBeenCalled();
      expect(sender.sendToTopic).toHaveBeenLastCalledWith(
        'payments',
        '⚠️ Кнопки звірки не додано: № A',
      );
    });

    it('should not throw when the database fails', async () => {
      sender.editButtons.mockResolvedValue(true);
      prisma.order.updateMany.mockRejectedValue(new Error('db down'));

      await expect(service.attachControls([{ id: 7, orderNumber: 'A' }], 500)).resolves.toBe(
        undefined,
      );
      expect(sender.sendToTopic).toHaveBeenCalledWith(
        'payments',
        '⚠️ Кнопки звірки не додано: № A',
      );
    });

    it('should do nothing for no orders', async () => {
      await service.attachControls([], 500);

      expect(sender.editButtons).not.toHaveBeenCalled();
      expect(sender.sendToTopic).not.toHaveBeenCalled();
    });
  });

  describe('telling the finance center', () => {
    it('should say the finance data changed on verify, undo and problem', async () => {
      prisma.order.findUnique.mockResolvedValue(stored());

      await service.verify(7, admin);
      await service.undo(7);
      await service.problem(7, ['sum'], admin);

      expect(events.emit.mock.calls).toEqual([
        ['finance.changed'],
        ['finance.changed'],
        ['finance.changed'],
      ]);
    });
  });

  describe('verify', () => {
    it('should verify every order of the card', async () => {
      prisma.order.findUnique.mockResolvedValue(stored());

      const result = await service.verify(7, admin);

      expect(prisma.order.updateMany).toHaveBeenCalledWith({
        where: { verifyMessageId: 500 },
        data: {
          verifiedAt: anyDate,
          verifiedByName: 'Ірина',
          problem: null,
          problemAt: null,
          problemByName: null,
        },
      });
      expect(result).toEqual({
        buttons: [[expect.objectContaining({ callback_data: 'vf:undo:7' })]],
      });
      expect((result as { buttons: { text: string }[][] }).buttons[0]![0]!.text).toContain(
        '✅ Звірено · Ірина',
      );
    });

    it('should verify the order alone when its buttons are not stored', async () => {
      prisma.order.findUnique.mockResolvedValue(stored({ verifyMessageId: null }));

      await service.verify(7, admin);

      expect(prisma.order.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 7 } }),
      );
    });

    it('should answer the verified state when pressed twice', async () => {
      prisma.order.findUnique.mockResolvedValue(stored());

      await service.verify(7, admin);
      const again = await service.verify(7, admin);

      expect(again).toEqual({
        buttons: [[expect.objectContaining({ callback_data: 'vf:undo:7' })]],
      });
    });

    it('should refuse an order that is gone', async () => {
      prisma.order.findUnique.mockResolvedValue(null);

      expect(await service.verify(7, admin)).toEqual({ error: '⚠️ Замовлення не знайдено' });
      expect(prisma.order.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('undo', () => {
    it('should clear the verification', async () => {
      prisma.order.findUnique.mockResolvedValue(
        stored({ verifiedAt: new Date(), verifiedByName: 'Ірина' }),
      );

      const result = await service.undo(7);

      expect(prisma.order.updateMany).toHaveBeenCalledWith({
        where: { verifyMessageId: 500 },
        data: { verifiedAt: null, verifiedByName: null },
      });
      expect(result).toEqual({ buttons: verifyButtons(fresh(7)) });
    });
  });

  describe('problem', () => {
    it('should store the problem and tell the manager', async () => {
      prisma.order.findUnique.mockResolvedValue(stored());
      sender.send.mockResolvedValue(1);

      const result = await service.problem(7, ['processing'], admin);

      expect(prisma.order.updateMany).toHaveBeenCalledWith({
        where: { verifyMessageId: 500 },
        data: {
          problem: 'processing',
          problemAt: anyDate,
          problemByName: 'Ірина',
          verifiedAt: null,
          verifiedByName: null,
        },
      });
      expect(sender.send).toHaveBeenCalledWith(
        9n,
        '⚠️ Фінансист: № 0000-076454 (Берчатова Л.О., 13 309 грн): квитанція в обробці',
        undefined,
        false,
        {},
      );
      expect(result).toMatchObject({
        delivered: true,
        buttons: [
          [expect.objectContaining({ callback_data: 'vf:bad:7' })],
          [expect.objectContaining({ callback_data: 'vf:ok:7' })],
        ],
      });
    });

    it('should answer the request card of the manager when there is one', async () => {
      prisma.order.findUnique.mockResolvedValue(stored());
      prisma.financeRequestCard.findFirst.mockResolvedValue({ managerMessageId: 31 });
      sender.send.mockResolvedValue(1);

      await service.problem(7, ['sum'], admin);

      expect(prisma.financeRequestCard.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { orderIds: { has: 7 }, managerChatId: 9n },
        }),
      );
      expect(sender.send).toHaveBeenCalledWith(9n, expect.any(String), undefined, false, {
        replyTo: 31,
      });
    });

    it('should take the button off the previous notice when the financier flags again', async () => {
      prisma.order.findUnique.mockResolvedValue(
        stored({
          problem: 'date',
          problemAt: new Date('2026-12-11T10:00:00Z'),
          problemMessageId: 31,
        }),
      );
      sender.send.mockResolvedValue(32);

      await service.problem(7, ['date', 'receipt'], admin);

      expect(sender.editMessage).toHaveBeenCalledWith(
        9n,
        31,
        '⚠️ Фінансист: № 0000-076454 (Берчатова Л.О., 13 309 грн): немає дати\n\n↪️ Замінено новим повідомленням нижче',
        undefined,
      );
    });

    it('should only take the button off a notice of a problem already verified', async () => {
      prisma.order.findUnique.mockResolvedValue(stored({ problem: null, problemMessageId: 31 }));
      sender.send.mockResolvedValue(32);

      await service.problem(7, ['date'], admin);

      expect(sender.editMessage).not.toHaveBeenCalled();
      expect(sender.editButtons).toHaveBeenCalledWith(9n, 31, []);
    });

    it('should remember the notice in the manager chat', async () => {
      prisma.order.findUnique.mockResolvedValue(stored());
      sender.send.mockResolvedValue(4242);

      await service.problem(7, ['sum'], admin);

      expect(prisma.order.updateMany).toHaveBeenLastCalledWith({
        where: { verifyMessageId: 500 },
        data: { problemMessageId: 4242 },
      });
    });

    it('should answer the order card when there is no request card', async () => {
      prisma.order.findUnique.mockResolvedValue(stored());
      prisma.financeRequestCard.findFirst.mockResolvedValue(null);
      prisma.financeChatMessage.findFirst.mockResolvedValue({ messageId: 321 });
      sender.send.mockResolvedValue(1);

      await service.problem(7, ['sum'], admin);

      expect(prisma.financeChatMessage.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { chatId: 9n, requestId: 'order:0000-076454' },
          orderBy: { createdAt: 'desc' },
        }),
      );
      expect(sender.send).toHaveBeenCalledWith(9n, expect.any(String), undefined, false, {
        replyTo: 321,
      });
    });

    it('should prefer the request card', async () => {
      prisma.order.findUnique.mockResolvedValue(stored());
      prisma.financeRequestCard.findFirst.mockResolvedValue({ managerMessageId: 31 });
      prisma.financeChatMessage.findFirst.mockResolvedValue({ messageId: 321 });
      sender.send.mockResolvedValue(1);

      await service.problem(7, ['sum'], admin);

      expect(prisma.financeChatMessage.findFirst).not.toHaveBeenCalled();
      expect(sender.send).toHaveBeenCalledWith(9n, expect.any(String), undefined, false, {
        replyTo: 31,
      });
    });

    it('should send on its own when no card is known', async () => {
      prisma.order.findUnique.mockResolvedValue(stored());
      sender.send.mockResolvedValue(1);

      await service.problem(7, ['sum'], admin);

      expect(sender.send).toHaveBeenCalledWith(9n, expect.any(String), undefined, false, {});
    });

    it('should add the fix button', async () => {
      sender.miniAppUrl = 'https://app.test/tg/request';
      prisma.order.findUnique.mockResolvedValue(stored());
      sender.send.mockResolvedValue(1);

      await service.problem(7, ['sum'], admin);

      expect(sender.send).toHaveBeenCalledWith(
        9n,
        expect.any(String),
        [[{ text: '✏️ Виправити', web_app: { url: 'https://app.test/tg/request?mode=fix&id=7' } }]],
        false,
        {},
      );
    });

    it('should say the manager was not reached, and still show the problem', async () => {
      prisma.order.findUnique.mockResolvedValue(stored());
      sender.send.mockResolvedValue(null);

      const result = await service.problem(7, ['sum'], admin);

      expect(result).toMatchObject({ delivered: false });
      expect(result).toHaveProperty('buttons');
    });

    it('should refuse an order that is gone', async () => {
      prisma.order.findUnique.mockResolvedValue(null);

      expect(await service.problem(7, ['sum'], admin)).toEqual({
        error: '⚠️ Замовлення не знайдено',
      });
      expect(sender.send).not.toHaveBeenCalled();
    });
  });

  describe('reasons and back', () => {
    it('should list the reasons', async () => {
      prisma.order.findUnique.mockResolvedValue(stored());

      expect(await service.reasons(7)).toEqual({ buttons: reasonButtons(7, 0) });
      expect(await service.reasons(7, 3)).toEqual({ buttons: reasonButtons(7, 3) });
    });

    it('should go back to the state with the fixed reasons', async () => {
      prisma.order.findUnique.mockResolvedValue({
        ...fresh(7),
        problem: 'date,sum',
        problemAt: kyivDateTime(2026, 11, 23, 18, 10),
        problemByName: 'Ірина',
        verifyMessageId: 500,
        fixes: [{ codes: ['sum'], createdAt: kyivDateTime(2026, 11, 23, 19, 0), byName: 'Уляна' }],
      });

      const result = await service.back(7);

      expect(result).toEqual({
        buttons: verifyButtons({
          ...fresh(7),
          problem: 'date,sum',
          problemAt: kyivDateTime(2026, 11, 23, 18, 10),
          problemByName: 'Ірина',
          fixed: ['sum'],
          fixedByName: 'Уляна',
          fixedAt: kyivDateTime(2026, 11, 23, 19, 0),
        }),
      });
    });

    it('should go back to the stored state', async () => {
      prisma.order.findUnique.mockResolvedValue(
        stored({ problem: 'sum', problemAt: new Date(), problemByName: 'Ірина' }),
      );

      const result = await service.back(7);

      expect(result).toEqual({
        buttons: [
          [expect.objectContaining({ callback_data: 'vf:bad:7' })],
          [expect.objectContaining({ callback_data: 'vf:ok:7' })],
        ],
      });
    });
  });

  describe('digestItems', () => {
    it('should pick open, recent orders that have buttons', async () => {
      prisma.order.findMany.mockResolvedValue([
        { ...stored({ problem: 'sum' }), createdAt: kyivDateTime(2026, 11, 23) },
        { ...stored({ problem: 'unknown-old-code' }), createdAt: kyivDateTime(2026, 11, 23) },
      ]);

      const items = await service.digestItems(kyivDateTime(2026, 11, 24, 9, 0));

      expect(prisma.order.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            verifiedAt: null,
            verifyMessageId: { not: null },
            status: { not: OrderStatus.CANCELLED },
            createdAt: { gte: kyivDateTime(2026, 11, 10, 9, 0) },
          },
        }),
      );
      expect(items.map((item) => item.problems)).toEqual([['sum'], []]);
      expect(items[0]).toMatchObject({ managerName: 'Діана', verifyMessageId: 500 });
    });
  });
});
