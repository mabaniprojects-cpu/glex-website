-- Delivery-only quotations.
--
-- A client who already bought the goods and wants only the carriage gets a
-- forwarder's rate sheet: no item table, no goods subtotal, and the margin
-- folded into the service charges instead of into unit prices.
--
-- Every existing row is a full quotation, so RfqPricing.quotationScope takes
-- a NOT NULL default of FULL and nothing already drafted changes. The
-- snapshot on Quotation is nullable instead: an offer issued before today
-- was a full quotation, but it did not RECORD that it was, and a default
-- would invent history the document cannot vouch for.

-- CreateEnum
CREATE TYPE "QuotationScope" AS ENUM ('FULL', 'DELIVERY_ONLY');

-- CreateEnum
CREATE TYPE "ServiceGroup" AS ENUM ('ORIGIN', 'MAIN_TRANSPORT', 'EXTRAS');

-- AlterTable
ALTER TABLE "RfqPricing" ADD COLUMN     "quotationScope" "QuotationScope" NOT NULL DEFAULT 'FULL',
ADD COLUMN     "routeOrigin" TEXT,
ADD COLUMN     "routeScope" TEXT,
ADD COLUMN     "portOfLoading" TEXT,
ADD COLUMN     "equipment" TEXT;

-- AlterTable
ALTER TABLE "Quotation" ADD COLUMN     "quotationScope" "QuotationScope",
ADD COLUMN     "routeOrigin" TEXT,
ADD COLUMN     "routeScope" TEXT,
ADD COLUMN     "portOfLoading" TEXT,
ADD COLUMN     "equipment" TEXT,
ADD COLUMN     "servicesSubtotal" DECIMAL(14,2);

-- CreateTable
CREATE TABLE "RfqServiceLine" (
    "id" UUID NOT NULL,
    "pricingId" UUID NOT NULL,
    "group" "ServiceGroup" NOT NULL,
    "name" TEXT NOT NULL,
    "rateBasis" TEXT,
    "amount" DECIMAL(14,2) NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RfqServiceLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QuotationServiceLine" (
    "id" UUID NOT NULL,
    "quotationId" UUID NOT NULL,
    "group" "ServiceGroup" NOT NULL,
    "name" TEXT NOT NULL,
    "rateBasis" TEXT,
    "amount" DECIMAL(14,2) NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QuotationServiceLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RfqServiceLine_pricingId_idx" ON "RfqServiceLine"("pricingId");

-- CreateIndex
CREATE INDEX "QuotationServiceLine_quotationId_idx" ON "QuotationServiceLine"("quotationId");

-- AddForeignKey
ALTER TABLE "RfqServiceLine" ADD CONSTRAINT "RfqServiceLine_pricingId_fkey" FOREIGN KEY ("pricingId") REFERENCES "RfqPricing"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuotationServiceLine" ADD CONSTRAINT "QuotationServiceLine_quotationId_fkey" FOREIGN KEY ("quotationId") REFERENCES "Quotation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
