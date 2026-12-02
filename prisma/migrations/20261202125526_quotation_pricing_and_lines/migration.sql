-- AlterTable
ALTER TABLE "Quotation" ADD COLUMN     "freightAmount" DECIMAL(14,2),
ADD COLUMN     "goodsSubtotal" DECIMAL(14,2),
ADD COLUMN     "incoterm" "Incoterm",
ADD COLUMN     "incotermPlace" TEXT,
ADD COLUMN     "insuranceAmount" DECIMAL(14,2),
ADD COLUMN     "leadTimeDays" INTEGER,
ADD COLUMN     "otherCharges" DECIMAL(14,2),
ADD COLUMN     "otherChargesLabel" TEXT,
ADD COLUMN     "paymentTerms" TEXT,
ADD COLUMN     "totalAmount" DECIMAL(14,2),
ADD COLUMN     "vatAmount" DECIMAL(14,2),
ADD COLUMN     "vatRate" DECIMAL(5,2);

-- AlterTable
ALTER TABLE "RFQItem" ADD COLUMN     "unitPrice" DECIMAL(14,2);

-- CreateTable
CREATE TABLE "QuotationLine" (
    "id" UUID NOT NULL,
    "quotationId" UUID NOT NULL,
    "rfqItemId" UUID,
    "description" TEXT NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "unit" "UnitOfMeasure" NOT NULL,
    "unitPrice" DECIMAL(14,2) NOT NULL,
    "lineTotal" DECIMAL(14,2) NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QuotationLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RfqPricing" (
    "id" UUID NOT NULL,
    "rfqId" UUID NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "freightAmount" DECIMAL(14,2),
    "insuranceAmount" DECIMAL(14,2),
    "otherCharges" DECIMAL(14,2),
    "otherChargesLabel" TEXT,
    "vatRate" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "incoterm" "Incoterm",
    "incotermPlace" TEXT,
    "paymentTerms" TEXT,
    "leadTimeDays" INTEGER,
    "updatedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RfqPricing_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "QuotationLine_quotationId_idx" ON "QuotationLine"("quotationId");

-- CreateIndex
CREATE INDEX "QuotationLine_rfqItemId_idx" ON "QuotationLine"("rfqItemId");

-- CreateIndex
CREATE UNIQUE INDEX "RfqPricing_rfqId_key" ON "RfqPricing"("rfqId");

-- CreateIndex
CREATE INDEX "RfqPricing_updatedById_idx" ON "RfqPricing"("updatedById");

-- AddForeignKey
ALTER TABLE "QuotationLine" ADD CONSTRAINT "QuotationLine_quotationId_fkey" FOREIGN KEY ("quotationId") REFERENCES "Quotation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuotationLine" ADD CONSTRAINT "QuotationLine_rfqItemId_fkey" FOREIGN KEY ("rfqItemId") REFERENCES "RFQItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RfqPricing" ADD CONSTRAINT "RfqPricing_rfqId_fkey" FOREIGN KEY ("rfqId") REFERENCES "RFQ"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RfqPricing" ADD CONSTRAINT "RfqPricing_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
