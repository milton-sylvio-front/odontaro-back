ALTER TABLE "clinics" ADD COLUMN IF NOT EXISTS "tvToken" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "clinics_tv_token_key" ON "clinics" ("tvToken");
