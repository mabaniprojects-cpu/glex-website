-- The code printed in the quotation's ITEM CODE column.
--
-- Nullable with no default: a catalogue line resolves to Product.glexCode at
-- issue, so only a free-text line needs its own. Existing rows keep NULL and
-- continue to behave exactly as they did.
ALTER TABLE "RFQItem" ADD COLUMN "itemCode" TEXT;
