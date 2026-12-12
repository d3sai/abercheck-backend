import { OrderChannel, OrderType } from '../../../src/generated/prisma/client';
import {
  CASH_LABEL,
  channelOf,
  FOREIGN_LABEL,
  KIT_LABEL,
} from '../../../src/modules/orders/order-channel';

describe('channelOf', () => {
  it.each([
    [OrderType.REQUISITES, 'Оплата на реквізити', OrderChannel.REQUISITES],
    [OrderType.MINUS_CLOSING, 'Клієнт', OrderChannel.MINUS],
    [OrderType.REGULAR, CASH_LABEL, OrderChannel.CASH],
    [OrderType.REGULAR, KIT_LABEL, OrderChannel.KIT],
    [OrderType.REGULAR, FOREIGN_LABEL, OrderChannel.FOREIGN],
    [OrderType.REGULAR, 'Чужий ФОП', OrderChannel.FOREIGN_FOP],
    [OrderType.REGULAR, 'ФОП Гук В.С', OrderChannel.OUR_ACCOUNT],
  ])('classifies a %s order «%s» as %s', (orderType, clientName, channel) => {
    expect(channelOf({ orderType, clientName })).toBe(channel);
  });
});
