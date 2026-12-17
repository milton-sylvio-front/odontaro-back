import { describe, expect, it } from "vitest";
import { presentationStatus, sortBoard } from "./attendance";

describe("fila de atendimentos", () => {
  it("mostra a senha chamada mesmo se a consulta ainda está só com check-in", () => {
    expect(presentationStatus("CHECKED_IN", "called")).toBe("called");
    expect(presentationStatus("IN_PROGRESS", "in_service")).toBe("in_progress");
    expect(presentationStatus("CHECKED_IN", "done")).toBe("completed");
    expect(presentationStatus("SCHEDULED", null)).toBe("scheduled");
    expect(presentationStatus("CONFIRMED", null)).toBe("confirmed");
  });

  it("coloca quem está na clínica antes dos agendados", () => {
    const sorted = sortBoard([
      { id: "tarde", status: "scheduled" as const, arrivedAt: null, startsAt: "2026-12-16T18:00:00.000Z" },
      { id: "chegou", status: "waiting" as const, arrivedAt: "2026-12-16T15:10:00.000Z", startsAt: "2026-12-16T15:00:00.000Z" },
      { id: "chamado", status: "called" as const, arrivedAt: "2026-12-16T14:00:00.000Z", startsAt: "2026-12-16T14:00:00.000Z" },
    ]);
    expect(sorted.map((item) => item.id)).toEqual(["chamado", "chegou", "tarde"]);
  });
});
