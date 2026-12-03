-- Multi-order rules (Dec 2026): the dispatchers' stop switch, the free-rider
-- radius and the same-customer window. Defaults keep multi-orders on.
ALTER TABLE "food_settings" ADD COLUMN IF NOT EXISTS "multiOrderEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "food_settings" ADD COLUMN IF NOT EXISTS "multiOrderVacantRadiusKm" DOUBLE PRECISION NOT NULL DEFAULT 4;
ALTER TABLE "food_settings" ADD COLUMN IF NOT EXISTS "multiOrderSameCustomerMinutes" INTEGER NOT NULL DEFAULT 15;
