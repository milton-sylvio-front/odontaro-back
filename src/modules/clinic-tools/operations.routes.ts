import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { querySupabase } from "../../database/supabase";
import { AppError } from "../../shared/errors/app-error";
import { clinicId, readId, route } from "./http";

export const pipelineStages = ["lead", "evaluation", "active", "loyal", "inactive"] as const;

const crmRouter = Router();

crmRouter.get("/board", route(async (req, res) => {
  const rows = await querySupabase(
    `SELECT "id", "name", "phone", "pipelineStage", "leadSource", "estimatedValueCents", "lastVisitAt"
     FROM "patients"
     WHERE "clinicId" = $1 AND "deletedAt" IS NULL
     ORDER BY "name"`,
    [clinicId(req)],
  );
  res.json({ data: rows });
}));

crmRouter.patch("/patients/:id/stage", route(async (req, res) => {
  const stage = z.object({ pipelineStage: z.enum(pipelineStages) }).parse(req.body).pipelineStage;
  const rows = await querySupabase(
    `UPDATE "patients" SET "pipelineStage" = $3
     WHERE "id" = $1 AND "clinicId" = $2 AND "deletedAt" IS NULL
     RETURNING "id", "name", "pipelineStage"`,
    [readId(req.params.id), clinicId(req), stage],
  );
  if (!rows[0]) throw new AppError("Paciente não encontrado.", 404);
  res.json({ data: rows[0] });
}));

const reportsRouter = Router();

reportsRouter.get("/month", route(async (req, res) => {
  const id = clinicId(req);
  const from = z.string().datetime().optional().parse(req.query.from) ?? null;
  const to = z.string().datetime().optional().parse(req.query.to) ?? null;
  const [appointments, finance, professionals] = await Promise.all([
    querySupabase(
      `SELECT
         COUNT(*) AS total,
         COUNT(*) FILTER (WHERE "status" = 'COMPLETED') AS completed,
         COUNT(*) FILTER (WHERE "status" = 'NO_SHOW') AS "noShow",
         COUNT(*) FILTER (WHERE "status" = 'CANCELLED') AS cancelled
       FROM "appointments"
       WHERE "clinicId" = $1
         AND "startAt" >= COALESCE($2::timestamptz, date_trunc('month', now()))
         AND "startAt" < COALESCE($3::timestamptz, date_trunc('month', now()) + INTERVAL '1 month')`,
      [id, from, to],
    ),
    querySupabase(
      `SELECT
         COALESCE(SUM("amountCents") FILTER (WHERE "type" = 'INCOME' AND "status" = 'PAID'), 0) AS income,
         COALESCE(SUM("amountCents") FILTER (WHERE "type" = 'EXPENSE' AND "status" = 'PAID'), 0) AS expense
       FROM "transactions"
       WHERE "clinicId" = $1
         AND "paidAt" >= COALESCE($2::timestamptz, date_trunc('month', now()))
         AND "paidAt" < COALESCE($3::timestamptz, date_trunc('month', now()) + INTERVAL '1 month')`,
      [id, from, to],
    ),
    querySupabase(
      `SELECT u."id", u."name", u."commissionPercent",
              COALESCE(SUM(t."amountCents"), 0) AS "receivedCents"
       FROM "users" u
       LEFT JOIN "appointments" a ON a."professionalId" = u."id"
       LEFT JOIN "transactions" t ON t."appointmentId" = a."id" AND t."status" = 'PAID' AND t."type" = 'INCOME'
         AND t."paidAt" >= COALESCE($2::timestamptz, date_trunc('month', now()))
         AND t."paidAt" < COALESCE($3::timestamptz, date_trunc('month', now()) + INTERVAL '1 month')
       WHERE u."clinicId" = $1 AND u."deletedAt" IS NULL
       GROUP BY u."id"
       ORDER BY u."name"`,
      [id, from, to],
    ),
  ]);
  const income = Number(finance[0]?.income ?? 0);
  const expense = Number(finance[0]?.expense ?? 0);
  res.json({
    data: {
      appointments: appointments[0],
      finance: { incomeCents: income, expenseCents: expense, balanceCents: income - expense },
      commissions: professionals.map((row) => {
        const received = Number(row.receivedCents);
        const percent = Number(row.commissionPercent);
        return {
          id: row.id,
          name: row.name,
          commissionPercent: percent,
          receivedCents: received,
          payoutCents: Math.round((received * percent) / 100),
        };
      }),
    },
  });
}));

const packagesRouter = Router();

packagesRouter.get("/", route(async (req, res) => {
  const rows = await querySupabase(
    `SELECT pk.*, p."name" AS "patientName"
     FROM "treatment_packages" pk
     JOIN "patients" p ON p."id" = pk."patientId"
     WHERE pk."clinicId" = $1
     ORDER BY pk."createdAt" DESC`,
    [clinicId(req)],
  );
  res.json({ data: rows });
}));

packagesRouter.post("/", route(async (req, res) => {
  const input = z.object({
    patientId: z.string().uuid(),
    name: z.string().trim().min(1).max(160),
    sessionsTotal: z.number().int().positive().max(200),
    priceCents: z.number().int().min(0),
  }).parse(req.body);
  const rows = await querySupabase(
    `INSERT INTO "treatment_packages"
      ("id", "clinicId", "patientId", "name", "sessionsTotal", "priceCents")
     SELECT $1, $2, p."id", $4, $5, $6
     FROM "patients" p
     WHERE p."id" = $3 AND p."clinicId" = $2 AND p."deletedAt" IS NULL
     RETURNING *`,
    [randomUUID(), clinicId(req), input.patientId, input.name, input.sessionsTotal, input.priceCents],
  );
  if (!rows[0]) throw new AppError("Paciente não encontrado.", 404);
  res.status(201).json({ data: rows[0] });
}));

packagesRouter.post("/:id/consume", route(async (req, res) => {
  const rows = await querySupabase(
    `UPDATE "treatment_packages"
     SET "sessionsUsed" = "sessionsUsed" + 1,
         "status" = CASE WHEN "sessionsUsed" + 1 >= "sessionsTotal" THEN 'completed' ELSE "status" END
     WHERE "id" = $1 AND "clinicId" = $2 AND "status" = 'active' AND "sessionsUsed" < "sessionsTotal"
     RETURNING *`,
    [readId(req.params.id), clinicId(req)],
  );
  if (!rows[0]) throw new AppError("Pacote ativo não encontrado.", 404);
  res.json({ data: rows[0] });
}));

const tasksRouter = Router();

tasksRouter.get("/", route(async (req, res) => {
  const rows = await querySupabase(
    `SELECT * FROM "clinic_tasks"
     WHERE "clinicId" = $1 AND "doneAt" IS NULL
     ORDER BY "dueAt" NULLS LAST, "createdAt"`,
    [clinicId(req)],
  );
  res.json({ data: rows });
}));

tasksRouter.post("/", route(async (req, res) => {
  const input = z.object({
    title: z.string().trim().min(1).max(200),
    patientId: z.string().uuid().optional(),
    dueAt: z.string().datetime().optional(),
  }).parse(req.body);
  const rows = await querySupabase(
    `INSERT INTO "clinic_tasks" ("id", "clinicId", "patientId", "title", "dueAt")
     SELECT $1, $2, p."id", $4, $5
     FROM (SELECT $2::uuid AS "clinicId") clinic
     LEFT JOIN "patients" p ON p."id" = $3 AND p."clinicId" = $2 AND p."deletedAt" IS NULL
     WHERE $3::uuid IS NULL OR p."id" IS NOT NULL
     RETURNING *`,
    [randomUUID(), clinicId(req), input.patientId ?? null, input.title, input.dueAt ?? null],
  );
  if (!rows[0]) throw new AppError("Paciente não encontrado nesta clínica.", 404);
  res.status(201).json({ data: rows[0] });
}));

tasksRouter.post("/:id/done", route(async (req, res) => {
  const rows = await querySupabase(
    `UPDATE "clinic_tasks" SET "doneAt" = now()
     WHERE "id" = $1 AND "clinicId" = $2 AND "doneAt" IS NULL
     RETURNING *`,
    [readId(req.params.id), clinicId(req)],
  );
  if (!rows[0]) throw new AppError("Tarefa não encontrada.", 404);
  res.json({ data: rows[0] });
}));

const patientExtrasRouter = Router();

patientExtrasRouter.get("/:id/export", route(async (req, res) => {
  const id = clinicId(req);
  const patientId = readId(req.params.id);
  const [patients, appointments, transactions, problems, packages] = await Promise.all([
    querySupabase(
      `SELECT "id", "name", "birthDate", "sex", "phone", "whatsapp", "email", "address",
              "status", "pipelineStage", "leadSource", "tags", "createdAt"
       FROM "patients"
       WHERE "id" = $1 AND "clinicId" = $2 AND "deletedAt" IS NULL`,
      [patientId, id],
    ),
    querySupabase(
      `SELECT "id", "startAt", "endAt", "status", "notes", "source"
       FROM "appointments" WHERE "patientId" = $1 AND "clinicId" = $2 ORDER BY "startAt"`,
      [patientId, id],
    ),
    querySupabase(
      `SELECT "id", "type", "description", "amountCents", "status", "method", "dueDate", "paidAt"
       FROM "transactions" WHERE "patientId" = $1 AND "clinicId" = $2 ORDER BY "dueDate"`,
      [patientId, id],
    ),
    querySupabase(
      `SELECT "id", "title", "status", "notes", "createdAt"
       FROM "patient_problems" WHERE "patientId" = $1 AND "clinicId" = $2`,
      [patientId, id],
    ),
    querySupabase(
      `SELECT "id", "name", "sessionsTotal", "sessionsUsed", "priceCents", "status"
       FROM "treatment_packages" WHERE "patientId" = $1 AND "clinicId" = $2`,
      [patientId, id],
    ),
  ]);
  if (!patients[0]) throw new AppError("Paciente não encontrado.", 404);
  res.json({
    data: {
      exportedAt: new Date().toISOString(),
      patient: patients[0],
      appointments,
      transactions,
      problems,
      packages,
    },
  });
}));

patientExtrasRouter.get("/:id/problems", route(async (req, res) => {
  const rows = await querySupabase(
    `SELECT * FROM "patient_problems"
     WHERE "patientId" = $1 AND "clinicId" = $2
     ORDER BY "createdAt" DESC`,
    [readId(req.params.id), clinicId(req)],
  );
  res.json({ data: rows });
}));

patientExtrasRouter.post("/:id/problems", route(async (req, res) => {
  const input = z.object({
    title: z.string().trim().min(1).max(160),
    notes: z.string().max(2000).optional(),
  }).parse(req.body);
  const rows = await querySupabase(
    `INSERT INTO "patient_problems" ("id", "clinicId", "patientId", "title", "notes")
     SELECT $1, $2, p."id", $4, $5
     FROM "patients" p
     WHERE p."id" = $3 AND p."clinicId" = $2 AND p."deletedAt" IS NULL
     RETURNING *`,
    [randomUUID(), clinicId(req), readId(req.params.id), input.title, input.notes ?? ""],
  );
  if (!rows[0]) throw new AppError("Paciente não encontrado.", 404);
  res.status(201).json({ data: rows[0] });
}));

export { crmRouter, reportsRouter, packagesRouter, tasksRouter, patientExtrasRouter };
