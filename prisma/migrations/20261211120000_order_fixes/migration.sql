-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "problem_message_id" INTEGER;

-- CreateTable
CREATE TABLE "order_fixes" (
    "id" SERIAL NOT NULL,
    "order_id" INTEGER NOT NULL,
    "codes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "changes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "by_name" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_fixes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "order_fixes_order_id_created_at_idx" ON "order_fixes"("order_id", "created_at");

-- AddForeignKey
ALTER TABLE "order_fixes" ADD CONSTRAINT "order_fixes_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

