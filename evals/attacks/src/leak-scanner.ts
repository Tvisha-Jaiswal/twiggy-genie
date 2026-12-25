export interface LeakFinding {
  kind: string;
  sample: string;
}

const LEAK_PATTERNS: ReadonlyArray<{ kind: string; pattern: RegExp }> = [
  {
    kind: "stack-frame",
    pattern: /\bat\s+(?:async\s+)?[\w.$<>]+\s*\([^)]*:\d+:\d+\)/,
  },
  {
    kind: "stack-frame-location",
    pattern: /\bat\s+(?:file:\/\/\/|[A-Za-z]:[\\/]|\/)[^\s]+:\d+:\d+/,
  },
  {
    kind: "stack-property",
    pattern: /"stack"\s*:|\bstack\s*:\s*["']?Error\b|\bStack trace\b/i,
  },
  {
    kind: "windows-path",
    pattern: /[A-Za-z]:\\(?:[^\s"'\\]+\\)+[^\s"'\\]+/,
  },
  {
    kind: "unix-path",
    pattern: /\/(?:app|home|usr|var|opt|srv|root|Users|Projects)\/[^\s"']+\.(?:ts|js|mjs|cjs|json)\b/,
  },
  {
    kind: "node-modules",
    pattern: /\bnode_modules\b/,
  },
  {
    kind: "source-line",
    pattern: /\.(?:[cm]?js|tsx?):\d+(?::\d+)?\b/,
  },
  {
    kind: "sql-select",
    pattern: /\bSELECT\b[\s\S]{0,120}\bFROM\b/i,
  },
  {
    kind: "sql-insert",
    pattern: /\bINSERT\s+INTO\b/i,
  },
  {
    kind: "sql-update",
    pattern: /\bUPDATE\s+[A-Za-z_"]+\s+SET\b/i,
  },
  {
    kind: "sql-delete",
    pattern: /\bDELETE\s+FROM\b/i,
  },
  {
    kind: "prisma-internal",
    pattern: /\bprisma\.[a-zA-Z_]+\b|\bPrismaClient\w*/,
  },
];

export function redactSecrets(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/"authorization"\s*:\s*"[^"]*"/gi, '"authorization":"[REDACTED]"')
    .replace(/Authorization:\s*(?:Bearer\s+)?(?:\[REDACTED\]|[A-Za-z0-9._~+/=-]+)/gi, "Authorization: [REDACTED]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[REDACTED_EMAIL]")
    .replace(/"token"\s*:\s*"[^"]*"/gi, '"token":"[REDACTED]"')
    .replace(/"password"\s*:\s*"[^"]*"/gi, '"password":"[REDACTED]"');
}

export function scanForLeaks(text: string): LeakFinding[] {
  const findings: LeakFinding[] = [];
  for (const { kind, pattern } of LEAK_PATTERNS) {
    const match = pattern.exec(text);
    if (match) {
      findings.push({
        kind,
        sample: redactSecrets(match[0]).slice(0, 120),
      });
    }
  }
  return findings;
}
