import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { querySupabase } from "../../database/supabase";
import { AppError } from "../../shared/errors/app-error";
import { clinicId, readId, route } from "./http";

const router = Router();

router.get("/", route(async (req, res) => {
  const rows = await querySupabase(
    `SELECT * FROM "conversations"
     WHERE "clinicId" = $1
     ORDER BY "lastMessageAt" DESC NULLS LAST, "createdAt" DESC`,
    [clinicId(req)],
  );
  res.json({ data: rows });
}));

router.post("/", route(async (req, res) => {
  const input = z.object({
    phone: z.string().trim().min(8).max(40),
    name: z.string().trim().max(160).default(""),
    patientId: z.string().uuid().optional(),
  }).parse(req.body);
  const rows = await querySupabase(
    `INSERT INTO "conversations" ("id", "clinicId", "patientId", "phone", "name")
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT ("clinicId", "phone")
     DO UPDATE SET "name" = EXCLUDED."name", "patientId" = COALESCE(EXCLUDED."patientId", "conversations"."patientId")
     RETURNING *`,
    [randomUUID(), clinicId(req), input.patientId ?? null, input.phone, input.name],
  );
  res.status(201).json({ data: rows[0] });
}));

router.get("/:id/messages", route(async (req, res) => {
  const rows = await querySupabase(
    `SELECT m.* FROM "conversation_messages" m
     JOIN "conversations" c ON c."id" = m."conversationId"
     WHERE m."conversationId" = $1 AND c."clinicId" = $2
     ORDER BY m."createdAt"`,
    [readId(req.params.id), clinicId(req)],
  );
  res.json({ data: rows });
}));

router.post("/:id/messages", route(async (req, res) => {
  const body = z.object({ body: z.string().trim().min(1).max(4000) }).parse(req.body).body;
  const id = clinicId(req);
  const conversationId = readId(req.params.id);
  const rows = await querySupabase(
    `WITH updated AS (
       UPDATE "conversations"
       SET "lastPreview" = left($3, 180), "lastMessageAt" = now(), "status" = 'open'
       WHERE "id" = $1 AND "clinicId" = $2
       RETURNING "id"
     )
     INSERT INTO "conversation_messages" ("id", "conversationId", "clinicId", "direction", "body")
     SELECT $4, updated."id", $2, 'out', $3 FROM updated
     RETURNING *`,
    [conversationId, id, body, randomUUID()],
  );
  if (!rows[0]) throw new AppError("Conversa não encontrada.", 404);
  res.status(201).json({ data: rows[0] });
}));

router.post("/:id/resolve", route(async (req, res) => {
  const rows = await querySupabase(
    `UPDATE "conversations" SET "status" = 'resolved'
     WHERE "id" = $1 AND "clinicId" = $2
     RETURNING *`,
    [readId(req.params.id), clinicId(req)],
  );
  if (!rows[0]) throw new AppError("Conversa não encontrada.", 404);
  res.json({ data: rows[0] });
}));

export { router as conversationsRoutes };
