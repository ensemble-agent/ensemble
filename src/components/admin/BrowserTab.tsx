import { useCallback, useEffect, useState } from 'react';
import { Loader2, MonitorPlay, RefreshCw, Save, Square } from 'lucide-react';
import type { AdminBrowserContainerInfo, SiteSettings } from '../../../shared/types';
import { adminFetchBrowserContainers, adminStopBrowserContainer } from '../../lib/api';
import {
  ADMIN_BADGE,
  ADMIN_BTN,
  ADMIN_CARD,
  ADMIN_INPUT,
  ADMIN_WARNING,
  AdminSwitch,
} from './adminUi';

interface BrowserTabProps {
  settings: SiteSettings;
  onSaveSettings: (patch: Partial<SiteSettings>) => Promise<void>;
}

export function BrowserTab({ settings, onSaveSettings }: BrowserTabProps) {
  const [saving, setSaving] = useState(false);
  const [containers, setContainers] = useState<AdminBrowserContainerInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [idleMin, setIdleMin] = useState(String(settings.browserIdleTimeoutMinutes));
  const [maxGlobal, setMaxGlobal] = useState(String(settings.browserMaxConcurrentGlobal));
  const [maxPerUser, setMaxPerUser] = useState(String(settings.browserMaxConcurrentPerUser));
  const [image, setImage] = useState(settings.browserContainerImage);
  const [memory, setMemory] = useState(settings.browserContainerMemory);
  const [cpus, setCpus] = useState(settings.browserContainerCpus);

  useEffect(() => {
    setIdleMin(String(settings.browserIdleTimeoutMinutes));
    setMaxGlobal(String(settings.browserMaxConcurrentGlobal));
    setMaxPerUser(String(settings.browserMaxConcurrentPerUser));
    setImage(settings.browserContainerImage);
    setMemory(settings.browserContainerMemory);
    setCpus(settings.browserContainerCpus);
  }, [settings]);

  const loadContainers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await adminFetchBrowserContainers();
      setContainers(data.containers ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load browser containers');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadContainers();
  }, [loadContainers]);

  const savePatch = async (patch: Partial<SiteSettings>) => {
    setSaving(true);
    try {
      await onSaveSettings(patch);
    } finally {
      setSaving(false);
    }
  };

  const savePolicies = async () => {
    await savePatch({
      browserIdleTimeoutMinutes: Number(idleMin),
      browserMaxConcurrentGlobal: Number(maxGlobal),
      browserMaxConcurrentPerUser: Number(maxPerUser),
      browserContainerImage: image.trim(),
      browserContainerMemory: memory.trim(),
      browserContainerCpus: cpus.trim(),
    });
  };

  const stopContainer = async (conversationId: string) => {
    try {
      const res = await adminStopBrowserContainer(conversationId);
      setContainers(res.containers ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to stop container');
    }
  };

  return (
    <div className="space-y-4">
      {/* Toggles */}
      <div className={`${ADMIN_CARD} space-y-3`}>
        <div className="flex items-center gap-2">
          <MonitorPlay className="h-4 w-4 text-[var(--cgpt-text-secondary)]" />
          <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
            Per-Chat Playwright Browser
          </h3>
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <AdminSwitch
            checked={settings.browserEnabled}
            onChange={(checked) => void savePatch({ browserEnabled: checked })}
            label="Enable Per-Chat Playwright Browser"
            description="Lazily launch isolated Chromium sidecar containers per chat with live side-panel viewing"
          />
          <AdminSwitch
            checked={settings.browserAllowUnsafeCode}
            onChange={(checked) => void savePatch({ browserAllowUnsafeCode: checked })}
            label="Allow browser_run_code_unsafe Tool"
            description="Lets agents run arbitrary Playwright JavaScript snippets inside the browser container"
          />
        </div>
        <AdminSwitch
          checked={settings.browserAllowPrivateUrls}
          onChange={(checked) => void savePatch({ browserAllowPrivateUrls: checked })}
          label="Allow Private / Local URL Navigation (Egress Override)"
          description="Disable the in-container egress proxy that blocks localhost, RFC1918, and metadata IPs"
        />
        {settings.browserAllowUnsafeCode && (
          <div className={ADMIN_WARNING}>
            Warning: browser_run_code_unsafe allows arbitrary code execution inside the browser
            container. Keep disabled unless explicitly required.
          </div>
        )}
        {settings.browserAllowPrivateUrls && (
          <div className={ADMIN_WARNING}>
            Warning: Browser containers can reach private LAN and host gateway addresses. Only
            enable if you trust all users.
          </div>
        )}
      </div>

      {/* Resource & lifecycle limits */}
      <div className={`${ADMIN_CARD} space-y-3`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
            Lifecycle &amp; Resource Limits
          </h3>
          <button
            type="button"
            disabled={saving}
            onClick={() => void savePolicies()}
            className={ADMIN_BTN.primary}
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            Save Limits
          </button>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
            Idle Timeout (min, 0 = never)
            <input
              type="number"
              min={0}
              max={1440}
              value={idleMin}
              onChange={(e) => setIdleMin(e.target.value)}
              className={`${ADMIN_INPUT} mt-1`}
            />
          </label>
          <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
            Max Concurrent (Global)
            <input
              type="number"
              min={1}
              max={32}
              value={maxGlobal}
              onChange={(e) => setMaxGlobal(e.target.value)}
              className={`${ADMIN_INPUT} mt-1`}
            />
          </label>
          <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
            Max Concurrent / User
            <input
              type="number"
              min={1}
              max={10}
              value={maxPerUser}
              onChange={(e) => setMaxPerUser(e.target.value)}
              className={`${ADMIN_INPUT} mt-1`}
            />
          </label>
          <label className="text-[11px] text-[var(--cgpt-text-secondary)] sm:col-span-2 lg:col-span-1">
            Browser Container Image
            <input
              value={image}
              onChange={(e) => setImage(e.target.value)}
              placeholder="mcr.microsoft.com/playwright/mcp:latest"
              className={`${ADMIN_INPUT} mt-1 font-mono`}
            />
          </label>
          <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
            Memory Limit
            <input
              value={memory}
              onChange={(e) => setMemory(e.target.value)}
              placeholder="1536m"
              className={`${ADMIN_INPUT} mt-1 font-mono`}
            />
          </label>
          <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
            CPU Limit
            <input
              value={cpus}
              onChange={(e) => setCpus(e.target.value)}
              placeholder="1.0"
              className={`${ADMIN_INPUT} mt-1 font-mono`}
            />
          </label>
        </div>
      </div>

      {/* Active containers */}
      <div className={`${ADMIN_CARD} space-y-3`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
              Active Browser Containers
            </h3>
            <span className={ADMIN_BADGE.neutral}>{containers.length}</span>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadContainers()}
            className={ADMIN_BTN.secondary}
          >
            {loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Refresh
          </button>
        </div>
        {error && <div className="text-[11px] text-rose-400">{error}</div>}
        {containers.length === 0 ? (
          <div className="rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-3 text-xs text-[var(--cgpt-text-muted)]">
            No active per-chat browser containers running.
          </div>
        ) : (
          <div className="space-y-2">
            {containers.map((c) => (
              <div
                key={c.conversationId}
                className="flex flex-col gap-2 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-xs font-medium text-[var(--cgpt-text)]">
                      {c.conversationTitle}
                    </span>
                    <span className={c.agentActive ? ADMIN_BADGE.info : ADMIN_BADGE.success}>
                      {c.agentActive ? 'Agent active' : c.status}
                    </span>
                    <span className={ADMIN_BADGE.neutral}>{c.username}</span>
                  </div>
                  <div className="mt-1 truncate font-mono text-[10.5px] text-[var(--cgpt-text-muted)]">
                    {c.url || 'about:blank'} · {c.memoryLimit} / {c.cpuLimit} CPU
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void stopContainer(c.conversationId)}
                  className={ADMIN_BTN.danger}
                >
                  <Square className="h-3 w-3" />
                  Stop
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
