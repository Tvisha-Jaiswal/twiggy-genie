-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "checkout_id" TEXT;

-- CreateIndex
CREATE INDEX "Order_user_id_checkout_id_idx" ON "Order"("user_id", "checkout_id");
