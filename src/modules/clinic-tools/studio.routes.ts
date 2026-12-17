import { Router } from "express";
import { z } from "zod";
import { querySupabase } from "../../database/supabase";
import { AppError } from "../../shared/errors/app-error";
import { clinicId, route } from "./http";

const router = Router();

const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .max(80);

const studioSchema = z
  .object({
    slug: slugSchema.nullable().optional(),
    tagline: z.string().max(180).nullable().optional(),
    heroHeadline: z.string().max(180).nullable().optional(),
    pixKey: z.string().max(120).nullable().optional(),
    pixKeyType: z.enum(["cpf", "cnpj", "email", "telefone", "aleatoria"]).nullable().optional(),
    pixMerchantName: z.string().max(40).nullable().optional(),
    pixMerchantCity: z.string().max(40).nullable().optional(),
    depositPolicy: z.string().max(500).nullable().optional(),
    publicBookingEnabled: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "Informe ao menos um campo.",
  });

const columns = [
  "slug",
  "tagline",
  "heroHeadline",
  "pixKey",
  "pixKeyType",
  "pixMerchantName",
  "pixMerchantCity",
  "depositPolicy",
  "publicBookingEnabled",
] as const;

router.get("/", route(async (req, res) => {
  const rows = await querySupabase(
    `SELECT ${columns.map((column) => `"${column}"`).join(", ")}
     FROM "clinics" WHERE "id" = $1`,
    [clinicId(req)],
  );
  res.json({ data: rows[0] ?? null });
}));

router.put("/", route(async (req, res) => {
  const input = studioSchema.parse(req.body);
  const id = clinicId(req);
  if (input.publicBookingEnabled) {
    const current = await querySupabase<{ slug: string | null }>(
      `SELECT "slug" FROM "clinics" WHERE "id" = $1`,
      [id],
    );
    const slug = input.slug === undefined ? current[0]?.slug : input.slug;
    if (!slug) throw new AppError("Defina o endereço do site antes de publicar a agenda.", 400);
  }

  const entries = Object.entries(input).filter(([column]) =>
    columns.includes(column as (typeof columns)[number]),
  );
  const assignments = entries.map(([column], index) => `"${column}" = $${index + 2}`);
  const rows = await querySupabase(
    `UPDATE "clinics" SET ${assignments.join(", ")} WHERE "id" = $1
     RETURNING ${columns.map((column) => `"${column}"`).join(", ")}`,
    [id, ...entries.map(([, value]) => value)],
  );
  res.json({ data: rows[0] });
}));

export { router as studioRoutes };
