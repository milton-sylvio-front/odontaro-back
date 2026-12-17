-- Ferramentas do Pulse que o Smile Sync ainda não tinha, em PostgreSQL.
ALTER TABLE "clinics"
  ADD COLUMN IF NOT EXISTS "slug" TEXT,
  ADD COLUMN IF NOT EXISTS "tagline" TEXT,
  ADD COLUMN IF NOT EXISTS "heroHeadline" TEXT,
  ADD COLUMN IF NOT EXISTS "pixKey" TEXT,
  ADD COLUMN IF NOT EXISTS "pixKeyType" TEXT DEFAULT 'aleatoria',
  ADD COLUMN IF NOT EXISTS "pixMerchantName" TEXT,
  ADD COLUMN IF NOT EXISTS "pixMerchantCity" TEXT,
  ADD COLUMN IF NOT EXISTS "depositPolicy" TEXT,
  ADD COLUMN IF NOT EXISTS "publicBookingEnabled" BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS "clinics_slug_key" ON "clinics" ("slug");

ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "commissionPercent" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "roomName" TEXT,
  ADD COLUMN IF NOT EXISTS "bio" TEXT;

ALTER TABLE "users"
  DROP CONSTRAINT IF EXISTS "users_commission_percent_range";
ALTER TABLE "users"
  ADD CONSTRAINT "users_commission_percent_range"
  CHECK ("commissionPercent" >= 0 AND "commissionPercent" <= 100);

ALTER TABLE "patients"
  ADD COLUMN IF NOT EXISTS "pipelineStage" TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS "leadSource" TEXT,
  ADD COLUMN IF NOT EXISTS "estimatedValueCents" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS "patients_clinic_pipeline_idx"
  ON "patients" ("clinicId", "pipelineStage");

ALTER TABLE "procedures"
  ADD COLUMN IF NOT EXISTS "description" TEXT,
  ADD COLUMN IF NOT EXISTS "depositCents" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "publicVisible" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "returnCycleDays" INTEGER NOT NULL DEFAULT 180,
  ADD COLUMN IF NOT EXISTS "sortOrder" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "appointments"
  ADD COLUMN IF NOT EXISTS "depositCents" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "depositStatus" TEXT NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS "depositPaidAt" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "confirmToken" TEXT,
  ADD COLUMN IF NOT EXISTS "checkedInAt" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "calledAt" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "calledRoom" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "appointments_confirmToken_key"
  ON "appointments" ("confirmToken");

ALTER TABLE "transactions"
  ADD COLUMN IF NOT EXISTS "tenderedCents" INTEGER,
  ADD COLUMN IF NOT EXISTS "changeCents" INTEGER;

CREATE TABLE IF NOT EXISTS "schedule_blocks" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinicId" UUID NOT NULL REFERENCES "clinics"("id") ON DELETE CASCADE,
  "professionalId" UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "startAt" TIMESTAMPTZ(6) NOT NULL,
  "endAt" TIMESTAMPTZ(6) NOT NULL,
  "reason" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "schedule_blocks_range" CHECK ("endAt" > "startAt")
);
CREATE INDEX IF NOT EXISTS "schedule_blocks_lookup_idx"
  ON "schedule_blocks" ("clinicId", "professionalId", "startAt");

CREATE TABLE IF NOT EXISTS "waiting_tickets" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinicId" UUID NOT NULL REFERENCES "clinics"("id") ON DELETE CASCADE,
  "patientId" UUID NOT NULL REFERENCES "patients"("id") ON DELETE CASCADE,
  "appointmentId" UUID REFERENCES "appointments"("id") ON DELETE SET NULL,
  "status" TEXT NOT NULL DEFAULT 'waiting',
  "priority" INTEGER NOT NULL DEFAULT 0,
  "calledRoom" TEXT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "calledAt" TIMESTAMPTZ(6),
  "finishedAt" TIMESTAMPTZ(6)
);
CREATE INDEX IF NOT EXISTS "waiting_tickets_queue_idx"
  ON "waiting_tickets" ("clinicId", "status", "createdAt");

CREATE TABLE IF NOT EXISTS "tv_displays" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinicId" UUID NOT NULL REFERENCES "clinics"("id") ON DELETE CASCADE,
  "label" TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL UNIQUE,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "tv_displays_clinic_idx" ON "tv_displays" ("clinicId");

CREATE TABLE IF NOT EXISTS "pix_charges" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinicId" UUID NOT NULL REFERENCES "clinics"("id") ON DELETE CASCADE,
  "patientId" UUID REFERENCES "patients"("id") ON DELETE SET NULL,
  "appointmentId" UUID REFERENCES "appointments"("id") ON DELETE SET NULL,
  "transactionId" UUID REFERENCES "transactions"("id") ON DELETE SET NULL,
  "txid" TEXT NOT NULL UNIQUE,
  "amountCents" INTEGER NOT NULL CHECK ("amountCents" > 0),
  "payload" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "paidAt" TIMESTAMPTZ(6)
);
CREATE INDEX IF NOT EXISTS "pix_charges_clinic_idx"
  ON "pix_charges" ("clinicId", "status", "createdAt");

CREATE TABLE IF NOT EXISTS "treatment_packages" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinicId" UUID NOT NULL REFERENCES "clinics"("id") ON DELETE CASCADE,
  "patientId" UUID NOT NULL REFERENCES "patients"("id") ON DELETE CASCADE,
  "name" TEXT NOT NULL,
  "sessionsTotal" INTEGER NOT NULL CHECK ("sessionsTotal" > 0),
  "sessionsUsed" INTEGER NOT NULL DEFAULT 0 CHECK ("sessionsUsed" >= 0),
  "priceCents" INTEGER NOT NULL CHECK ("priceCents" >= 0),
  "status" TEXT NOT NULL DEFAULT 'active',
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "treatment_packages_sessions" CHECK ("sessionsUsed" <= "sessionsTotal")
);
CREATE INDEX IF NOT EXISTS "treatment_packages_clinic_idx"
  ON "treatment_packages" ("clinicId", "status");

CREATE TABLE IF NOT EXISTS "api_keys" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinicId" UUID NOT NULL REFERENCES "clinics"("id") ON DELETE CASCADE,
  "name" TEXT NOT NULL,
  "keyPrefix" TEXT NOT NULL,
  "keyHash" TEXT NOT NULL UNIQUE,
  "scopes" TEXT[] NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "lastUsedAt" TIMESTAMPTZ(6),
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "api_keys_clinic_idx" ON "api_keys" ("clinicId", "active");

CREATE TABLE IF NOT EXISTS "webhooks" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinicId" UUID NOT NULL REFERENCES "clinics"("id") ON DELETE CASCADE,
  "name" TEXT NOT NULL,
  "url" TEXT NOT NULL,
  "secretEnc" TEXT NOT NULL,
  "events" TEXT[] NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "webhooks_clinic_idx" ON "webhooks" ("clinicId", "active");

CREATE TABLE IF NOT EXISTS "webhook_deliveries" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "webhookId" UUID NOT NULL REFERENCES "webhooks"("id") ON DELETE CASCADE,
  "clinicId" UUID NOT NULL REFERENCES "clinics"("id") ON DELETE CASCADE,
  "event" TEXT NOT NULL,
  "statusCode" INTEGER,
  "ok" BOOLEAN NOT NULL DEFAULT false,
  "durationMs" INTEGER NOT NULL DEFAULT 0,
  "errorMessage" TEXT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "webhook_deliveries_clinic_idx"
  ON "webhook_deliveries" ("clinicId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "webhook_deliveries_hook_idx"
  ON "webhook_deliveries" ("webhookId", "createdAt" DESC);

CREATE TABLE IF NOT EXISTS "conversations" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinicId" UUID NOT NULL REFERENCES "clinics"("id") ON DELETE CASCADE,
  "patientId" UUID REFERENCES "patients"("id") ON DELETE SET NULL,
  "phone" TEXT NOT NULL,
  "name" TEXT NOT NULL DEFAULT '',
  "status" TEXT NOT NULL DEFAULT 'open',
  "assignedUserId" UUID REFERENCES "users"("id") ON DELETE SET NULL,
  "lastPreview" TEXT NOT NULL DEFAULT '',
  "lastMessageAt" TIMESTAMPTZ(6),
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  UNIQUE ("clinicId", "phone")
);
CREATE INDEX IF NOT EXISTS "conversations_inbox_idx"
  ON "conversations" ("clinicId", "status", "lastMessageAt");

CREATE TABLE IF NOT EXISTS "conversation_messages" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "conversationId" UUID NOT NULL REFERENCES "conversations"("id") ON DELETE CASCADE,
  "clinicId" UUID NOT NULL REFERENCES "clinics"("id") ON DELETE CASCADE,
  "direction" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "conversation_messages_thread_idx"
  ON "conversation_messages" ("conversationId", "createdAt");

CREATE TABLE IF NOT EXISTS "patient_problems" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinicId" UUID NOT NULL REFERENCES "clinics"("id") ON DELETE CASCADE,
  "patientId" UUID NOT NULL REFERENCES "patients"("id") ON DELETE CASCADE,
  "title" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'open',
  "notes" TEXT NOT NULL DEFAULT '',
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "patient_problems_lookup_idx"
  ON "patient_problems" ("clinicId", "patientId", "status");

CREATE TABLE IF NOT EXISTS "clinic_tasks" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "clinicId" UUID NOT NULL REFERENCES "clinics"("id") ON DELETE CASCADE,
  "patientId" UUID REFERENCES "patients"("id") ON DELETE SET NULL,
  "title" TEXT NOT NULL,
  "dueAt" TIMESTAMPTZ(6),
  "doneAt" TIMESTAMPTZ(6),
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "clinic_tasks_open_idx"
  ON "clinic_tasks" ("clinicId", "doneAt", "dueAt");
