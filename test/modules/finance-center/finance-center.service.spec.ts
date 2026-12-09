import { NotFoundException } from '@nestjs/common';
import { FinanceCenterService } from '../../../src/modules/finance-center/finance-center.service';

describe('FinanceCenterService actions', () => {
  const admin = { telegramId: 111n, name: 'Уляна' };
  const buttons = [[{ text: '✅ Звірено · Уляна', callback_data: 'vf:undo:5' }]];
  const prisma = { order: { findUnique: jest.fn() } };
  const verification = {
    verify: jest.fn(),
    undo: jest.fn(),
    problem: jest.fn(),
  };
  const sender = { adminChatId: -100, editButtons: jest.fn() };
  const payments = { dismiss: jest.fn(), markReviewed: jest.fn() };
  const service = new FinanceCenterService(
    prisma as never,
    verification as never,
    sender as never,
    payments as never,
  );

  beforeEach(() => {
    prisma.order.findUnique.mockResolvedValue({ id: 5, verifyMessageId: 77 });
    verification.verify.mockResolvedValue({ buttons });
    verification.undo.mockResolvedValue({ buttons });
    verification.problem.mockResolvedValue({ buttons, delivered: true });
    sender.editButtons.mockResolvedValue(true);
  });

  afterEach(() => jest.resetAllMocks());

  it('should verify the order and redraw its buttons in the bot', async () => {
    const result = await service.verify(5, admin);

    expect(verification.verify).toHaveBeenCalledWith(5, admin);
    expect(sender.editButtons).toHaveBeenCalledWith(-100, 77, buttons);
    expect(result).toEqual({ ok: true, botUpdated: true });
  });

  it('should keep the verification when the bot message is gone', async () => {
    sender.editButtons.mockResolvedValue(false);

    await expect(service.verify(5, admin)).resolves.toEqual({ ok: true, botUpdated: false });
  });

  it('should not touch the bot for an order without a verify message', async () => {
    prisma.order.findUnique.mockResolvedValue({ id: 5, verifyMessageId: null });

    await expect(service.unverify(5)).resolves.toEqual({ ok: true, botUpdated: null });
    expect(verification.undo).toHaveBeenCalledWith(5);
    expect(sender.editButtons).not.toHaveBeenCalled();
  });

  it('should flag a problem with the chosen reasons', async () => {
    await service.problem(5, ['date', 'processing'], admin);

    expect(verification.problem).toHaveBeenCalledWith(5, ['date', 'processing'], admin);
    expect(sender.editButtons).toHaveBeenCalledWith(-100, 77, buttons);
  });

  it('should tell when the manager could not be reached', async () => {
    verification.problem.mockResolvedValue({ buttons, delivered: false });

    await expect(service.problem(5, ['date'], admin)).resolves.toEqual({
      ok: true,
      botUpdated: true,
      delivered: false,
    });
  });

  it('should answer 404 for an unknown order', async () => {
    prisma.order.findUnique.mockResolvedValue(null);

    await expect(service.verify(404, admin)).rejects.toBeInstanceOf(NotFoundException);
    expect(verification.verify).not.toHaveBeenCalled();
  });
});
