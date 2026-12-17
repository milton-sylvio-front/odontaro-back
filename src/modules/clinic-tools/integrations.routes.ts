import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { querySupabase } from "../../database/supabase";
import { AppError } from "../../shared/errors/app-error";
import { authorize } from "../../shared/middlewares/authorize";
import { createApiKey, createSecret } from "./events";
import { assertPublicHttpsUrl, clinicId, readId, route } from "./http";
import { sha256 } from "./pix";
import { emitClinicEvent } from "./events";

const router = Router();
router.use(authorize("OWNER", "ADMIN"));

router.get("/api-keys", route(async (req, res) => {
  const rows = await querySupabase(
    `SELECT "id", "name", "keyPrefix", "scopes", "active", "lastUsedAt", "createdAt"
     FROM "api_keys" WHERE "clinicId" = $1 ORDER BY "createdAt" DESC`,
    [clinicId(req)],
  );
  res.json({ data: rows });
}));

router.post("/api-keys", route(async (req, res) => {
  const input = z.object({
    name: z.string().trim().min(1).max(80),
    scopes: z.array(z.enum(["read", "write"])).min(1).default(["read"]),
  }).parse(req.body);
  const key = createApiKey();
  const rows = await querySupabase(
    `INSERT INTO "api_keys" ("id", "clinicId", "name", "keyPrefix", "keyHash", "scopes")
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING "id", "name", "keyPrefix", "scopes", "createdAt"`,
    [randomUUID(), clinicId(req), input.name, key.prefix, key.hash, input.scopes],
  );
  res.status(201).json({ data: { ...rows[0], token: key.raw } });
}));

router.delete("/api-keys/:id", route(async (req, res) => {
  const rows = await querySupabase(
    `UPDATE "api_keys" SET "active" = false WHERE "id" = $1 AND "clinicId" = $2 RETURNING "id"`,
    [readId(req.params.id), clinicId(req)],
  );
  if (!rows[0]) throw new AppError("Chave não encontrada.", 404);
  res.status(204).end();
}));

router.get("/webhooks", route(async (req, res) => {
  const rows = await querySupabase(
    `SELECT "id", "name", "url", "events", "active", "createdAt"
     FROM "webhooks" WHERE "clinicId" = $1 ORDER BY "createdAt" DESC`,
    [clinicId(req)],
  );
  res.json({ data: rows });
}));

router.post("/webhooks", route(async (req, res) => {
  const input = z.object({
    name: z.string().trim().min(1).max(80),
    url: z.string().url(),
    events: z.array(z.string().min(1).max(80)).min(1).default(["*"]),
  }).parse(req.body);
  assertPublicHttpsUrl(input.url);
  const secret = createSecret();
  const rows = await querySupabase(
    `INSERT INTO "webhooks" ("id", "clinicId", "name", "url", "secretEnc", "events")
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING "id", "name", "url", "events", "active", "createdAt"`,
    [randomUUID(), clinicId(req), input.name, input.url, secret.encrypted, input.events],
  );
  res.status(201).json({ data: { ...rows[0], secret: secret.raw } });
}));

router.post("/webhooks/:id/test", route(async (req, res) => {
  const id = clinicId(req);
  const rows = await querySupabase<{ id: string }>(
    `SELECT "id" FROM "webhooks" WHERE "id" = $1 AND "clinicId" = $2 AND "active" = true`,
    [readId(req.params.id), id],
  );
  if (!rows[0]) throw new AppError("Webhook não encontrado.", 404);
  await emitClinicEvent(id, "webhook.test", { webhookId: rows[0].id }, rows[0].id);
  const deliveries = await querySupabase(
    `SELECT "ok", "statusCode", "errorMessage", "durationMs"
     FROM "webhook_deliveries"
     WHERE "webhookId" = $1
     ORDER BY "createdAt" DESC LIMIT 1`,
    [rows[0].id],
  );
  res.json({ data: deliveries[0] ?? null });
}));

router.delete("/webhooks/:id", route(async (req, res) => {
  const rows = await querySupabase(
    `DELETE FROM "webhooks" WHERE "id" = $1 AND "clinicId" = $2 RETURNING "id"`,
    [readId(req.params.id), clinicId(req)],
  );
  if (!rows[0]) throw new AppError("Webhook não encontrado.", 404);
  res.status(204).end();
}));

export { router as integrationsRoutes };

const v1 = Router();

v1.use((req, _res, next) => {
  const header = req.header("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
  if (!token.startsWith("ss_")) {
    next(new AppError("Chave de API inválida.", 401));
    return;
  }

  querySupabase<{ id: string; clinicId: string; scopes: string[] }>(
    `UPDATE "api_keys"
     SET "lastUsedAt" = now()
     WHERE "keyHash" = $1 AND "active" = true
     RETURNING "id", "clinicId", "scopes"`,
    [sha256(token)],
  )
    .then((rows) => {
      const key = rows[0];
      if (!key) {
        next(new AppError("Chave de API inválida.", 401));
        return;
      }
      if (req.method !== "GET" && !key.scopes.includes("write")) {
        next(new AppError("Esta chave não tem permissão de escrita.", 403));
        return;
      }
      req.auth = { userId: key.id, clinicId: key.clinicId, role: "ADMIN" };
      next();
    })
    .catch(next);
});

v1.get("/patients", route(async (req, res) => {
  const rows = await querySupabase(
    `SELECT "id", "name", "phone", "email", "status", "pipelineStage", "lastVisitAt"
     FROM "patients"
     WHERE "clinicId" = $1 AND "deletedAt" IS NULL
     ORDER BY "name" LIMIT 100`,
    [req.auth!.clinicId],
  );
  res.json({ data: rows });
}));

v1.get("/appointments", route(async (req, res) => {
  const rows = await querySupabase(
    `SELECT "id", "patientId", "professionalId", "startAt", "endAt", "status", "source"
     FROM "appointments"
     WHERE "clinicId" = $1 AND "startAt" >= CURRENT_DATE
     ORDER BY "startAt" LIMIT 100`,
    [req.auth!.clinicId],
  );
  res.json({ data: rows });
}));

export { v1 as apiV1Routes };
