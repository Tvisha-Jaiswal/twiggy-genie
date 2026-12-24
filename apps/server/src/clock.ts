export interface ClockLogger {
  warn: (message: string) => void;
}

export interface ClockInstance {
  now: () => Date;
  getOffsetMs: () => number;
  isOverrideActive: () => boolean;
}

const TEST_NOW_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

export function parseTestNowIst(raw: string): number | null {
  const trimmed = raw.trim();
  const match = TEST_NOW_PATTERN.exec(trimmed);
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);

  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) {
    return null;
  }

  // Validate real calendar date (rejects e.g. 2026-02-30).
  const utcCheck = new Date(Date.UTC(year, month - 1, day, hour, minute, 0, 0));
  if (
    utcCheck.getUTCFullYear() !== year ||
    utcCheck.getUTCMonth() !== month - 1 ||
    utcCheck.getUTCDate() !== day ||
    utcCheck.getUTCHours() !== hour ||
    utcCheck.getUTCMinutes() !== minute
  ) {
    return null;
  }

  return utcCheck.getTime() - IST_OFFSET_MS;
}

function isProductionOrHosted(env: NodeJS.ProcessEnv): boolean {
  return (
    env.NODE_ENV === "production" ||
    Boolean(env.RENDER?.trim()) ||
    Boolean(env.VERCEL?.trim())
  );
}

/**
 * Creates a dev-only clock. When TEST_NOW_IST ("YYYY-MM-DDTHH:mm" in Asia/Kolkata)
 * is set outside production/Render/Vercel, captures a fixed startup offset so time
 * continues advancing normally from the overridden IST moment.
 */
export function createClock(
  env: NodeJS.ProcessEnv = process.env,
  realNow: () => number = Date.now,
  logger: ClockLogger = console,
): ClockInstance {
  const raw = env.TEST_NOW_IST?.trim();
  let offsetMs = 0;
  let active = false;

  if (raw) {
    if (isProductionOrHosted(env)) {
      logger.warn(
        "[clock] WARNING: TEST_NOW_IST was ignored because this environment is production/hosted (NODE_ENV=production, RENDER, or VERCEL is set).",
      );
    } else {
      const targetMs = parseTestNowIst(raw);
      if (targetMs === null) {
        logger.warn(
          `[clock] WARNING: Invalid TEST_NOW_IST value "${raw}" (expected YYYY-MM-DDTHH:mm in Asia/Kolkata). Ignoring override and using real time.`,
        );
      } else {
        offsetMs = targetMs - realNow();
        active = true;
        logger.warn(
          `[clock] *** DEV TEST CLOCK ACTIVE *** TEST_NOW_IST=${raw} (Asia/Kolkata). offsetMs=${offsetMs}. NEVER use this in production.`,
        );
      }
    }
  }

  return {
    now: () => new Date(realNow() + offsetMs),
    getOffsetMs: () => offsetMs,
    isOverrideActive: () => active,
  };
}

const defaultClock = createClock(process.env, Date.now, console);

export function now(): Date {
  return defaultClock.now();
}

export function getClockOffsetMs(): number {
  return defaultClock.getOffsetMs();
}

export function isTestClockActive(): boolean {
  return defaultClock.isOverrideActive();
}
