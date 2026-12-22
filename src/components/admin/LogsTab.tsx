import { useCallback, useEffect, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import type { LogEntry, LogLevel, SiteSettings } from '../../../shared/types';
import { adminFetchLogs } from '../../lib/api';
import { ThemedSelect } from '../ThemedSelect';
import { AdminSwitch, ADMIN_BTN, ADMIN_CARD, ADMIN_INPUT } from './adminUi';

const LEVEL_OPTIONS: Array<{ value: LogLevel; label: string }> = [
  { value: 'debug', label: 'Debug and above' },
  { value: 'info', label: 'Info and above' },
  { value: 'warn', label: 'Warnings and errors' },
  { value: 'error', label: 'Errors only' },
];

const LEVEL_CLASS: Record<LogLevel, string> = {
  debug: 'text-[var(--cgpt-text-muted)]',
  info: 'text-[var(--cgpt-text-secondary)]',
  warn: 'text-amber-400',
  error: 'text-rose-400',
};

export function LogsTab({
  settings,
  onSaveSettings,
}: {
  settings: SiteSettings;
  onSaveSettings: (patch: Partial<SiteSettings>) => void;
}) {
  const [level, setLevel] = useState<LogLevel>('info');
  const [query, setQuery] = useState('');
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [directory, setDirectory] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retention, setRetention] = useState(String(settings.logRetentionDays));

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await adminFetchLogs({ level, query });
      setEntries(data.entries);
      setDirectory(data.directory);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load logs');
    } finally {
      setLoading(false);
    }
  }, [level, query]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 250);
    return () => window.clearTimeout(timer);
  }, [load]);

  useEffect(() => setRetention(String(settings.logRetentionDays)), [settings.logRetentionDays]);

  return (
    <div className="space-y-4">
      <div className={`${ADMIN_CARD} space-y-3`}>
        <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">Logging Policy</h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
            Recorded Level
            <div className="mt-1">
              <ThemedSelect
                size="sm"
                value={settings.logLevel}
                onChange={(value) => onSaveSettings({ logLevel: value as LogLevel })}
                options={LEVEL_OPTIONS}
              />
            </div>
          </label>
          <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
            Keep Log Files (days)
            <input
              type="number"
              min={1}
              max={365}
              value={retention}
              onChange={(e) => setRetention(e.target.value)}
              onBlur={() => {
                const days = Number(retention);
                if (days >= 1 && days !== settings.logRetentionDays) {
                  onSaveSettings({ logRetentionDays: days });
                }
              }}
              className={`${ADMIN_INPUT} mt-1`}
            />
          </label>
        </div>
        <AdminSwitch
          checked={settings.clientLogReportingEnabled}
          onChange={(checked) => onSaveSettings({ clientLogReportingEnabled: checked })}
          label="Collect Client Errors"
          description="Record errors reported by the web and native apps"
        />
      </div>

      <div className={`${ADMIN_CARD} space-y-3`}>
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search logs..."
            className={`${ADMIN_INPUT} min-w-0 flex-1`}
          />
          <div className="w-48">
            <ThemedSelect
              size="sm"
              value={level}
              onChange={(value) => setLevel(value as LogLevel)}
              options={LEVEL_OPTIONS}
            />
          </div>
          <button type="button" onClick={() => void load()} className={ADMIN_BTN.secondary}>
            {loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Refresh
          </button>
        </div>
        {directory && (
          <div className="break-all font-mono text-[10.5px] text-[var(--cgpt-text-muted)]">
            Files: {directory}
          </div>
        )}
        {error && <div className="text-[11px] text-rose-400">{error}</div>}
        <div className="max-h-[50dvh] divide-y divide-[var(--cgpt-border)]/60 overflow-auto rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] font-mono text-[11px]">
          {entries.length === 0 && !loading && (
            <div className="p-3 text-[var(--cgpt-text-muted)]">No matching entries.</div>
          )}
          {entries.map((entry, index) => (
            <div key={`${entry.ts}-${index}`} className="px-2.5 py-1.5">
              <div className="flex flex-wrap gap-x-2">
                <span className="text-[var(--cgpt-text-muted)]">
                  {new Date(entry.ts).toLocaleString()}
                </span>
                <span className={`font-semibold uppercase ${LEVEL_CLASS[entry.level]}`}>
                  {entry.level}
                </span>
                <span className="text-[var(--cgpt-text-secondary)]">{entry.scope}</span>
              </div>
              <div className="whitespace-pre-wrap break-all text-[var(--cgpt-text)]">{entry.msg}</div>
              {entry.data && (
                <div className="break-all text-[var(--cgpt-text-muted)]">
                  {JSON.stringify(entry.data)}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
