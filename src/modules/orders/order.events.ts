import type { Order } from '../../generated/prisma/client';
import type { Initiator } from '../refunds/refund.events';
import type { ProblemCode } from '../telegram/verification/verification.messages';

export interface OrderCreated {
  order: Order;
}

export interface OrderDeleted {
  orderId: number;
}

export const OrderEvents = {
  Created: 'order.created',
  Deleted: 'order.deleted',
  ManagerChanged: 'order.manager-changed',
} as const;

export interface ManagerChange {
  orderIds: number[];
  codes: ProblemCode[];
  changes: string[];
  by: Initiator | null;
}
