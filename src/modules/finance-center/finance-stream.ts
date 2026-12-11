import { Injectable, type MessageEvent } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { debounceTime, interval, map, merge, type Observable, of, Subject } from 'rxjs';
import { PaymentEvents } from '../payments/payment-ingestion.types';
import { OrderEvents } from '../orders/order.events';
import { RefundEvents } from '../refunds/refund.events';
import { FinanceEvents } from './finance.events';

const SETTLE_MS = 300;
const KEEP_ALIVE_MS = 20_000;

@Injectable()
export class FinanceStream {
  private readonly changes = new Subject<void>();

  @OnEvent(FinanceEvents.Changed)
  @OnEvent(OrderEvents.Created)
  @OnEvent(OrderEvents.Deleted)
  @OnEvent(PaymentEvents.Recorded)
  @OnEvent(PaymentEvents.Unmatched)
  @OnEvent(RefundEvents.Recorded)
  @OnEvent(RefundEvents.OrderCancelled)
  changed(): void {
    this.changes.next();
  }

  stream(): Observable<MessageEvent> {
    return merge(
      of({ comment: 'connected' }),
      this.changes.pipe(
        debounceTime(SETTLE_MS),
        map(() => ({ type: 'changed', data: 'changed' })),
      ),
      interval(KEEP_ALIVE_MS).pipe(map(() => ({ comment: 'keep-alive' }))),
    );
  }
}
