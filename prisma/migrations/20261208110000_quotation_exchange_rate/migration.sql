-- An offer is quoted in one currency, and its costs rarely all arrive in it.
-- Materials come from a Saudi supplier in riyals; the freight that moves them
-- is quoted in dollars. Until now a charge in another currency was refused,
-- because RfqServiceLine.amount carries no currency of its own and inherits
-- the offer's: USD 25,025 written into a SAR offer would have become
-- SAR 25,025, a quarter of what it cost.
--
-- The rate is typed by the desk rather than fetched. GLEX does not convert at
-- the mid-market rate; it converts at whatever its bank gives it.
--
-- Both columns are nullable and default to nothing, so every draft that
-- already exists is unchanged and behaves exactly as it did.
ALTER TABLE "RfqPricing" ADD COLUMN "exchangeRateFrom" TEXT;
ALTER TABLE "RfqPricing" ADD COLUMN "exchangeRate" DECIMAL(12,6);
