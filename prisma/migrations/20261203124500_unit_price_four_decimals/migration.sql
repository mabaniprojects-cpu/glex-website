-- Widen the three per-unit prices from Decimal(14,2) to Decimal(16,4).
--
-- Cable, wire and additives are priced per metre or per kilo to four decimal
-- places. Held at two, a price of 23.9449 was stored as 23.94, so a 2,000 m
-- line came out SAR 9.80 under, compounding line by line until the
-- offer disagreed with the mill's own figure.
--
-- Purely widening: the scale goes from 2 to 4 and the precision from 14 to 16,
-- so the integer part keeps all twelve of its digits. Every existing value is
-- representable in the new type and no row can overflow or be truncated --
-- 23.94 becomes 23.9400, which is the same number.
--
-- Only the per-unit prices move. Line totals, subtotals, freight, insurance,
-- VAT and the grand total stay at Decimal(14,2), because two decimals is what
-- the client is actually invoiced and pays.
ALTER TABLE "ProductPrice"  ALTER COLUMN "amount"    TYPE DECIMAL(16,4);
ALTER TABLE "RFQItem"       ALTER COLUMN "unitPrice" TYPE DECIMAL(16,4);
ALTER TABLE "QuotationLine" ALTER COLUMN "unitPrice" TYPE DECIMAL(16,4);
