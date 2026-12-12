-- CreateEnum
CREATE TYPE "order_channel" AS ENUM ('OUR_ACCOUNT', 'REQUISITES', 'FOREIGN_FOP', 'MINUS', 'CASH', 'KIT', 'FOREIGN');

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "channel" "order_channel" NOT NULL DEFAULT 'OUR_ACCOUNT';

-- Backfill: same order as channelOf in src/modules/orders/order-channel.ts
UPDATE "orders" SET "channel" = CASE
  WHEN "order_type" = 'REQUISITES' THEN 'REQUISITES'::"order_channel"
  WHEN "order_type" = 'MINUS_CLOSING' THEN 'MINUS'::"order_channel"
  WHEN "client_name" = 'Оплата готівкою' THEN 'CASH'::"order_channel"
  WHEN "client_name" = 'Оплата на Кит' THEN 'KIT'::"order_channel"
  WHEN "client_name" = 'Оплата закордонного замовлення' THEN 'FOREIGN'::"order_channel"
  WHEN "client_name" = 'Чужий ФОП' THEN 'FOREIGN_FOP'::"order_channel"
  ELSE 'OUR_ACCOUNT'::"order_channel"
END
WHERE "order_type" IN ('REQUISITES', 'MINUS_CLOSING')
   OR "client_name" IN ('Оплата готівкою', 'Оплата на Кит', 'Оплата закордонного замовлення', 'Чужий ФОП');
