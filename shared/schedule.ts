/** A schedule in the reader's words and time zone. Cron times are in UTC, so an unusual one is shown as it is. */
export function scheduleSays(cron: string, next?: string, locale?: string, timeZone?: string): string {
  const day = /^\d+ \d+ \* \* (\*|\d)$/.exec(cron.trim())?.[1];
  if (!day || !next) return `Schedule ${cron}, in UTC`;
  const at = new Date(next);
  const time = at.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit", timeZone });
  return day === "*" ? `Every day, ${time}` : `Every ${at.toLocaleDateString(locale, { weekday: "long", timeZone })}, ${time}`;
}

/** A day and a time of the week. Without days, it is every day. */
export type Weekly = { days: number[]; time: string };

/** Minutes that local time is ahead of UTC now. */
const ahead = () => -new Date().getTimezoneOffset();
const two = (n: number) => String(n).padStart(2, "0");
const wrap = (n: number, size: number) => ((n % size) + size) % size;

/** The UTC cron line for days and a time of the reader. */
export function toCron({ days, time }: Weekly, offset = ahead()): string {
  const [h = 0, m = 0] = time.split(":").map(Number);
  const at = h * 60 + m - offset;
  const shift = Math.floor(at / 1440);
  const inDay = wrap(at, 1440);
  const list = [...new Set(days.map((d) => wrap(d + shift, 7)))].sort((a, b) => a - b);
  const on = list.length === 0 || list.length === 7 ? "*" : list.join() === "1,2,3,4,5" ? "1-5" : list.join();
  return `${inDay % 60} ${Math.floor(inDay / 60)} * * ${on}`;
}

/** The other way round, or null for a schedule that is not a time on days of the week. */
export function fromCron(cron: string, offset = ahead()): Weekly | null {
  const found = /^(\d{1,2}) (\d{1,2}) \* \* (\*|[0-7](?:[-,][0-7])*)$/.exec(cron.trim());
  if (!found) return null;
  const at = Number(found[2]) * 60 + Number(found[1]) + offset;
  const shift = Math.floor(at / 1440);
  const days = (found[3] as string).split(",").flatMap((part) => {
    if (part === "*") return [];
    const [from = 0, to = from] = part.split("-").map(Number);
    return Array.from({ length: Math.max(to - from + 1, 0) }, (_, i) => from + i);
  });
  const inDay = wrap(at, 1440);
  return { days: [...new Set(days.map((d) => wrap(d + shift, 7)))].sort((a, b) => a - b), time: `${two(Math.floor(inDay / 60))}:${two(inDay % 60)}` };
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export function weeklySays({ days, time }: Weekly, locale?: string): string {
  const [h = 0, m = 0] = time.split(":").map(Number);
  const clock = new Date(2000, 0, 1, h, m).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  const on = days.length === 0 || days.length === 7 ? "Every day" : days.join() === "1,2,3,4,5" ? "Weekdays" : days.map((d) => `${DAYS[d]}s`).join(", ");
  return `${on}, ${clock}`;
}
