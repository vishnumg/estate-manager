/** A schedule in the reader's words and time zone. Cron times are in UTC, so an unusual one is shown as it is. */
export function scheduleSays(cron: string, next?: string, locale?: string, timeZone?: string): string {
  const day = /^\d+ \d+ \* \* (\*|\d)$/.exec(cron.trim())?.[1];
  if (!day || !next) return `Schedule ${cron}, in UTC`;
  const at = new Date(next);
  const time = at.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit", timeZone });
  return day === "*" ? `Every day, ${time}` : `Every ${at.toLocaleDateString(locale, { weekday: "long", timeZone })}, ${time}`;
}
