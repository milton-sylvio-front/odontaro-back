import { describe, expect, it } from "vitest";
import { formatLgpdName, sameSecret, toTvPayload, type TvTicketRow } from "./tv";

function row(partial: Partial<TvTicketRow> & Pick<TvTicketRow, "id" | "status">): TvTicketRow {
  return {
    patientName: "Maria Souza",
    priority: 0,
    calledRoom: null,
    calledAt: null,
    createdAt: "2026-12-16T12:00:00.000Z",
    startsAt: "2026-12-16T13:00:00.000Z",
    professionalName: "Dra. Ana",
    roomName: "Consultório 1",
    serviceTitle: "Limpeza",
    ticketNumber: 1,
    ...partial,
  };
}

describe("painel de TV", () => {
  it("mostra só o primeiro nome e a inicial do sobrenome", () => {
    expect(formatLgpdName("Maria Souza Lima")).toBe("Maria S.");
    expect(formatLgpdName("João")).toBe("João");
  });

  it("não aceita código de tamanho diferente", () => {
    expect(sameSecret("abc", "abc")).toBe(true);
    expect(sameSecret("abc", "abd")).toBe(false);
    expect(sameSecret("abc", "abcd")).toBe(false);
  });

  it("separa chamada atual, fila e últimas chamadas", () => {
    const payload = toTvPayload(
      { id: "c1", slug: "sorriso", name: "Clínica Sorriso", specialty: "Odontologia" },
      [
        row({ id: "a", status: "waiting", ticketNumber: 1, priority: 0, createdAt: "2026-12-16T12:00:00.000Z" }),
        row({
          id: "b",
          status: "called",
          ticketNumber: 2,
          patientName: "Pedro Alves",
          calledAt: "2026-12-16T12:20:00.000Z",
          calledRoom: "Sala 2",
          createdAt: "2026-12-16T12:10:00.000Z",
        }),
        row({
          id: "c",
          status: "done",
          ticketNumber: 3,
          patientName: "Lívia Costa",
          calledAt: "2026-12-16T11:40:00.000Z",
          createdAt: "2026-12-16T11:20:00.000Z",
        }),
      ],
      new Date("2026-12-16T15:00:00.000Z"),
    );

    expect(payload.currentCall?.id).toBe("b");
    expect(payload.currentCall?.ticket).toBe("S-02");
    expect(payload.currentCall?.displayName).toBe("Pedro A.");
    expect(payload.currentCall?.room).toBe("Sala 2");
    expect(payload.waitingQueue.map((item) => item.id)).toEqual(["a"]);
    expect(payload.recentCalls.map((item) => item.id)).toEqual(["c"]);
    expect(payload.stats).toMatchObject({ waitingCount: 1, calledToday: 2, completedToday: 1, avgWaitMin: 15 });
    expect(payload.today).toBe("2026-12-16");
  });
});
