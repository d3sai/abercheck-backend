import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import { Prisma } from '../../../src/generated/prisma/client';
import { PaymentsService } from '../../../src/modules/payments/payments.service';
import { PrismaService } from '../../../src/common/prisma/prisma.service';

describe('PaymentsService.findUnmatchedPage', () => {
  const payment = { findMany: jest.fn(), count: jest.fn() };
  let service: PaymentsService;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        PaymentsService,
        { provide: PrismaService, useValue: { payment } },
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
      ],
    }).compile();

    service = moduleRef.get(PaymentsService);
    payment.findMany.mockResolvedValue([]);
    payment.count.mockResolvedValue(0);
  });

  afterEach(() => jest.resetAllMocks());

  it('should page through unattached payments, newest first', async () => {
    await service.findUnmatchedPage({ skip: 20, take: 10 });

    expect(payment.findMany).toHaveBeenCalledWith({
      where: { orderId: null, dismissedAt: null },
      orderBy: [{ paidAt: 'desc' }, { id: 'desc' }],
      skip: 20,
      take: 10,
    });
    expect(payment.count).toHaveBeenCalledWith({ where: { orderId: null, dismissedAt: null } });
  });

  it('should search by payer, purpose and reported order number', async () => {
    await service.findUnmatchedPage({ text: 'Сидоренко', skip: 0, take: 10 });

    expect(payment.count).toHaveBeenCalledWith({
      where: {
        orderId: null,
        dismissedAt: null,
        OR: [
          { payerName: { contains: 'Сидоренко', mode: 'insensitive' } },
          { purposeText: { contains: 'Сидоренко', mode: 'insensitive' } },
          { reportedOrderNumber: { contains: 'Сидоренко' } },
        ],
      },
    });
  });

  it('should also match the exact amount when the query looks like money', async () => {
    await service.findUnmatchedPage({ text: '2544,09', skip: 0, take: 10 });

    const [{ where }] = payment.count.mock.calls[0] as [{ where: { OR: object[] } }];
    expect(where.OR).toContainEqual({ amount: new Prisma.Decimal('2544.09') });
  });

  it('should search every payment of a period when asked for all of them', async () => {
    const from = new Date('2026-12-01T00:00:00+02:00');
    const to = new Date('2026-12-08T00:00:00+02:00');

    await service.findPage({
      text: 'Сидоренко',
      from,
      to,
      unmatchedOnly: false,
      skip: 0,
      take: 10,
    });

    const where = (payment.findMany.mock.calls[0] as [{ where: object }])[0].where;
    expect(where).toMatchObject({ paidAt: { gte: from, lt: to } });
    expect(where).not.toHaveProperty('orderId');
    expect(where).not.toHaveProperty('dismissedAt');
  });
});
