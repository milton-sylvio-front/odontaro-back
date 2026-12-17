import type { Request, RequestHandler, Response } from "express";
import { z } from "zod";
import { AppError } from "../../shared/errors/app-error";

export function route(
  handler: (req: Request, res: Response) => Promise<void>,
): RequestHandler {
  return (req, res, next) => {
    handler(req, res).catch(next);
  };
}

export function clinicId(req: Request): string {
  const id = req.auth?.clinicId;
  if (!id) throw new AppError("Autenticação necessária.", 401);
  return id;
}

export function userId(req: Request): string {
  const id = req.auth?.userId;
  if (!id) throw new AppError("Autenticação necessária.", 401);
  return id;
}

export const uuidParam = z.string().uuid();

export function readId(value: unknown, label = "Identificador"): string {
  const parsed = uuidParam.safeParse(value);
  if (!parsed.success) throw new AppError(`${label} inválido.`, 400);
  return parsed.data;
}

const privateHost =
  /^(localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|169\.254(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[0-1])(?:\.\d{1,3}){2}|\[?::1\]?|metadata\.google\.internal)$/i;

export function assertPublicHttpsUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AppError("Informe uma URL HTTPS válida.", 400);
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new AppError("O webhook precisa ser um endereço HTTPS público.", 400);
  }
  if (privateHost.test(url.hostname)) {
    throw new AppError("O webhook não pode apontar para um endereço interno.", 400);
  }
  return url;
}

export function normalizeName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("pt-BR")
    .trim();
}

const hits = new Map<string, { count: number; resetAt: number }>();

export function limitPublicRequests(key: string, max = 30): void {
  const now = Date.now();
  const current = hits.get(key);
  if (!current || current.resetAt < now) {
    hits.set(key, { count: 1, resetAt: now + 60_000 });
    return;
  }
  current.count += 1;
  if (current.count > max) {
    throw new AppError("Muitas tentativas. Aguarde um minuto.", 429);
  }
}
