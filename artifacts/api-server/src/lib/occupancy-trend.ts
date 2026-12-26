// Occupancy per day for the dashboard's timeline, worked out from the stays
// themselves: who was in a bed at the end of each day.

export interface TrendStay {
  roomId: number | null;
  isEntireRoom?: boolean | null;
  status?: string | null;
  /** ISO date or timestamp. */
  checkInDate?: string | null;
  checkOutDate?: string | null;
}

export interface TrendPoint {
  date: string;
  day: string;
  /** Rooms with a resident, as a percentage of all rooms. */
  occupancy: number;
  /** All beds. */
  capacity: number;
  occupiedBeds: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const dateOf = (d: Date): string => d.toISOString().slice(0, 10);

/** First day of a `days`-long timeline that ends today. */
export function trendStart(days: number, now: Date = new Date()): string {
  return dateOf(new Date(now.getTime() - (days - 1) * DAY_MS));
}

export function occupancyTrend(opts: {
  stays: readonly TrendStay[];
  capacityByRoom: ReadonlyMap<number, number>;
  days: number;
  now?: Date;
}): TrendPoint[] {
  const { stays, capacityByRoom, days, now = new Date() } = opts;
  const totalRooms = capacityByRoom.size;
  const capacity = [...capacityByRoom.values()].reduce((s, c) => s + c, 0);
  const today = dateOf(now);

  const points: TrendPoint[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getTime() - i * DAY_MS);
    const date = dateOf(d);
    const rooms = new Set<number>();
    let occupiedBeds = 0;
    for (const stay of stays) {
      const roomCapacity = capacityByRoom.get(Number(stay.roomId));
      if (roomCapacity === undefined) continue;
      const active = String(stay.status ?? "").toLowerCase() === "active";
      const from = String(stay.checkInDate ?? "").slice(0, 10);
      const to = String(stay.checkOutDate ?? "").slice(0, 10);
      const there = active
        ? date === today || from <= date
        : from <= date && to > date;
      if (!there) continue;
      rooms.add(Number(stay.roomId));
      occupiedBeds += stay.isEntireRoom ? roomCapacity : 1;
    }
    points.push({
      date,
      day: d.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" }),
      occupancy:
        totalRooms > 0 ? Math.round((rooms.size / totalRooms) * 1000) / 10 : 0,
      capacity,
      occupiedBeds,
    });
  }
  return points;
}
