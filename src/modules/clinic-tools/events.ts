import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { querySupabase } from "../../database/supabase";
import { decryptSensitiveText, encryptSensitiveText } from "../../shared/utils/crypto";
import { sha256 } from "./pix";

interface WebhookRow {
  id: string;
  url: string;
  secretEnc: string;
  events: string[];
}

export async function emitClinicEvent(
  clinicId: string,
  event: string,
  payload: Record<string, unknown>,
  onlyWebhookId?: string,
): Promise<void> {
  const hooks = await querySupabase<WebhookRow>(
    `SELECT "id", "url", "secretEnc", "events"
     FROM "webhooks"
     WHERE "clinicId" = $1 AND "active" = true
       AND ($2::uuid IS NULL OR "id" = $2::uuid)`,
    [clinicId, onlyWebhookId ?? null],
  );

  await Promise.all(
    hooks
      .filter((hook) => hook.events.includes("*") || hook.events.includes(event))
      .map((hook) => deliverWebhook(hook, clinicId, event, payload)),
  );
}

async function deliverWebhook(
  hook: WebhookRow,
  clinicId: string,
  event: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const body = JSON.stringify({ event, data: payload });
  const started = Date.now();
  let statusCode: number | null = null;
  let ok = false;
  let errorMessage: string | null = null;

  try {
    const secret = decryptSensitiveText(hook.secretEnc);
    const signature = createHmac("sha256", secret).update(body).digest("hex");
    const response = await fetch(hook.url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
      headers: {
        "content-type": "application/json",
        "x-smile-event": event,
        "x-smile-signature": signature,
      },
      body,
    });
    statusCode = response.status;
    ok = response.ok;
    if (!response.ok) errorMessage = `HTTP ${response.status}`;
  } catch (error) {
    errorMessage = error instanceof Error ? error.message : "Falha ao entregar o webhook.";
  }

  await querySupabase(
    `INSERT INTO "webhook_deliveries"
      ("id", "webhookId", "clinicId", "event", "statusCode", "ok", "durationMs", "errorMessage")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      randomUUID(),
      hook.id,
      clinicId,
      event,
      statusCode,
      ok,
      Date.now() - started,
      errorMessage,
    ],
  );
}

export function createSecret(): { raw: string; encrypted: string } {
  const raw = randomBytes(24).toString("hex");
  return { raw, encrypted: encryptSensitiveText(raw) };
}

export function createApiKey(): { raw: string; prefix: string; hash: string } {
  const raw = `ss_${randomBytes(24).toString("hex")}`;
  return { raw, prefix: raw.slice(0, 10), hash: sha256(raw) };
}
