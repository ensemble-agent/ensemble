import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { format } from 'node:util';
import type { LogEntry, LogLevel } from '../shared/types.js';
import { DATA_DIR, getSiteSettings } from './db.js';

export const LOG_DIR = resolve(DATA_DIR, 'logs');

const RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const FILE_PATTERN = /^ensemble-(\d{4}-\d{2}-\d{2})\.log$/;

const stdout = console.log.bind(console);
const stderr = console.error.bind(console);
let lastSweepDay = '';

export function redactSecrets(text: string): string {
  return text
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [redacted]')
    .replace(/\b(sk|rk|ghp|gho|ghu|ghs|github_pat|xox[abp]|AIza)[-_A-Za-z0-9]{8,}/g, '[redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[redacted]')
    .replace(
      /((?:token|api[_-]?key|secret|password|passwd|authorization|cookie)["']?\s*[=:]\s*["']?)[^\s"'&,;}]+/gi,
      '$1[redacted]'
    )
    .replace(/(\/\/[^/\s:@]+:)[^/\s@]+@/g, '$1[redacted]@');
}

function sweepOldFiles(today: string, retentionDays: number): void {
  if (today === lastSweepDay) return;
  lastSweepDay = today;
  const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString().slice(0, 10);
  for (const name of readdirSync(LOG_DIR)) {
    const day = FILE_PATTERN.exec(name)?.[1];
    if (day && day < cutoff) rmSync(resolve(LOG_DIR, name), { force: true });
  }
}

export function log(level: LogLevel, scope: string, msg: string, data?: Record<string, unknown>): void {
  try {
    const settings = getSiteSettings();
    if (RANK[level] < RANK[settings.logLevel]) return;
    const entry: LogEntry = {
      ts: new Date().toISOString(),
      level,
      scope,
      msg: redactSecrets(msg).slice(0, 4000),
    };
    if (data) entry.data = JSON.parse(redactSecrets(JSON.stringify(data)).slice(0, 8000));
    write(entry, settings.logRetentionDays);
  } catch {
    // A redaction cut can leave invalid JSON; keep the message without its data.
    if (data) log(level, scope, msg);
  }
}

function write(entry: LogEntry, retentionDays: number): void {
  const line = JSON.stringify(entry);
  (entry.level === 'error' || entry.level === 'warn' ? stderr : stdout)(line);
  try {
    mkdirSync(LOG_DIR, { recursive: true, mode: 0o700 });
    const day = entry.ts.slice(0, 10);
    sweepOldFiles(day, retentionDays);
    const file = resolve(LOG_DIR, `ensemble-${day}.log`);
    let size = 0;
    try {
      size = statSync(file).size;
    } catch {
      // first entry of the day
    }
    if (size < MAX_FILE_BYTES) appendFileSync(file, `${line}\n`, { mode: 0o600 });
  } catch {
    // Logging must never take the server down (read-only or full disk).
  }
}

export function readRecentLogs(opts: { level?: LogLevel; query?: string; limit?: number }): LogEntry[] {
  const limit = Math.min(1000, Math.max(1, opts.limit ?? 200));
  const minRank = RANK[opts.level ?? 'debug'] ?? RANK.debug;
  const query = opts.query?.trim().toLowerCase();
  const out: LogEntry[] = [];
  let files: string[];
  try {
    files = readdirSync(LOG_DIR).filter((f) => FILE_PATTERN.test(f)).sort().reverse();
  } catch {
    return out;
  }
  for (const file of files) {
    const lines = readFileSync(resolve(LOG_DIR, file), 'utf8').split('\n');
    for (let i = lines.length - 1; i >= 0 && out.length < limit; i -= 1) {
      if (!lines[i] || (query && !lines[i].toLowerCase().includes(query))) continue;
      try {
        const entry = JSON.parse(lines[i]) as LogEntry;
        if (RANK[entry.level] >= minRank) out.push(entry);
      } catch {
        // skip partially written lines
      }
    }
    if (out.length >= limit) break;
  }
  return out;
}

/** Routes existing console.warn/error calls and fatal errors into the central log. */
export function installProcessLogging(): void {
  console.warn = (...args: unknown[]) => log('warn', 'server', format(...args));
  console.error = (...args: unknown[]) => log('error', 'server', format(...args));
  process.on('uncaughtExceptionMonitor', (err) => {
    log('error', 'process', `Uncaught exception: ${err?.stack ?? String(err)}`);
  });
}
