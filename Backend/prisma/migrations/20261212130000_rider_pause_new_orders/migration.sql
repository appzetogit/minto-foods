-- Rider can pause new order requests while finishing a trip (Dec 2026).
ALTER TABLE "food_delivery_partners" ADD COLUMN IF NOT EXISTS "newOrdersPausedAt" TIMESTAMP(3);
