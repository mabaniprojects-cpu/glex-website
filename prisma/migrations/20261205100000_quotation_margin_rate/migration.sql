-- A profit margin on the pricing draft, and a snapshot of it on the offer.
--
-- The price the pricing desk types is what the goods cost us. The margin
-- turns it into what the client pays, applied per unit before each line is
-- multiplied out, so the printed line totals still add up to the printed
-- subtotal. Nothing about it is printed: see src/lib/quotation-pricing.ts.
--
-- Added with DEFAULT 0, then the default is raised to 5. The two steps are
-- the point. Postgres backfills existing rows with the default in force at
-- the moment the column is added, so adding it at 5 would have re-priced
-- every draft already on the system by five per cent without anyone touching
-- it. Existing drafts therefore keep the figures they were given, and only
-- drafts created from now on start at 5.
ALTER TABLE "RfqPricing" ADD COLUMN "marginRate" DECIMAL(5,2) NOT NULL DEFAULT 0;
ALTER TABLE "RfqPricing" ALTER COLUMN "marginRate" SET DEFAULT 5;

-- Nullable, and left null for every offer already issued: those were priced
-- before margin existed, and null says "nobody recorded one", which is not
-- the same claim as a margin of zero.
ALTER TABLE "Quotation" ADD COLUMN "marginRate" DECIMAL(5,2);
