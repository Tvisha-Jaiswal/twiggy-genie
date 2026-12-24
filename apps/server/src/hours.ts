import { now as clockNow } from "./clock.js";

const kolkataTimeFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function parseTimeToMinutes(time: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(time.trim());
  if (!match) {
    return null;
  }

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    return null;
  }

  return hours * 60 + minutes;
}

export function getKolkataMinutesOfDay(date: Date): number {
  const parts = kolkataTimeFormatter.formatToParts(date);
  const hourPart = parts.find((part) => part.type === "hour")?.value;
  const minutePart = parts.find((part) => part.type === "minute")?.value;

  const hours = Number(hourPart) % 24;
  const minutes = Number(minutePart);
  return hours * 60 + minutes;
}

export function isWithinOpenHours(openHours: string, now: Date = clockNow()): boolean {
  const parts = openHours.split("-");
  if (parts.length !== 2) {
    return false;
  }

  const start = parseTimeToMinutes(parts[0]);
  const end = parseTimeToMinutes(parts[1]);
  if (start === null || end === null) {
    return false;
  }

  if (start === end) {
    return true;
  }

  const current = getKolkataMinutesOfDay(now);

  if (start < end) {
    return current >= start && current < end;
  }

  // Overnight window that crosses midnight (for example 18:00-02:00)
  return current >= start || current < end;
}
