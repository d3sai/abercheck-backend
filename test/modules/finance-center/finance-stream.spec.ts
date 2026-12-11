import type { MessageEvent } from '@nestjs/common';
import { FinanceStream } from '../../../src/modules/finance-center/finance-stream';

describe('FinanceStream', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('should open with a comment and tell every change once after a burst settles', () => {
    const stream = new FinanceStream();
    const events: MessageEvent[] = [];
    const subscription = stream.stream().subscribe((event) => events.push(event));

    stream.changed();
    stream.changed();
    jest.advanceTimersByTime(299);
    expect(events).toEqual([{ comment: 'connected' }]);

    jest.advanceTimersByTime(1);
    expect(events).toEqual([{ comment: 'connected' }, { type: 'changed', data: 'changed' }]);
    subscription.unsubscribe();
  });

  it('should keep the connection alive with a comment every 20 seconds', () => {
    const stream = new FinanceStream();
    const events: MessageEvent[] = [];
    const subscription = stream.stream().subscribe((event) => events.push(event));

    jest.advanceTimersByTime(20_000);

    expect(events).toContainEqual({ comment: 'keep-alive' });
    subscription.unsubscribe();
  });
});
