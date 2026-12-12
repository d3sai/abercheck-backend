import { Test } from '@nestjs/testing';
import { Currency, OrderChannel, Prisma } from '../../../../src/generated/prisma/client';
import type { OrderCreated } from '../../../../src/modules/orders/order.events';
import { PrismaService } from '../../../../src/common/prisma/prisma.service';
import { OrderNotifier } from '../../../../src/modules/telegram/notifications/order-notifier';
import { TelegramSender } from '../../../../src/modules/telegram/core/telegram-sender';
import { OrderVerificationService } from '../../../../src/modules/telegram/verification/order-verification.service';

describe('OrderNotifier', () => {
  const prisma = { manager: { findUniqueOrThrow: jest.fn() }, order: { update: jest.fn() } };
  const sender = { sendToAdmins: jest.fn() };
  const verification = { attachControls: jest.fn() };
  let notifier: OrderNotifier;

  const event: OrderCreated = {
    order: {
      id: 1,
      orderNumber: '0000-067968',
      baseNumber: '0000-067968',
      clientName: 'ФОП Берчатова Лариса',
      amountDue: new Prisma.Decimal('170.10'),
      currency: Currency.UAH,
      exchangeRate: null,
      comment: null,
      requisites: null,
      paidAt: null,
      ourFop: null,
      period: null,
      sheetUrl: null,
      adminMessageId: null,
      verifiedAt: null,
      verifiedByName: null,
      problem: null,
      problemAt: null,
      problemByName: null,
      verifyMessageId: null,
      orderType: 'REGULAR',
      channel: OrderChannel.OUR_ACCOUNT,
      managerActedAt: null,
      problemMessageId: null,
      status: 'AWAITING_PAYMENT',
      managerId: 7,
      createdAt: new Date('2026-09-12T09:57:00Z'),
      updatedAt: new Date('2026-09-12T09:57:00Z'),
    },
  };

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        OrderNotifier,
        { provide: PrismaService, useValue: prisma },
        { provide: TelegramSender, useValue: sender },
        { provide: OrderVerificationService, useValue: verification },
      ],
    }).compile();

    notifier = moduleRef.get(OrderNotifier);
    prisma.manager.findUniqueOrThrow.mockResolvedValue({ id: 7, name: 'Христина' });
  });

  afterEach(() => jest.resetAllMocks());

  it('should tell the admin chat about the new order', async () => {
    await notifier.onCreated(event);

    expect(prisma.manager.findUniqueOrThrow).toHaveBeenCalledWith({ where: { id: 7 } });
    expect(sender.sendToAdmins).toHaveBeenCalledWith(expect.stringContaining('Нове замовлення'));
    expect(sender.sendToAdmins).toHaveBeenCalledWith(expect.stringContaining('Христина'));
  });

  it('should remember the admin chat message id so the order can be removed from the chat later', async () => {
    sender.sendToAdmins.mockResolvedValue(555);

    await notifier.onCreated(event);

    expect(prisma.order.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { adminMessageId: 555 },
    });
  });

  it('should put the verify buttons on the notice', async () => {
    sender.sendToAdmins.mockResolvedValue(555);

    await notifier.onCreated(event);

    expect(verification.attachControls).toHaveBeenCalledWith([event.order], 555);
  });

  it('should still offer the verify buttons when the notice did not go', async () => {
    sender.sendToAdmins.mockResolvedValue(null);

    await notifier.onCreated(event);

    expect(verification.attachControls).toHaveBeenCalledWith([event.order], null);
  });

  it('should not store anything when the admin message could not be sent', async () => {
    sender.sendToAdmins.mockResolvedValue(null);

    await notifier.onCreated(event);

    expect(prisma.order.update).not.toHaveBeenCalled();
  });

  it('should swallow errors so order creation is not affected', async () => {
    prisma.manager.findUniqueOrThrow.mockRejectedValue(new Error('db down'));

    await expect(notifier.onCreated(event)).resolves.toBeUndefined();
    expect(sender.sendToAdmins).not.toHaveBeenCalled();
  });
});
