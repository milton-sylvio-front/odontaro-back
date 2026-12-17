import { randomBytes, timingSafeEqual } from "node:crypto";
import { querySupabase } from "../../database/supabase";
import { AppError } from "../../shared/errors/app-error";

export interface TvCallItem {
  id: string;
  ticket: string;
  displayName: string;
  firstName: string;
  room: string;
  professionalName: string;
  serviceTitle: string;
  startsAt: string;
  status: string;
  checkedInAt: string | null;
  calledAt: string | null;
}

export interface TvClinic {
  id: string;
  slug: string;
  name: string;
  specialty: string;
  primaryColor?: string | null;
  tvNotice?: string | null;
}

export interface TvPayload {
  clinic: TvClinic;
  today: string;
  serverTime: string;
  currentCall: TvCallItem | null;
  recentCalls: TvCallItem[];
  waitingQueue: TvCallItem[];
  stats: {
    waitingCount: number;
    calledToday: number;
    completedToday: number;
    avgWaitMin: number;
  };
}

export interface TvTicketRow {
  id: string;
  patientName: string;
  status: string;
  priority: number;
  calledRoom: string | null;
  calledAt: Date | string | null;
  createdAt: Date | string;
  startsAt: Date | string | null;
  professionalName: string | null;
  roomName: string | null;
  serviceTitle: string | null;
  ticketNumber: number | string;
}

interface ClinicRow {
  id: string;
  slug: string | null;
  name: string;
  tagline: string | null;
  tvToken: string | null;
}

const TV_KEY_MESSAGE =
  "Esta TV precisa do link com o código. Abra pelo botão TV do painel e copie o endereço para a TV.";

export function sameSecret(expected: string, given: string): boolean {
  const left = Buffer.from(expected);
  const right = Buffer.from(given);
  if (!left.length || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function formatLgpdName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "Paciente";
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[1][0].toUpperCase()}.`;
}

export function saoPauloToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function toCall(row: TvTicketRow): TvCallItem {
  const fullName = String(row.patientName || "").trim();
  const startsAt = iso(row.startsAt) || iso(row.createdAt) || new Date(0).toISOString();
  return {
    id: row.id,
    ticket: `S-${String(Number(row.ticketNumber) || 0).padStart(2, "0")}`,
    displayName: formatLgpdName(fullName),
    firstName: fullName.split(/\s+/).filter(Boolean)[0] || "Paciente",
    room: row.calledRoom || row.roomName || "Consultório",
    professionalName: row.professionalName || "Equipe da clínica",
    serviceTitle: row.serviceTitle || "Consulta",
    startsAt,
    status: row.status,
    checkedInAt: iso(row.createdAt),
    calledAt: iso(row.calledAt),
  };
}

function latestCalled(items: TvCallItem[], status: string): TvCallItem | null {
  return (
    items
      .filter((item) => item.status === status && item.calledAt)
      .sort((a, b) => String(b.calledAt).localeCompare(String(a.calledAt)))[0] || null
  );
}

export function toTvPayload(clinic: TvClinic, rows: TvTicketRow[], now = new Date()): TvPayload {
  const items = rows.map(toCall);
  const currentCall = latestCalled(items, "called") || latestCalled(items, "in_service");
  const recentCalls = items
    .filter((item) => item.calledAt && item.id !== currentCall?.id)
    .sort((a, b) => String(b.calledAt).localeCompare(String(a.calledAt)))
    .slice(0, 4);
  const waitingQueue = rows
    .map((row, index) => ({ row, item: items[index] }))
    .filter(({ row }) => row.status === "waiting")
    .sort((a, b) => b.row.priority - a.row.priority || String(a.item.checkedInAt).localeCompare(String(b.item.checkedInAt)))
    .map(({ item }) => item);

  const waits = rows
    .map((row) => {
      const called = iso(row.calledAt);
      const created = iso(row.createdAt);
      if (!called || !created) return null;
      return (new Date(called).getTime() - new Date(created).getTime()) / 60000;
    })
    .filter((minutes): minutes is number => minutes !== null && minutes >= 0);
  const avgWaitMin = waits.length
    ? Math.round(waits.reduce((sum, minutes) => sum + minutes, 0) / waits.length)
    : 0;

  return {
    clinic,
    today: saoPauloToday(now),
    serverTime: now.toISOString(),
    currentCall,
    recentCalls,
    waitingQueue,
    stats: {
      waitingCount: waitingQueue.length,
      calledToday: items.filter((item) => item.calledAt).length,
      completedToday: items.filter((item) => item.status === "done").length,
      avgWaitMin,
    },
  };
}

const TICKET_SQL = `
  SELECT
    t."id",
    p."name" AS "patientName",
    t."status",
    t."priority",
    t."calledRoom",
    t."calledAt",
    t."createdAt",
    a."startAt" AS "startsAt",
    u."name" AS "professionalName",
    u."roomName",
    COALESCE(proc."name", NULLIF(a."notes", ''), 'Consulta') AS "serviceTitle",
    ROW_NUMBER() OVER (ORDER BY t."createdAt", t."id") AS "ticketNumber"
  FROM "waiting_tickets" t
  JOIN "patients" p ON p."id" = t."patientId"
  LEFT JOIN "appointments" a ON a."id" = t."appointmentId"
  LEFT JOIN "users" u ON u."id" = a."professionalId"
  LEFT JOIN LATERAL (
    SELECT pr."name"
    FROM "appointment_procedures" ap
    JOIN "procedures" pr ON pr."id" = ap."procedureId"
    WHERE ap."appointmentId" = a."id"
    ORDER BY pr."name"
    LIMIT 1
  ) proc ON true
  WHERE t."clinicId" = $1
    AND (t."createdAt" AT TIME ZONE 'America/Sao_Paulo')::date
        = (now() AT TIME ZONE 'America/Sao_Paulo')::date
`;

function asClinic(row: ClinicRow, label?: string): TvClinic {
  return {
    id: row.id,
    slug: row.slug || "",
    name: row.name,
    specialty: row.tagline || label || "Odontologia",
  };
}

async function ticketsOf(clinicId: string): Promise<TvTicketRow[]> {
  return querySupabase<TvTicketRow>(TICKET_SQL, [clinicId]);
}

async function payloadFor(row: ClinicRow, label?: string): Promise<TvPayload> {
  return toTvPayload(asClinic(row, label), await ticketsOf(row.id));
}

export async function loadTvBySlug(slug: string, key: string): Promise<TvPayload> {
  const rows = await querySupabase<ClinicRow>(
    `SELECT "id", "slug", "name", "tagline", "tvToken" FROM "clinics" WHERE "slug" = $1`,
    [slug],
  );
  const clinic = rows[0];
  if (!clinic) throw new AppError("Clínica não encontrada.", 404);
  if (!clinic.tvToken || !sameSecret(clinic.tvToken, key)) {
    throw new AppError(TV_KEY_MESSAGE, 401);
  }
  return payloadFor(clinic);
}

export async function loadTvByKey(key: string): Promise<TvPayload> {
  const rows = await querySupabase<ClinicRow>(
    `SELECT "id", "slug", "name", "tagline", "tvToken" FROM "clinics" WHERE "tvToken" = $1`,
    [key],
  );
  if (!rows[0]) throw new AppError(TV_KEY_MESSAGE, 401);
  return payloadFor(rows[0]);
}

export async function loadTvByDisplayToken(tokenHash: string): Promise<TvPayload> {
  const displays = await querySupabase<{ clinicId: string; label: string }>(
    `SELECT "clinicId", "label" FROM "tv_displays" WHERE "tokenHash" = $1`,
    [tokenHash],
  );
  const display = displays[0];
  if (!display) throw new AppError("TV não encontrada.", 404);
  const rows = await querySupabase<ClinicRow>(
    `SELECT "id", "slug", "name", "tagline", "tvToken" FROM "clinics" WHERE "id" = $1`,
    [display.clinicId],
  );
  if (!rows[0]) throw new AppError("Clínica não encontrada.", 404);
  return payloadFor(rows[0], display.label);
}

export async function ensureClinicTvLink(clinicId: string, requestedSlug?: string) {
  const token = randomBytes(12).toString("base64url");
  const rows = await querySupabase<ClinicRow>(
    `UPDATE "clinics"
     SET "tvToken" = COALESCE("tvToken", $2)
     WHERE "id" = $1
     RETURNING "id", "slug", "name", "tagline", "tvToken"`,
    [clinicId, token],
  );
  const clinic = rows[0];
  if (!clinic?.tvToken) throw new AppError("Clínica não encontrada.", 404);
  if (requestedSlug && clinic.slug && requestedSlug !== clinic.slug) {
    throw new AppError("Esta TV pertence a outra clínica.", 404);
  }
  const slug = clinic.slug || "";
  const path = slug
    ? `/tv/${slug}?k=${encodeURIComponent(clinic.tvToken)}`
    : `/tv?k=${encodeURIComponent(clinic.tvToken)}`;
  return { slug, key: clinic.tvToken, path };
}
