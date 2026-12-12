// eslint-disable-next-line @typescript-eslint/no-require-imports
const { backfillForeignFop } = require('../../scripts/backfill-foreign-fop-channel.cjs') as {
  backfillForeignFop: (deps: {
    listCards: (since: Date) => Promise<{ requestId: string; orderIds: number[] }[]>;
    kindOf: (requestId: string) => Promise<string | null>;
    markForeignFop: (orderIds: number[]) => Promise<number>;
  }) => (since: Date) => Promise<{ updated: number; failed: string[]; firstError: string | null }>;
};

describe('backfillForeignFop', () => {
  const since = new Date('2026-11-23T00:00:00+02:00');

  it('marks only the orders of foreign FOP requests and reports the ones finance did not answer', async () => {
    const listCards = jest.fn().mockResolvedValue([
      { requestId: 'r-foreign', orderIds: [1, 2] },
      { requestId: 'r-ours', orderIds: [3] },
      { requestId: 'r-down', orderIds: [4] },
    ]);
    const kindOf = jest.fn((id: string) =>
      id === 'r-down'
        ? Promise.reject(new Error('timeout'))
        : Promise.resolve(id === 'r-foreign' ? 'foreign_fop' : 'our_fop'),
    );
    const markForeignFop = jest.fn((ids: number[]) => Promise.resolve(ids.length));

    const result = await backfillForeignFop({ listCards, kindOf, markForeignFop })(since);

    expect(listCards).toHaveBeenCalledWith(since);
    expect(markForeignFop).toHaveBeenCalledTimes(1);
    expect(markForeignFop).toHaveBeenCalledWith([1, 2]);
    expect(result).toEqual({ updated: 2, failed: ['r-down'], firstError: 'timeout' });
  });

  it('skips cards that created no orders', async () => {
    const markForeignFop = jest.fn();
    await backfillForeignFop({
      listCards: () => Promise.resolve([{ requestId: 'r', orderIds: [] }]),
      kindOf: () => Promise.resolve('foreign_fop'),
      markForeignFop,
    })(since);
    expect(markForeignFop).not.toHaveBeenCalled();
  });
});
