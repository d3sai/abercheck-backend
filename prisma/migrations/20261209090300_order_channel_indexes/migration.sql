-- CreateIndex
CREATE INDEX "orders_channel_created_at_idx" ON "orders"("channel", "created_at");

-- CreateIndex
CREATE INDEX "orders_channel_status_paid_at_idx" ON "orders"("channel", "status", "paid_at");
