import { describe, expect, it } from "vitest";
import { generatePixPayload, normalizePixKey, verifyPixPayload } from "./pix";

describe("Pix BR Code", () => {
  it("normaliza CPF e telefone para o formato do BACEN", () => {
    expect(normalizePixKey("123.456.789-09").key).toBe("12345678909");
    expect(normalizePixKey("(11) 98888-7777").key).toBe("+5511988887777");
  });

  it("gera um copia e cola com CRC válido e valor em reais", () => {
    const charge = generatePixPayload({
      key: "clinica@example.com",
      merchantName: "Clínica Sorriso",
      merchantCity: "São Paulo",
      amountCents: 15000,
      txid: "SMS123",
      description: "Sinal da consulta",
    });

    expect(charge.payload.startsWith("000201")).toBe(true);
    expect(charge.payload).toContain("150.00");
    expect(charge.payload).toContain("SMS123");
    expect(verifyPixPayload(charge.payload)).toBe(true);
  });
});
