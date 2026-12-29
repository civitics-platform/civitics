/** Minutes a zone is ahead of UTC at an instant (New York: −300 or −240). */
function offsetMinutes(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).formatToParts(new Date(utcMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return (Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute")) - utcMs) / 60_000;
}

/** A US zone's wall-clock time (`day` is YYYY-MM-DD) as a UTC ISO instant, whatever zone the machine is in. */
export function zonedInstant(day: string, hour: number, minute: number, timeZone: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const wall = Date.UTC(y, m - 1, d, hour, minute);
  let utc = wall + 5 * 3_600_000;
  for (let i = 0; i < 2; i++) utc = wall - offsetMinutes(utc, timeZone) * 60_000;
  return new Date(utc).toISOString();
}
