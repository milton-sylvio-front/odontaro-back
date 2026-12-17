export type BoardStatus =
  | "scheduled"
  | "confirmed"
  | "waiting"
  | "called"
  | "in_progress"
  | "completed"
  | "no_show";

const LIVE = new Set<BoardStatus>(["waiting", "called", "in_progress"]);

export function presentationStatus(appointmentStatus: string, ticketStatus: string | null): BoardStatus {
  if (ticketStatus === "called") return "called";
  if (ticketStatus === "in_service" || appointmentStatus === "IN_PROGRESS") return "in_progress";
  if (ticketStatus === "done" || appointmentStatus === "COMPLETED") return "completed";
  if (ticketStatus === "no_show" || appointmentStatus === "NO_SHOW") return "no_show";
  if (ticketStatus === "waiting" || appointmentStatus === "CHECKED_IN") return "waiting";
  if (appointmentStatus === "CONFIRMED") return "confirmed";
  return "scheduled";
}

export function isLive(status: BoardStatus): boolean {
  return LIVE.has(status);
}

export function sortBoard<T extends { status: BoardStatus; arrivedAt: string | null; startsAt: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const liveA = isLive(a.status) ? 0 : 1;
    const liveB = isLive(b.status) ? 0 : 1;
    if (liveA !== liveB) return liveA - liveB;
    return String(a.arrivedAt || a.startsAt).localeCompare(String(b.arrivedAt || b.startsAt));
  });
}
