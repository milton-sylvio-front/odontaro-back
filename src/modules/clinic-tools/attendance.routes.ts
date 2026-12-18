import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { querySupabase } from "../../database/supabase";
import { AppError } from "../../shared/errors/app-error";
import type { UserRole } from "../auth/auth.model";
import { authorize } from "../../shared/middlewares/authorize";
import { isLive, presentationStatus, sortBoard } from "./attendance";
import { clinicId, normalizeName, readId, route, userId } from "./http";

const router = Router();
router.use(authorize("OWNER", "ADMIN", "RECEPTION", "DENTIST"));

const DESK = new Set<UserRole>(["OWNER", "ADMIN", "RECEPTION"]);
const CLINICAL = new Set<UserRole>(["OWNER", "ADMIN", "DENTIST"]);

function roleOf(req: Parameters<typeof clinicId>[0]): UserRole {
  const role = req.auth?.role;
  if (!role) throw new AppError("Autenticação necessária.", 401);
  return role;
}

function requireDesk(req: Parameters<typeof clinicId>[0]) {
  if (!DESK.has(roleOf(req))) throw new AppError("Só a recepção ou a gestão faz isso.", 403);
}

function requireClinical(req: Parameters<typeof clinicId>[0]) {
  if (!CLINICAL.has(roleOf(req))) throw new AppError("Só o consultório ou a gestão faz isso.", 403);
}

interface AppointmentRow {
  id: string;
  status: string;
  startAt: Date;
  checkedInAt: Date | null;
  calledAt: Date | null;
  calledRoom: string | null;
  createdAt: Date;
  patientId: string;
  patientName: string;
  professionalId: string;
  professionalName: string;
  roomName: string | null;
  service: string;
  priceCents: number;
  paidCents: number;
}

interface TicketRow {
  id: string;
  appointmentId: string | null;
  status: string;
  calledRoom: string | null;
  calledAt: Date | null;
  createdAt: Date;
}

function iso(value: Date | null): string | null {
  return value ? new Date(value).toISOString() : null;
}

function hour(value: Date): string {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

async function loadTickets(id: string): Promise<TicketRow[]> {
  return querySupabase<TicketRow>(
    `SELECT "id", "appointmentId", "status", "calledRoom", "calledAt", "createdAt"
     FROM "waiting_tickets"
     WHERE "clinicId" = $1
       AND ("createdAt" AT TIME ZONE 'America/Sao_Paulo')::date = (now() AT TIME ZONE 'America/Sao_Paulo')::date`,
    [id],
  );
}

async function ensureTicket(clinic: string, appointmentId: string, patientId: string): Promise<string> {
  const open = await querySupabase<{ id: string }>(
    `SELECT "id" FROM "waiting_tickets"
     WHERE "clinicId" = $1 AND "appointmentId" = $2 AND "status" IN ('waiting', 'called', 'in_service')
     ORDER BY "createdAt" DESC LIMIT 1`,
    [clinic, appointmentId],
  );
  if (open[0]) return open[0].id;
  const created = await querySupabase<{ id: string }>(
    `INSERT INTO "waiting_tickets" ("id", "clinicId", "patientId", "appointmentId")
     VALUES ($1, $2, $3, $4) RETURNING "id"`,
    [randomUUID(), clinic, patientId, appointmentId],
  );
  return created[0].id;
}

router.get("/day", route(async (req, res) => {
  const id = clinicId(req);
  const mine = req.query.mine === "1";
  const [appointments, tickets, tasks] = await Promise.all([
    querySupabase<AppointmentRow>(
      `SELECT a."id", a."status"::text AS status, a."startAt", a."checkedInAt", a."calledAt", a."calledRoom", a."createdAt",
              p."id" AS "patientId", p."name" AS "patientName",
              u."id" AS "professionalId", u."name" AS "professionalName", u."roomName",
              COALESCE(proc."name", NULLIF(a."notes", ''), 'Consulta') AS service,
              COALESCE(proc."priceCents", 0) AS "priceCents",
              COALESCE(pay."paidCents", 0) AS "paidCents"
       FROM "appointments" a
       JOIN "patients" p ON p."id" = a."patientId"
       JOIN "users" u ON u."id" = a."professionalId"
       LEFT JOIN LATERAL (
         SELECT pr."name", ap."priceCents"
         FROM "appointment_procedures" ap
         JOIN "procedures" pr ON pr."id" = ap."procedureId"
         WHERE ap."appointmentId" = a."id"
         ORDER BY pr."name"
         LIMIT 1
       ) proc ON true
       LEFT JOIN LATERAL (
         SELECT SUM("amountCents")::int AS "paidCents"
         FROM "transactions"
         WHERE "appointmentId" = a."id" AND "type" = 'INCOME' AND "status" = 'PAID'
       ) pay ON true
       WHERE a."clinicId" = $1
         AND a."status" <> 'CANCELLED'
         AND (a."startAt" AT TIME ZONE 'America/Sao_Paulo')::date = (now() AT TIME ZONE 'America/Sao_Paulo')::date
       ORDER BY a."startAt"`,
      [id],
    ),
    loadTickets(id),
    querySupabase<{
      id: string;
      title: string;
      dueAt: Date | null;
      doneAt: Date | null;
      patientId: string | null;
      patientName: string | null;
    }>(
      `SELECT t."id", t."title", t."dueAt", t."doneAt", t."patientId", p."name" AS "patientName"
       FROM "clinic_tasks" t
       LEFT JOIN "patients" p ON p."id" = t."patientId"
       WHERE t."clinicId" = $1
         AND (t."doneAt" IS NULL OR (t."doneAt" AT TIME ZONE 'America/Sao_Paulo')::date = (now() AT TIME ZONE 'America/Sao_Paulo')::date)
       ORDER BY t."doneAt" NULLS FIRST, t."dueAt" NULLS LAST`,
      [id],
    ),
  ]);

  const ticketByAppointment = new Map<string, TicketRow>();
  for (const ticket of tickets) {
    if (ticket.appointmentId) ticketByAppointment.set(ticket.appointmentId, ticket);
  }

  const items = sortBoard(
    appointments
      .filter((row) => !mine || row.professionalId === userId(req))
      .map((row) => {
        const ticket = ticketByAppointment.get(row.id) ?? null;
        const status = presentationStatus(row.status, ticket?.status ?? null);
        const arrivedAt = iso(row.checkedInAt) || (ticket ? iso(ticket.createdAt) : null);
        const walkIn = row.checkedInAt
          ? Math.abs(new Date(row.startAt).getTime() - new Date(row.checkedInAt).getTime()) < 3 * 60_000
            && Math.abs(new Date(row.createdAt).getTime() - new Date(row.checkedInAt).getTime()) < 3 * 60_000
          : false;
        return {
          id: row.id,
          ticketId: ticket?.id ?? null,
          status,
          live: isLive(status),
          time: hour(row.startAt),
          startsAt: new Date(row.startAt).toISOString(),
          arrivedAt,
          calledAt: iso(ticket?.calledAt || row.calledAt),
          calledRoom: ticket?.calledRoom || row.calledRoom,
          walkIn,
          patient: { id: row.patientId, name: row.patientName },
          professional: { id: row.professionalId, name: row.professionalName, roomName: row.roomName },
          service: row.service,
          priceCents: Number(row.priceCents) || 0,
          paidCents: Number(row.paidCents) || 0,
        };
      }),
  );

  let cash: { totalCents: number; byMethod: Record<string, number>; items: Array<Record<string, unknown>> } | null = null;
  if (DESK.has(roleOf(req))) {
    const rows = await querySupabase<{
      id: string;
      amountCents: number;
      method: string | null;
      paidAt: Date;
      description: string;
      patientName: string | null;
    }>(
      `SELECT t."id", t."amountCents", t."method"::text AS method, t."paidAt", t."description", p."name" AS "patientName"
       FROM "transactions" t
       LEFT JOIN "patients" p ON p."id" = t."patientId"
       WHERE t."clinicId" = $1 AND t."type" = 'INCOME' AND t."status" = 'PAID'
         AND t."paidAt" >= (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo')
         AND t."paidAt" < (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo') + INTERVAL '1 day'
       ORDER BY t."paidAt" DESC
       LIMIT 40`,
      [id],
    );
    const byMethod: Record<string, number> = {};
    for (const row of rows) {
      const method = row.method ?? "OTHER";
      byMethod[method] = (byMethod[method] ?? 0) + Number(row.amountCents);
    }
    cash = {
      totalCents: Object.values(byMethod).reduce((sum, value) => sum + value, 0),
      byMethod,
      items: rows.slice(0, 6).map((row) => ({
        id: row.id,
        amountCents: Number(row.amountCents),
        method: row.method,
        time: hour(row.paidAt),
        patientName: row.patientName || row.description,
      })),
    };
  }

  const professionals = DESK.has(roleOf(req))
    ? await querySupabase(
        `SELECT "id", "name", "roomName" FROM "users"
         WHERE "clinicId" = $1 AND "deletedAt" IS NULL AND "isActive" = true AND "role" IN ('DENTIST', 'OWNER', 'ADMIN')
         ORDER BY "name"`,
        [id],
      )
    : [];

  res.json({
    data: {
      date: new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()),
      role: roleOf(req),
      items,
      tasks: tasks.map((task) => ({
        ...task,
        dueAt: iso(task.dueAt),
        doneAt: iso(task.doneAt),
      })),
      cash,
      professionals,
    },
  });
}));

router.get("/patients", route(async (req, res) => {
  requireDesk(req);
  const term = z.string().trim().min(3).max(80).parse(req.query.q);
  const rows = await querySupabase(
    `SELECT "id", "name", "phone" FROM "patients"
     WHERE "clinicId" = $1 AND "deletedAt" IS NULL
       AND ("nameNormalized" ILIKE $2 OR COALESCE("phone", '') ILIKE $3)
     ORDER BY "name" LIMIT 8`,
    [clinicId(req), `%${normalizeName(term)}%`, `%${term}%`],
  );
  res.json({ data: rows });
}));

router.post("/walk-in", route(async (req, res) => {
  requireDesk(req);
  const input = z.object({
    patientId: z.string().uuid().optional(),
    name: z.string().trim().min(2).max(160).optional(),
    phone: z.string().trim().min(8).max(40).optional(),
    professionalId: z.string().uuid(),
    complaint: z.string().trim().max(600).optional(),
  }).parse(req.body);
  const id = clinicId(req);
  let patientId = input.patientId ?? null;
  if (!patientId) {
    if (!input.name || !input.phone) throw new AppError("Informe o paciente ou o nome e o telefone.", 400);
    const created = await querySupabase<{ id: string }>(
      `INSERT INTO "patients" ("id", "clinicId", "name", "nameNormalized", "phone", "tags", "leadSource", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, '{}'::text[], 'recepcao', now()) RETURNING "id"`,
      [randomUUID(), id, input.name, normalizeName(input.name), input.phone],
    );
    patientId = created[0].id;
  }
  const start = new Date();
  const end = new Date(start.getTime() + 30 * 60_000);
  const rows = await querySupabase<{ id: string; patientId: string }>(
    `INSERT INTO "appointments"
      ("id", "clinicId", "patientId", "professionalId", "startAt", "endAt", "status", "confirmationStatus",
       "confirmedAt", "source", "notes", "checkedInAt", "createdById", "updatedAt")
     SELECT $1, $2, p."id", u."id", $5, $6, 'CHECKED_IN', 'CONFIRMED', now(), 'MANUAL', $7, now(), $8, now()
     FROM "patients" p
     JOIN "users" u ON u."id" = $4 AND u."clinicId" = $2 AND u."deletedAt" IS NULL
     WHERE p."id" = $3 AND p."clinicId" = $2 AND p."deletedAt" IS NULL
     RETURNING "id", "patientId"`,
    [randomUUID(), id, patientId, input.professionalId, start, end, input.complaint ?? null, userId(req)],
  );
  if (!rows[0]) throw new AppError("Paciente ou profissional não encontrado nesta clínica.", 404);
  await ensureTicket(id, rows[0].id, rows[0].patientId);
  res.status(201).json({ data: { id: rows[0].id } });
}));

router.post("/appointments/:id/arrive", route(async (req, res) => {
  requireDesk(req);
  const id = clinicId(req);
  const appointmentId = readId(req.params.id);
  const rows = await querySupabase<{ id: string; patientId: string }>(
    `UPDATE "appointments"
     SET "status" = 'CHECKED_IN', "checkedInAt" = COALESCE("checkedInAt", now())
     WHERE "id" = $1 AND "clinicId" = $2 AND "status" IN ('SCHEDULED', 'CONFIRMED')
     RETURNING "id", "patientId"`,
    [appointmentId, id],
  );
  if (!rows[0]) throw new AppError("Só um agendamento de hoje pode ser marcado como chegada.", 409);
  await ensureTicket(id, rows[0].id, rows[0].patientId);
  res.json({ data: { id: rows[0].id } });
}));

router.post("/appointments/:id/miss", route(async (req, res) => {
  requireDesk(req);
  const id = clinicId(req);
  const appointmentId = readId(req.params.id);
  const rows = await querySupabase(
    `UPDATE "appointments" SET "status" = 'NO_SHOW'
     WHERE "id" = $1 AND "clinicId" = $2 AND "status" = 'CHECKED_IN'
     RETURNING "id"`,
    [appointmentId, id],
  );
  if (!rows[0]) throw new AppError("Só quem ainda não foi atendido pode sair da fila.", 409);
  await querySupabase(
    `UPDATE "waiting_tickets" SET "status" = 'no_show', "finishedAt" = now()
     WHERE "appointmentId" = $1 AND "clinicId" = $2 AND "status" IN ('waiting', 'called')`,
    [appointmentId, id],
  );
  res.json({ data: { id: appointmentId } });
}));

router.post("/appointments/:id/call", route(async (req, res) => {
  requireClinical(req);
  const room = z.object({ room: z.string().trim().min(1).max(80).optional() }).parse(req.body ?? {}).room;
  const id = clinicId(req);
  const appointmentId = readId(req.params.id);
  const found = await querySupabase<{ id: string; patientId: string; roomName: string | null; status: string }>(
    `SELECT a."id", a."patientId", a."status"::text AS status, u."roomName"
     FROM "appointments" a
     JOIN "users" u ON u."id" = a."professionalId"
     WHERE a."id" = $1 AND a."clinicId" = $2 AND a."status" IN ('CHECKED_IN', 'CONFIRMED', 'SCHEDULED')`,
    [appointmentId, id],
  );
  if (!found[0]) throw new AppError("Atendimento não encontrado na fila.", 404);
  const calledRoom = room || found[0].roomName || "Consultório";
  if (found[0].status !== "CHECKED_IN") {
    await querySupabase(
      `UPDATE "appointments" SET "status" = 'CHECKED_IN', "checkedInAt" = COALESCE("checkedInAt", now())
       WHERE "id" = $1 AND "status" IN ('SCHEDULED', 'CONFIRMED')`,
      [appointmentId],
    );
  }
  const ticketId = await ensureTicket(id, appointmentId, found[0].patientId);
  await querySupabase(
    `UPDATE "waiting_tickets" SET "status" = 'called', "calledRoom" = $2, "calledAt" = now() WHERE "id" = $1`,
    [ticketId, calledRoom],
  );
  await querySupabase(
    `UPDATE "appointments" SET "calledAt" = now(), "calledRoom" = $2 WHERE "id" = $1`,
    [appointmentId, calledRoom],
  );
  res.json({ data: { id: appointmentId, room: calledRoom } });
}));

router.post("/appointments/:id/start", route(async (req, res) => {
  requireClinical(req);
  const id = clinicId(req);
  const appointmentId = readId(req.params.id);
  const rows = await querySupabase<{ patientId: string }>(
    `UPDATE "appointments" SET "status" = 'IN_PROGRESS'
     WHERE "id" = $1 AND "clinicId" = $2 AND "status" IN ('CHECKED_IN', 'SCHEDULED', 'CONFIRMED', 'IN_PROGRESS')
     RETURNING "patientId"`,
    [appointmentId, id],
  );
  if (!rows[0]) throw new AppError("Atendimento não encontrado na fila.", 404);
  const ticketId = await ensureTicket(id, appointmentId, rows[0].patientId);
  await querySupabase(
    `UPDATE "waiting_tickets" SET "status" = 'in_service' WHERE "id" = $1`,
    [ticketId],
  );
  res.json({ data: { id: appointmentId } });
}));

router.post("/appointments/:id/finish", route(async (req, res) => {
  requireClinical(req);
  const id = clinicId(req);
  const appointmentId = readId(req.params.id);
  const rows = await querySupabase(
    `UPDATE "appointments" SET "status" = 'COMPLETED'
     WHERE "id" = $1 AND "clinicId" = $2 AND "status" IN ('IN_PROGRESS', 'CHECKED_IN')
     RETURNING "id"`,
    [appointmentId, id],
  );
  if (!rows[0]) throw new AppError("Este atendimento ainda não começou.", 409);
  await querySupabase(
    `UPDATE "waiting_tickets" SET "status" = 'done', "finishedAt" = now()
     WHERE "appointmentId" = $1 AND "clinicId" = $2 AND "status" <> 'done'`,
    [appointmentId, id],
  );
  res.json({ data: { id: appointmentId } });
}));

export { router as attendanceRoutes };
