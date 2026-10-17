-- AlterTable
ALTER TABLE "ClientOrg" ADD COLUMN     "city" TEXT,
ADD COLUMN     "country" TEXT NOT NULL DEFAULT 'FR',
ADD COLUMN     "postalCode" TEXT,
ADD COLUMN     "street" TEXT;

-- AlterTable
ALTER TABLE "organization" ADD COLUMN     "legalCity" TEXT,
ADD COLUMN     "legalCountry" TEXT NOT NULL DEFAULT 'FR',
ADD COLUMN     "legalPostalCode" TEXT,
ADD COLUMN     "legalStreet" TEXT,
ADD COLUMN     "siren" TEXT;
