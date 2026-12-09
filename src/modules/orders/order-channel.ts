import { OrderChannel, OrderType } from '../../generated/prisma/client';

export const CASH_LABEL = 'Оплата готівкою';
export const KIT_LABEL = 'Оплата на Кит';
export const FOREIGN_LABEL = 'Оплата закордонного замовлення';
export const FOREIGN_FOP_LABEL = 'Чужий ФОП';

export const VERIFY_CHANNELS: OrderChannel[] = [
  OrderChannel.REQUISITES,
  OrderChannel.FOREIGN_FOP,
  OrderChannel.MINUS,
  OrderChannel.CASH,
  OrderChannel.KIT,
];

export const BANK_CHANNELS: OrderChannel[] = [OrderChannel.OUR_ACCOUNT, OrderChannel.FOREIGN];

const BY_LABEL: Record<string, OrderChannel> = {
  [CASH_LABEL]: OrderChannel.CASH,
  [KIT_LABEL]: OrderChannel.KIT,
  [FOREIGN_LABEL]: OrderChannel.FOREIGN,
  [FOREIGN_FOP_LABEL]: OrderChannel.FOREIGN_FOP,
};

export function channelOf(order: { orderType?: OrderType; clientName: string }): OrderChannel {
  if (order.orderType === OrderType.REQUISITES) return OrderChannel.REQUISITES;
  if (order.orderType === OrderType.MINUS_CLOSING) return OrderChannel.MINUS;
  return BY_LABEL[order.clientName] ?? OrderChannel.OUR_ACCOUNT;
}
