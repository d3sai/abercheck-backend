-- CreateEnum
CREATE TYPE "payment_hold_reason" AS ENUM ('ORDER_CLOSED', 'DATE_IN_PURPOSE');

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "hold_reason" "payment_hold_reason";
