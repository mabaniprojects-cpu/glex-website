-- AlterTable
ALTER TABLE "Quotation" ADD COLUMN     "documentLanguage" TEXT;

-- AlterTable
ALTER TABLE "RfqPricing" ADD COLUMN     "documentLanguage" TEXT NOT NULL DEFAULT 'en';
