import { createHash, randomBytes } from "node:crypto";

export function sanitizePixAscii(value: string, maxLen: number, fallback: string): string {
  const cleaned = value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9 @._\-/]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return (cleaned || fallback).slice(0, maxLen);
}

export type PixKeyType = "cpf" | "cnpj" | "email" | "telefone" | "aleatoria";

export function detectPixKeyType(rawKey: string): PixKeyType {
  const value = rawKey.trim();
  if (!value) return "aleatoria";
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    return "aleatoria";
  }
  if (value.includes("@")) return "email";
  if (value.startsWith("+")) return "telefone";
  const digits = value.replace(/\D/g, "");
  if (digits.length === 14) return "cnpj";
  if (digits.length === 11) {
    if (/[()\s]/.test(value) && digits[2] === "9") return "telefone";
    return "cpf";
  }
  if (digits.length === 10) return "telefone";
  return "aleatoria";
}

export function normalizePixKey(rawKey: string, keyTypeHint?: string): { key: string; keyType: PixKeyType } {
  const value = rawKey.trim();
  if (!value) {
    throw new Error("Informe a chave Pix da clínica.");
  }
  const hinted = ["cpf", "cnpj", "email", "telefone", "aleatoria"].includes(keyTypeHint ?? "")
    ? (keyTypeHint as PixKeyType)
    : detectPixKeyType(value);

  if (hinted === "email") return { key: value.toLowerCase().slice(0, 77), keyType: "email" };
  if (hinted === "cpf" || hinted === "cnpj") {
    const digits = value.replace(/\D/g, "");
    const expected = hinted === "cpf" ? 11 : 14;
    if (digits.length !== expected) {
      throw new Error(`A chave Pix ${hinted.toUpperCase()} está incompleta.`);
    }
    return { key: digits, keyType: hinted };
  }
  if (hinted === "telefone") {
    const digits = value.replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 13) {
      throw new Error("A chave Pix de telefone está inválida.");
    }
    const withCountry = digits.startsWith("55") && digits.length >= 12 ? digits : `55${digits}`;
    return { key: `+${withCountry}`, keyType: "telefone" };
  }
  return { key: value.slice(0, 77), keyType: "aleatoria" };
}

function tlv(id: string, value: string): string {
  const byteLen = Buffer.byteLength(value, "utf8");
  if (byteLen > 99) {
    throw new Error(`O campo Pix ${id} excede o tamanho permitido.`);
  }
  return `${id}${String(byteLen).padStart(2, "0")}${value}`;
}

export function crc16Ccitt(payload: string): string {
  let crc = 0xffff;
  const bytes = Buffer.from(payload, "utf8");
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

export function makePixTxid(prefix = "SMS"): string {
  const cleanPrefix = prefix.replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 6) || "SMS";
  const stamp = Date.now().toString(36).toUpperCase();
  const random = randomBytes(5).toString("hex").toUpperCase();
  return `${cleanPrefix}${stamp}${random}`.slice(0, 25);
}

export function generatePixPayload(input: {
  key: string;
  keyType?: string;
  merchantName: string;
  merchantCity: string;
  amountCents: number;
  txid?: string;
  description?: string;
}): {
  payload: string;
  txid: string;
  amountCents: number;
  keyType: PixKeyType;
} {
  const normalized = normalizePixKey(input.key, input.keyType);
  const txid = (input.txid ?? makePixTxid()).replace(/[^A-Za-z0-9]/g, "").slice(0, 25) || makePixTxid();
  const gui = tlv("00", "br.gov.bcb.pix");
  const keyField = tlv("01", normalized.key);
  let descriptionField = "";
  if (input.description) {
    const maxDescription = Math.max(0, 99 - Buffer.byteLength(gui + keyField, "utf8") - 4);
    const description = sanitizePixAscii(input.description, maxDescription, "");
    if (description) descriptionField = tlv("02", description);
  }

  const cents = Math.max(0, Math.round(input.amountCents));
  const parts = [
    tlv("00", "01"),
    tlv("26", gui + keyField + descriptionField),
    tlv("52", "0000"),
    tlv("53", "986"),
  ];
  if (cents > 0) parts.push(tlv("54", (cents / 100).toFixed(2)));
  parts.push(
    tlv("58", "BR"),
    tlv("59", sanitizePixAscii(input.merchantName, 25, "SMILE SYNC").toUpperCase()),
    tlv("60", sanitizePixAscii(input.merchantCity, 15, "SAO PAULO").toUpperCase()),
    tlv("62", tlv("05", txid)),
  );
  const withoutCrc = `${parts.join("")}6304`;
  return {
    payload: withoutCrc + crc16Ccitt(withoutCrc),
    txid,
    amountCents: cents,
    keyType: normalized.keyType,
  };
}

export function verifyPixPayload(payload: string): boolean {
  const value = payload.trim();
  if (value.length < 30 || !value.startsWith("000201")) return false;
  const crcIndex = value.lastIndexOf("6304");
  if (crcIndex !== value.length - 8) return false;
  return crc16Ccitt(value.slice(0, crcIndex + 4)) === value.slice(crcIndex + 4).toUpperCase();
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
