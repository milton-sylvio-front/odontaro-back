import { describe, expect, it } from "vitest";
import { buildDaySlots } from "./slots";

describe("horários livres", () => {
  it("remove horários ocupados e os que já passaram", () => {
    const slots = buildDaySlots({
      date: "2026-12-16",
      timeZone: "America/Sao_Paulo",
      startTime: "08:00",
      endTime: "10:00",
      stepMinutes: 30,
      durationMinutes: 30,
      now: new Date("2026-12-16T11:15:00.000Z"),
      busy: [
        {
          startAt: new Date("2026-12-16T12:00:00.000Z"),
          endAt: new Date("2026-12-16T12:30:00.000Z"),
        },
      ],
    });

    expect(slots.map((slot) => slot.toISOString())).toEqual([
      "2026-12-16T11:30:00.000Z",
      "2026-12-16T12:30:00.000Z",
    ]);
  });
});
