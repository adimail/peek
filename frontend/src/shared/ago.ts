const days = new Intl.DateTimeFormat("en-GB", {day: "numeric", month: "short", year: "numeric"});
const full = new Intl.DateTimeFormat("en-GB", {dateStyle: "full", timeStyle: "short"});

/** "2 minutes ago" for the past week, then the date. Takes seconds since 1970. */
export function ago(at: number) {
  const s = Date.now() / 1000 - at;
  if (s > 7 * 86400 || s < -60) return days.format(at * 1000);
  if (s < 45) return "just now";
  const [n, unit] = s < 3570 ? [s / 60, "minute"] : s < 84600 ? [s / 3600, "hour"] : [s / 86400, "day"];
  const count = Math.max(1, Math.round(n as number));
  return `${count} ${unit}${count === 1 ? "" : "s"} ago`;
}
export const exactly = (at: number) => full.format(at * 1000);
