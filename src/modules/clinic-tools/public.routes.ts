import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { z } from 'zod'
import { querySupabase } from '../../database/supabase'
import { AppError } from '../../shared/errors/app-error'
import { emitClinicEvent } from './events'
import { limitPublicRequests, normalizeName, readId, route } from './http'
import { generatePixPayload, sha256 } from './pix'
import { loadTvByDisplayToken, loadTvByKey, loadTvBySlug } from './tv'
import { buildDaySlots, weekdayInTimeZone } from './slots'

const router = Router()

const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use apenas letras, números e hífen.')
  .max(80)

const bookSchema = z.object({
  name: z.string().trim().min(2).max(160),
  phone: z.string().trim().min(8).max(40),
  email: z.email().nullable().optional(),
  professionalId: z.string().uuid(),
  procedureId: z.string().uuid(),
  startAt: z.string().datetime(),
})

interface PublicClinic {
  id: string
  name: string
  slug: string
  phone: string | null
  email: string
  tagline: string | null
  heroHeadline: string | null
  depositPolicy: string | null
  timezone: string
  slotMinutes: number
  publicBookingEnabled: boolean
  pixKey: string | null
  pixKeyType: string | null
  pixMerchantName: string | null
  pixMerchantCity: string | null
}

async function loadPublicClinic(slug: string): Promise<PublicClinic> {
  const rows = await querySupabase<PublicClinic>(
    `SELECT "id", "name", "slug", "phone", "email", "tagline", "heroHeadline",
            "depositPolicy", "timezone", "slotMinutes", "publicBookingEnabled",
            "pixKey", "pixKeyType", "pixMerchantName", "pixMerchantCity"
     FROM "clinics"
     WHERE "slug" = $1 AND "publicBookingEnabled" = true`,
    [slug],
  )
  const clinic = rows[0]
  if (!clinic?.slug) throw new AppError('Clínica não encontrada.', 404)
  return clinic
}

router.get(
  '/public/clinics/:slug',
  route(async (req, res) => {
    const slug = slugSchema.parse(req.params.slug)
    const clinic = await loadPublicClinic(slug)
    const [professionals, procedures] = await Promise.all([
      querySupabase(
        `SELECT "id", "name", "specialty", "roomName", "bio"
       FROM "users"
       WHERE "clinicId" = $1 AND "deletedAt" IS NULL AND "isActive" = true
         AND "role" IN ('OWNER', 'ADMIN', 'DENTIST')
       ORDER BY "name"`,
        [clinic.id],
      ),
      querySupabase(
        `SELECT "id", "name", "description", "priceCents", "depositCents", "durationMinutes"
       FROM "procedures"
       WHERE "clinicId" = $1 AND "isActive" = true AND "publicVisible" = true
       ORDER BY "sortOrder", "name"`,
        [clinic.id],
      ),
    ])
    res.json({
      data: {
        name: clinic.name,
        slug: clinic.slug,
        phone: clinic.phone,
        email: clinic.email,
        tagline: clinic.tagline,
        heroHeadline: clinic.heroHeadline,
        depositPolicy: clinic.depositPolicy,
        professionals,
        procedures,
      },
    })
  }),
)

router.get(
  '/public/clinics/:slug/slots',
  route(async (req, res) => {
    const slug = slugSchema.parse(req.params.slug)
    const date = z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .parse(req.query.date)
    const professionalId = readId(req.query.professionalId, 'Profissional')
    const procedureId = readId(req.query.procedureId, 'Procedimento')
    const clinic = await loadPublicClinic(slug)
    const [hours, procedure, appointments, blocks] = await Promise.all([
      querySupabase<{ startTime: string; endTime: string }>(
        `SELECT "startTime", "endTime" FROM "business_hours"
       WHERE "clinicId" = $1 AND "weekday" = $2`,
        [clinic.id, weekdayInTimeZone(date, clinic.timezone)],
      ),
      querySupabase<{ durationMinutes: number }>(
        `SELECT "durationMinutes" FROM "procedures"
       WHERE "id" = $1 AND "clinicId" = $2 AND "publicVisible" = true AND "isActive" = true`,
        [procedureId, clinic.id],
      ),
      querySupabase<{ startAt: Date; endAt: Date }>(
        `SELECT "startAt", "endAt" FROM "appointments"
       WHERE "clinicId" = $1 AND "professionalId" = $2
         AND "startAt" >= $3::date AND "startAt" < ($3::date + INTERVAL '1 day')
         AND "status" <> 'CANCELLED'`,
        [clinic.id, professionalId, date],
      ),
      querySupabase<{ startAt: Date; endAt: Date }>(
        `SELECT "startAt", "endAt" FROM "schedule_blocks"
       WHERE "clinicId" = $1 AND "professionalId" = $2
         AND "startAt" < ($3::date + INTERVAL '1 day') AND "endAt" > $3::date`,
        [clinic.id, professionalId, date],
      ),
    ])
    const hour = hours[0]
    const duration = procedure[0]?.durationMinutes
    if (!hour || !duration) {
      res.json({ data: [] })
      return
    }
    const slots = buildDaySlots({
      date,
      timeZone: clinic.timezone,
      startTime: hour.startTime,
      endTime: hour.endTime,
      stepMinutes: clinic.slotMinutes,
      durationMinutes: duration,
      busy: [...appointments, ...blocks],
    })
    res.json({ data: slots.map((slot) => slot.toISOString()) })
  }),
)

router.post(
  '/public/clinics/:slug/book',
  route(async (req, res) => {
    limitPublicRequests(`book:${req.ip ?? 'unknown'}`)
    const slug = slugSchema.parse(req.params.slug)
    const input = bookSchema.parse(req.body)
    const clinic = await loadPublicClinic(slug)
    const procedureRows = await querySupabase<{
      id: string
      name: string
      priceCents: number
      depositCents: number
      durationMinutes: number
    }>(
      `SELECT "id", "name", "priceCents", "depositCents", "durationMinutes"
     FROM "procedures"
     WHERE "id" = $1 AND "clinicId" = $2 AND "isActive" = true AND "publicVisible" = true`,
      [input.procedureId, clinic.id],
    )
    const procedure = procedureRows[0]
    if (!procedure) throw new AppError('Procedimento indisponível.', 400)

    const professional = await querySupabase<{ id: string }>(
      `SELECT "id" FROM "users"
     WHERE "id" = $1 AND "clinicId" = $2 AND "deletedAt" IS NULL AND "isActive" = true`,
      [input.professionalId, clinic.id],
    )
    if (!professional[0]) throw new AppError('Profissional indisponível.', 400)

    const startAt = new Date(input.startAt)
    const endAt = new Date(
      startAt.getTime() + procedure.durationMinutes * 60_000,
    )
    const patientId = randomUUID()
    const appointmentId = randomUUID()
    const confirmToken = randomUUID()
    const inserted = await querySupabase<{ id: string; patientId: string }>(
      `WITH free AS (
       SELECT 1 AS ok
       WHERE NOT EXISTS (
         SELECT 1 FROM "appointments"
         WHERE "clinicId" = $2 AND "professionalId" = $9 AND "status" <> 'CANCELLED'
           AND "startAt" < $11 AND "endAt" > $10
       )
       AND NOT EXISTS (
         SELECT 1 FROM "schedule_blocks"
         WHERE "clinicId" = $2 AND "professionalId" = $9
           AND "startAt" < $11 AND "endAt" > $10
       )
     ),
     existing_patient AS (
       SELECT "id" FROM "patients"
       WHERE "clinicId" = $2 AND "phone" = $5 AND "deletedAt" IS NULL
       ORDER BY "createdAt"
       LIMIT 1
     ),
     new_patient AS (
       INSERT INTO "patients"
         ("id", "clinicId", "name", "nameNormalized", "phone", "whatsapp", "email",
          "pipelineStage", "leadSource", "estimatedValueCents")
       SELECT $1, $2, $3, $4, $5, $5, $6, 'lead', 'site', $7
       FROM free
       WHERE NOT EXISTS (SELECT 1 FROM existing_patient)
       RETURNING "id"
     ),
     chosen_patient AS (
       SELECT "id" FROM new_patient
       UNION ALL
       SELECT existing_patient."id" FROM existing_patient WHERE EXISTS (SELECT 1 FROM free)
     )
     INSERT INTO "appointments"
       ("id", "clinicId", "patientId", "professionalId", "startAt", "endAt", "status",
        "source", "depositCents", "depositStatus", "confirmToken", "notes")
     SELECT $8, $2, chosen_patient."id", $9, $10, $11, 'SCHEDULED', 'ONLINE', $12, $13, $14, $15
     FROM chosen_patient
     LIMIT 1
     RETURNING "id", "patientId"`,
      [
        patientId,
        clinic.id,
        input.name,
        normalizeName(input.name),
        input.phone,
        input.email ?? null,
        procedure.priceCents,
        appointmentId,
        input.professionalId,
        startAt,
        endAt,
        procedure.depositCents,
        procedure.depositCents > 0 ? 'pending' : 'none',
        confirmToken,
        procedure.name,
      ],
    )
    if (!inserted[0]) {
      throw new AppError(
        'Esse horário acabou de ser ocupado. Escolha outro.',
        409,
      )
    }

    await querySupabase(
      `INSERT INTO "appointment_procedures" ("appointmentId", "procedureId", "priceCents")
     VALUES ($1, $2, $3)`,
      [appointmentId, procedure.id, procedure.priceCents],
    )

    let pix: { payload: string; txid: string; amountCents: number } | null =
      null
    if (procedure.depositCents > 0 && clinic.pixKey) {
      const charge = generatePixPayload({
        key: clinic.pixKey,
        keyType: clinic.pixKeyType ?? undefined,
        merchantName: clinic.pixMerchantName || clinic.name,
        merchantCity: clinic.pixMerchantCity || 'SAO PAULO',
        amountCents: procedure.depositCents,
        description: `Sinal ${procedure.name}`,
      })
      await querySupabase(
        `INSERT INTO "pix_charges"
        ("id", "clinicId", "patientId", "appointmentId", "txid", "amountCents", "payload")
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          randomUUID(),
          clinic.id,
          inserted[0].patientId,
          appointmentId,
          charge.txid,
          charge.amountCents,
          charge.payload,
        ],
      )
      pix = {
        payload: charge.payload,
        txid: charge.txid,
        amountCents: charge.amountCents,
      }
    }

    void emitClinicEvent(clinic.id, 'appointment.booked', {
      appointmentId,
      patientId: inserted[0].patientId,
      startAt: startAt.toISOString(),
    })

    res.status(201).json({
      data: {
        appointmentId,
        confirmToken,
        startAt: startAt.toISOString(),
        endAt: endAt.toISOString(),
        pix,
      },
    })
  }),
)

router.post(
  '/public/confirm/:token',
  route(async (req, res) => {
    const token = z.string().uuid().parse(req.params.token)
    const rows = await querySupabase(
      `UPDATE "appointments"
     SET "confirmationStatus" = 'CONFIRMED', "confirmedAt" = now(), "status" = 'CONFIRMED'
     WHERE "confirmToken" = $1 AND "status" IN ('SCHEDULED', 'CONFIRMED')
     RETURNING "id", "startAt", "endAt"`,
      [token],
    )
    if (!rows[0]) throw new AppError('Link de confirmação inválido.', 404)
    res.json({ data: rows[0] })
  }),
)

router.get(
  '/public/appointments/:token/ics',
  route(async (req, res) => {
    const token = z.string().uuid().parse(req.params.token)
    const rows = await querySupabase<{
      startAt: Date
      endAt: Date
      name: string
      notes: string | null
    }>(
      `SELECT a."startAt", a."endAt", c."name", a."notes"
     FROM "appointments" a
     JOIN "clinics" c ON c."id" = a."clinicId"
     WHERE a."confirmToken" = $1`,
      [token],
    )
    const appointment = rows[0]
    if (!appointment) throw new AppError('Agendamento não encontrado.', 404)
    const stamp = (value: Date) =>
      value.toISOString().replace(/[-:]/g, '').replace('.000', '')
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Odontaro//Agenda//PT',
      'BEGIN:VEVENT',
      `DTSTART:${stamp(new Date(appointment.startAt))}`,
      `DTEND:${stamp(new Date(appointment.endAt))}`,
      `SUMMARY:${appointment.notes || 'Consulta'} - ${appointment.name}`,
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n')
    res.type('text/calendar').send(ics)
  }),
)

router.get(
  '/public/clinics/:slug/tv',
  route(async (req, res) => {
    const slug = slugSchema.parse(req.params.slug)
    const key = z.string().min(8).parse(req.query.k)
    limitPublicRequests(`tv:${slug}`, 90)
    res.json(await loadTvBySlug(slug, key))
  }),
)

router.get(
  '/public/tv-board',
  route(async (req, res) => {
    const key = z.string().min(8).parse(req.query.k)
    limitPublicRequests(`tv-board:${key.slice(0, 6)}`, 90)
    res.json(await loadTvByKey(key))
  }),
)

router.get(
  '/public/tv/:token',
  route(async (req, res) => {
    const token = z.string().min(20).parse(req.params.token)
    limitPublicRequests(`tv-display:${token.slice(0, 6)}`, 90)
    res.json(await loadTvByDisplayToken(sha256(token)))
  }),
)

export { router as clinicToolsPublicRouter }
