const TIME_ZONE = "America/Sao_Paulo";

const wallClock = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIME_ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

/** A moment as São Paulo time, in the `datetime-local` input's format: 2026-12-20T18:30. */
export function toDeadlineInput(date: Date): string {
  const parts = Object.fromEntries(wallClock.formatToParts(date).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** The input has no time zone, so what's typed is read as São Paulo time. Null if it isn't a real moment. */
export function parseDeadlineInput(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number);

  const typedAsUtc = Date.UTC(year, month - 1, day, hour, minute);
  const shownAsUtc = Date.parse(`${toDeadlineInput(new Date(typedAsUtc))}:00Z`);
  const date = new Date(typedAsUtc + (typedAsUtc - shownAsUtc));

  // Date.UTC rolls over: February 30 comes back as a different day, and that's how it's caught.
  return toDeadlineInput(date) === value ? date : null;
}
