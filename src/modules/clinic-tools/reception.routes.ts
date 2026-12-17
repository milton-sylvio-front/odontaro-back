import { randomBytes, randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { querySupabase } from "../../database/supabase";
import { AppError } from "../../shared/errors/app-error";
import { authorize } from "../../shared/middlewares/authorize";
import { emitClinicEvent } from "./events";
import { clinicId, readId, route, userId } from "./http";
import { generatePixPayload, sha256 } from "./pix";
import { ensureClinicTvLink } from "./tv";

const router = Router();
router.use(authorize("OWNER", "ADMIN", "RECEPTION"));

const paymentSchema = z.object({
  patientId: z.string().uuid(),
  appointmentId: z.string().uuid().nullable().optional(),
  amountCents: z.number().int().positive(),
  method: z.enum(["PIX", "CASH", "CARD"]),
  tenderedCents: z.number().int().positive().optional(),
  description: z.string().trim().min(1).max(200).default("Recebimento de consulta"),
});

async function incomeCategory(id: string): Promise<string> {
  const existing = await querySupabase<{ id: string }>(
    `SELECT "id" FROM "finance_categories"
     WHERE "clinicId" = $1 AND "name" = 'Recebimento' AND "type" = 'INCOME'`,
    [id],
  );
  if (existing[0]) return existing[0].id;
  const created = await querySupabase<{ id: string }>(
    `INSERT INTO "finance_categories" ("id", "clinicId", "name", "type")
     VALUES ($1, $2, 'Recebimento', 'INCOME')
     ON CONFLICT ("clinicId", "name", "type") DO UPDATE SET "name" = EXCLUDED."name"
     RETURNING "id"`,
    [randomUUID(), id],
  );
  return created[0].id;
}

router.get("/queue", route(async (req, res) => {
  const rows = await querySupabase(
    `SELECT t.*, p."name" AS "patientName"
     FROM "waiting_tickets" t
     JOIN "patients" p ON p."id" = t."patientId"
     WHERE t."clinicId" = $1 AND t."createdAt" >= CURRENT_DATE
     ORDER BY t."priority" DESC, t."createdAt"`,
    [clinicId(req)],
  );
  res.json({ data: rows });
}));

router.post("/queue", route(async (req, res) => {
  const input = z.object({
    patientId: z.string().uuid(),
    appointmentId: z.string().uuid().optional(),
    priority: z.number().int().min(0).max(10).default(0),
  }).parse(req.body);
  const id = clinicId(req);
  const rows = await querySupabase(
    `INSERT INTO "waiting_tickets" ("id", "clinicId", "patientId", "appointmentId", "priority")
     SELECT $1, $2, p."id", a."id", $5
     FROM "patients" p
     LEFT JOIN "appointments" a ON a."id" = $4 AND a."clinicId" = $2
     WHERE p."id" = $3 AND p."clinicId" = $2 AND p."deletedAt" IS NULL
     RETURNING *`,
    [randomUUID(), id, input.patientId, input.appointmentId ?? null, input.priority],
  );
  if (!rows[0]) throw new AppError("Paciente não encontrado nesta clínica.", 404);
  res.status(201).json({ data: rows[0] });
}));

router.post("/queue/:id/call", route(async (req, res) => {
  const room = z.object({ room: z.string().trim().min(1).max(80) }).parse(req.body).room;
  const rows = await querySupabase(
    `UPDATE "waiting_tickets"
     SET "status" = 'called', "calledRoom" = $3, "calledAt" = now()
     WHERE "id" = $1 AND "clinicId" = $2 AND "status" IN ('waiting', 'called')
     RETURNING *`,
    [readId(req.params.id), clinicId(req), room],
  );
  if (!rows[0]) throw new AppError("Senha não encontrada na fila.", 404);
  res.json({ data: rows[0] });
}));

router.post("/queue/:id/finish", route(async (req, res) => {
  const rows = await querySupabase(
    `UPDATE "waiting_tickets"
     SET "status" = 'done', "finishedAt" = now()
     WHERE "id" = $1 AND "clinicId" = $2 AND "status" <> 'done'
     RETURNING *`,
    [readId(req.params.id), clinicId(req)],
  );
  if (!rows[0]) throw new AppError("Senha não encontrada na fila.", 404);
  res.json({ data: rows[0] });
}));

router.get("/cash-today", route(async (req, res) => {
  const rows = await querySupabase<{ method: string | null; totalCents: string; count: string }>(
    `SELECT "method", COALESCE(SUM("amountCents"), 0) AS "totalCents", COUNT(*) AS count
     FROM "transactions"
     WHERE "clinicId" = $1 AND "type" = 'INCOME' AND "status" = 'PAID'
       AND "paidAt" >= CURRENT_DATE AND "paidAt" < CURRENT_DATE + INTERVAL '1 day'
     GROUP BY "method"`,
    [clinicId(req)],
  );
  const byMethod = Object.fromEntries(rows.map((row) => [row.method ?? "OTHER", Number(row.totalCents)]));
  res.json({
    data: {
      byMethod,
      totalCents: Object.values(byMethod).reduce((sum, value) => sum + value, 0),
    },
  });
}));

router.post("/payments", route(async (req, res) => {
  const input = paymentSchema.parse(req.body);
  const id = clinicId(req);
  if (input.method === "CASH") {
    if (input.tenderedCents === undefined || input.tenderedCents < input.amountCents) {
      throw new AppError("Informe o valor recebido em dinheiro, maior ou igual ao total.", 400);
    }
  }
  const categoryId = await incomeCategory(id);
  const paid = input.method !== "PIX";
  const transactionId = randomUUID();
  const rows = await querySupabase(
    `INSERT INTO "transactions"
      ("id", "clinicId", "type", "categoryId", "description", "amountCents", "dueDate",
       "paidAt", "status", "method", "patientId", "appointmentId", "tenderedCents",
       "changeCents", "createdById")
     SELECT $1, $2, 'INCOME', $3, $4, $5, CURRENT_DATE, $6, $7, $8::"PaymentMethod",
            p."id", a."id", $11, $12, $13
     FROM "patients" p
     LEFT JOIN "appointments" a ON a."id" = $10 AND a."clinicId" = $2
     WHERE p."id" = $9 AND p."clinicId" = $2 AND p."deletedAt" IS NULL
     RETURNING *`,
    [
      transactionId,
      id,
      categoryId,
      input.description,
      input.amountCents,
      paid ? new Date() : null,
      paid ? "PAID" : "PENDING",
      input.method,
      input.patientId,
      input.appointmentId ?? null,
      input.method === "CASH" ? input.tenderedCents : null,
      input.method === "CASH" ? (input.tenderedCents ?? 0) - input.amountCents : null,
      userId(req),
    ],
  );
  if (!rows[0]) throw new AppError("Paciente não encontrado nesta clínica.", 404);

  let pix: { payload: string; txid: string } | null = null;
  if (input.method === "PIX") {
    const clinics = await querySupabase<{
      name: string;
      pixKey: string | null;
      pixKeyType: string | null;
      pixMerchantName: string | null;
      pixMerchantCity: string | null;
    }>(
      `SELECT "name", "pixKey", "pixKeyType", "pixMerchantName", "pixMerchantCity"
       FROM "clinics" WHERE "id" = $1`,
      [id],
    );
    const clinic = clinics[0];
    if (!clinic?.pixKey) {
      throw new AppError("Cadastre a chave Pix da clínica no site antes de gerar a cobrança.", 400);
    }
    const charge = generatePixPayload({
      key: clinic.pixKey,
      keyType: clinic.pixKeyType ?? undefined,
      merchantName: clinic.pixMerchantName || clinic.name,
      merchantCity: clinic.pixMerchantCity || "SAO PAULO",
      amountCents: input.amountCents,
      description: input.description,
    });
    await querySupabase(
      `INSERT INTO "pix_charges"
        ("id", "clinicId", "patientId", "appointmentId", "transactionId", "txid", "amountCents", "payload")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        randomUUID(),
        id,
        input.patientId,
        input.appointmentId ?? null,
        transactionId,
        charge.txid,
        charge.amountCents,
        charge.payload,
      ],
    );
    pix = { payload: charge.payload, txid: charge.txid };
  }

  res.status(201).json({ data: { transaction: rows[0], pix } });
}));

router.post("/payments/:id/confirm", route(async (req, res) => {
  const id = clinicId(req);
  const transactionId = readId(req.params.id);
  const rows = await querySupabase(
    `UPDATE "transactions"
     SET "status" = 'PAID', "paidAt" = now()
     WHERE "id" = $1 AND "clinicId" = $2 AND "status" = 'PENDING'
     RETURNING *`,
    [transactionId, id],
  );
  if (!rows[0]) throw new AppError("Cobrança pendente não encontrada.", 404);
  await querySupabase(
    `UPDATE "pix_charges" SET "status" = 'paid', "paidAt" = now()
     WHERE "transactionId" = $1 AND "clinicId" = $2 AND "status" = 'pending'`,
    [transactionId, id],
  );
  void emitClinicEvent(id, "payment.confirmed", { transactionId });
  res.json({ data: rows[0] });
}));

router.get("/tv/chave", route(async (req, res) => {
  const slug = z.string().trim().max(80).optional().parse(
    typeof req.query.slug === "string" && req.query.slug ? req.query.slug : undefined,
  );
  res.json({ data: await ensureClinicTvLink(clinicId(req), slug) });
}));

router.post("/tv", route(async (req, res) => {
  const label = z.object({ label: z.string().trim().min(1).max(80).default("Recepção") }).parse(req.body ?? {}).label;
  const token = randomBytes(24).toString("hex");
  await querySupabase(
    `INSERT INTO "tv_displays" ("id", "clinicId", "label", "tokenHash") VALUES ($1, $2, $3, $4)`,
    [randomUUID(), clinicId(req), label, sha256(token)],
  );
  res.status(201).json({ data: { token, label } });
}));

router.get("/blocks", route(async (req, res) => {
  const rows = await querySupabase(
    `SELECT * FROM "schedule_blocks"
     WHERE "clinicId" = $1 AND "endAt" >= now()
     ORDER BY "startAt"`,
    [clinicId(req)],
  );
  res.json({ data: rows });
}));

router.post("/blocks", route(async (req, res) => {
  const input = z.object({
    professionalId: z.string().uuid(),
    startAt: z.string().datetime(),
    endAt: z.string().datetime(),
    reason: z.string().trim().min(1).max(200),
  }).parse(req.body);
  if (new Date(input.endAt) <= new Date(input.startAt)) {
    throw new AppError("O fim do bloqueio precisa ser depois do início.", 400);
  }
  const rows = await querySupabase(
    `INSERT INTO "schedule_blocks" ("id", "clinicId", "professionalId", "startAt", "endAt", "reason")
     SELECT $1, $2, u."id", $4, $5, $6
     FROM "users" u
     WHERE u."id" = $3 AND u."clinicId" = $2 AND u."deletedAt" IS NULL
     RETURNING *`,
    [randomUUID(), clinicId(req), input.professionalId, input.startAt, input.endAt, input.reason],
  );
  if (!rows[0]) throw new AppError("Profissional não encontrado nesta clínica.", 404);
  res.status(201).json({ data: rows[0] });
}));

export { router as receptionRoutes };
