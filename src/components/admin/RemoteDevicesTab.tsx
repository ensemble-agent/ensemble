import { useCallback, useEffect, useState } from 'react';
import { Laptop, Loader2, MonitorSmartphone, RefreshCw, Save, Smartphone } from 'lucide-react';
import {
  DEFAULT_DEVICE_TRANSFER_BYTES,
  DEVICE_TOOL_NAMES,
  MAX_DEVICE_TRANSFER_BYTES,
  MIN_DEVICE_TRANSFER_BYTES,
  type DeviceControlSiteSettings,
  type DevicePlatform,
  type DeviceSummary,
} from '../../../shared/device-protocol';

const BYTES_PER_MB = 1024 * 1024;
const MIN_TRANSFER_MB = MIN_DEVICE_TRANSFER_BYTES / BYTES_PER_MB;
const MAX_TRANSFER_MB = MAX_DEVICE_TRANSFER_BYTES / BYTES_PER_MB;
const DEFAULT_TRANSFER_MB = DEFAULT_DEVICE_TRANSFER_BYTES / BYTES_PER_MB;

function bytesToMbInput(bytes: number | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) {
    return String(DEFAULT_TRANSFER_MB);
  }
  return String(Math.round(bytes / BYTES_PER_MB));
}
import type { SiteSettings } from '../../../shared/types';
import { notifySaved } from '../../lib/toast';
import {
  ADMIN_BADGE,
  ADMIN_BTN,
  ADMIN_CARD,
  ADMIN_INPUT,
  AdminCheckbox,
  AdminSwitch,
  SpringCollapse,
} from './adminUi';

interface AdminUserDevicesGroup {
  userId: string;
  username: string;
  email: string;
  devices: DeviceSummary[];
}

interface AdminDevicesResponse {
  settings: DeviceControlSiteSettings;
  userDevices: AdminUserDevicesGroup[];
}

interface RemoteDevicesTabProps {
  settings: SiteSettings | null;
  onReloadSettings: () => Promise<void>;
}

function PlatformIcon({ platform }: { platform: DevicePlatform }) {
  if (platform === 'android') {
    return <Smartphone className="h-3.5 w-3.5 text-[var(--cgpt-text-secondary)]" />;
  }
  return <Laptop className="h-3.5 w-3.5 text-[var(--cgpt-text-secondary)]" />;
}

export function RemoteDevicesTab({ settings, onReloadSettings }: RemoteDevicesTabProps) {
  const [userDevices, setUserDevices] = useState<AdminUserDevicesGroup[]>([]);
  const [loadingDevices, setLoadingDevices] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [enabled, setEnabled] = useState(settings?.deviceControlEnabled ?? true);
  const [timeoutInput, setTimeoutInput] = useState(String(settings?.deviceToolTimeoutMs ?? 120000));
  const [allowAllTools, setAllowAllTools] = useState((settings?.deviceAllowedTools ?? null) === null);
  const [selectedTools, setSelectedTools] = useState<string[]>(
    settings?.deviceAllowedTools ?? [...DEVICE_TOOL_NAMES]
  );
  const [maxUploadMbInput, setMaxUploadMbInput] = useState(String(DEFAULT_TRANSFER_MB));
  const [maxDownloadMbInput, setMaxDownloadMbInput] = useState(String(DEFAULT_TRANSFER_MB));

  useEffect(() => {
    if (!settings) return;
    setEnabled(settings.deviceControlEnabled);
    setTimeoutInput(String(settings.deviceToolTimeoutMs));
    setAllowAllTools(settings.deviceAllowedTools === null);
    setSelectedTools(settings.deviceAllowedTools ?? [...DEVICE_TOOL_NAMES]);
  }, [settings]);

  const loadDevices = useCallback(async () => {
    setLoadingDevices(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/devices', { credentials: 'include' });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Failed to load devices (${res.status})`);
      }
      const data = (await res.json()) as AdminDevicesResponse;
      setUserDevices(Array.isArray(data.userDevices) ? data.userDevices : []);
      if (data.settings) {
        setEnabled(data.settings.enabled);
        setTimeoutInput(String(data.settings.toolTimeoutMs));
        setAllowAllTools(data.settings.allowedTools === null);
        setSelectedTools(data.settings.allowedTools ?? [...DEVICE_TOOL_NAMES]);
        setMaxUploadMbInput(bytesToMbInput(data.settings.maxTransferUploadBytes));
        setMaxDownloadMbInput(bytesToMbInput(data.settings.maxTransferDownloadBytes));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load remote devices');
    } finally {
      setLoadingDevices(false);
    }
  }, []);

  useEffect(() => {
    void loadDevices();
  }, [loadDevices]);

  const saveDeviceSettings = async (patch: {
    enabled?: boolean;
    toolTimeoutMs?: number;
    allowedTools?: string[] | null;
    maxTransferUploadBytes?: number;
    maxTransferDownloadBytes?: number;
  }) => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/devices/settings', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `Failed to save device settings (${res.status})`);
      }
      const data = (await res.json()) as { settings: DeviceControlSiteSettings };
      if (data.settings) {
        setEnabled(data.settings.enabled);
        setTimeoutInput(String(data.settings.toolTimeoutMs));
        setAllowAllTools(data.settings.allowedTools === null);
        setSelectedTools(data.settings.allowedTools ?? [...DEVICE_TOOL_NAMES]);
        setMaxUploadMbInput(bytesToMbInput(data.settings.maxTransferUploadBytes));
        setMaxDownloadMbInput(bytesToMbInput(data.settings.maxTransferDownloadBytes));
      }
      await onReloadSettings();
      notifySaved('Remote device settings saved');
    } catch (err) {
      setEnabled(settings?.deviceControlEnabled ?? true);
      setAllowAllTools((settings?.deviceAllowedTools ?? null) === null);
      setError(err instanceof Error ? err.message : 'Failed to save remote device settings');
    } finally {
      setSaving(false);
    }
  };

  const toggleTool = (toolName: string) => {
    setSelectedTools((prev) =>
      prev.includes(toolName) ? prev.filter((t) => t !== toolName) : [...prev, toolName]
    );
  };

  const totalOnlineDevices = userDevices.reduce((sum, group) => sum + group.devices.length, 0);

  return (
    <div className="space-y-4">
      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-400">
          {error}
        </div>
      )}

      <div className={`${ADMIN_CARD} space-y-3`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
              Remote Devices Policy
            </h3>
            <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
              Control site-wide remote device bridge access, per-tool timeouts, and allowed tool capabilities.
            </p>
          </div>
          <span className={enabled ? ADMIN_BADGE.success : ADMIN_BADGE.neutral}>
            {enabled ? 'Enabled' : 'Disabled'}
          </span>
        </div>

        <AdminSwitch
          checked={enabled}
          disabled={saving}
          onChange={(checked) => {
            setEnabled(checked);
            void saveDeviceSettings({ enabled: checked });
          }}
          label="Enable Remote Device Control"
          description="Allow signed-in native clients to register devices and expose tools to attached conversations"
        />

        <div className="flex flex-wrap items-end justify-between gap-3 pt-1">
          <label className="w-64 max-w-full text-[11px] text-[var(--cgpt-text-secondary)]">
            Tool Execution Timeout (ms, 1,000–900,000)
            <input
              type="number"
              min={1000}
              max={900000}
              step={1000}
              value={timeoutInput}
              onChange={(e) => setTimeoutInput(e.target.value)}
              className={`${ADMIN_INPUT} mt-1 font-mono`}
            />
          </label>
          <button
            type="button"
            disabled={saving}
            onClick={() => {
              const trimmed = timeoutInput.trim();
              const parsed = trimmed.length > 0 ? Number(trimmed) : Number.NaN;
              const clamped = Number.isFinite(parsed)
                ? Math.max(1000, Math.min(900_000, Math.round(parsed)))
                : (settings?.deviceToolTimeoutMs ?? 120_000);
              void saveDeviceSettings({ toolTimeoutMs: clamped });
            }}
            className={ADMIN_BTN.primary}
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            Save Timeout
          </button>
        </div>

        <div className="space-y-2.5 border-t border-[var(--cgpt-border)] pt-3">
          <div>
            <h4 className="text-[11px] font-semibold text-[var(--cgpt-text)]">
              File Transfer Size Limits
            </h4>
            <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
              Enforced server-side during streaming for both single files and directory tar archives (1–2048 MB).
            </p>
          </div>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-wrap items-end gap-3">
              <label className="w-56 max-w-full text-[11px] text-[var(--cgpt-text-secondary)]">
                Max Upload (Device → Server, MB)
                <input
                  type="number"
                  min={MIN_TRANSFER_MB}
                  max={MAX_TRANSFER_MB}
                  step={1}
                  value={maxUploadMbInput}
                  onChange={(e) => setMaxUploadMbInput(e.target.value)}
                  className={`${ADMIN_INPUT} mt-1 font-mono`}
                />
              </label>
              <label className="w-56 max-w-full text-[11px] text-[var(--cgpt-text-secondary)]">
                Max Download (Server → Device, MB)
                <input
                  type="number"
                  min={MIN_TRANSFER_MB}
                  max={MAX_TRANSFER_MB}
                  step={1}
                  value={maxDownloadMbInput}
                  onChange={(e) => setMaxDownloadMbInput(e.target.value)}
                  className={`${ADMIN_INPUT} mt-1 font-mono`}
                />
              </label>
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                const uploadMb = Number(maxUploadMbInput.trim());
                const downloadMb = Number(maxDownloadMbInput.trim());
                if (
                  !Number.isInteger(uploadMb) ||
                  uploadMb < MIN_TRANSFER_MB ||
                  uploadMb > MAX_TRANSFER_MB
                ) {
                  setError(`Max upload size must be a whole number between ${MIN_TRANSFER_MB} and ${MAX_TRANSFER_MB} MB.`);
                  return;
                }
                if (
                  !Number.isInteger(downloadMb) ||
                  downloadMb < MIN_TRANSFER_MB ||
                  downloadMb > MAX_TRANSFER_MB
                ) {
                  setError(`Max download size must be a whole number between ${MIN_TRANSFER_MB} and ${MAX_TRANSFER_MB} MB.`);
                  return;
                }
                void saveDeviceSettings({
                  maxTransferUploadBytes: uploadMb * BYTES_PER_MB,
                  maxTransferDownloadBytes: downloadMb * BYTES_PER_MB,
                });
              }}
              className={ADMIN_BTN.primary}
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              Save Limits
            </button>
          </div>
        </div>

        <div className="space-y-2.5 border-t border-[var(--cgpt-border)] pt-3">
          <AdminSwitch
            checked={allowAllTools}
            disabled={saving}
            onChange={(checked) => {
              setAllowAllTools(checked);
              if (checked) {
                void saveDeviceSettings({ allowedTools: null });
              } else {
                const nextList = selectedTools.length > 0 ? selectedTools : [...DEVICE_TOOL_NAMES];
                setSelectedTools(nextList);
                void saveDeviceSettings({ allowedTools: nextList });
              }
            }}
            label="Allow All Device Tools"
            description="When off, restrict models and devices to an explicit allowlist of canonical device tools"
          />

          <SpringCollapse open={!allowAllTools} itemKey="device-allowed-tools">
            <div className="space-y-3 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/60 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                  Allowed Tools ({selectedTools.length} / {DEVICE_TOOL_NAMES.length})
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => setSelectedTools([...DEVICE_TOOL_NAMES])}
                    className={ADMIN_BTN.secondary}
                  >
                    Select All
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => setSelectedTools([])}
                    className={ADMIN_BTN.secondary}
                  >
                    Clear All
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void saveDeviceSettings({ allowedTools: selectedTools })}
                    className={ADMIN_BTN.primary}
                  >
                    <Save className="h-3.5 w-3.5" />
                    Save Allowed Tools
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {DEVICE_TOOL_NAMES.map((toolName) => {
                  const checked = selectedTools.includes(toolName);
                  return (
                    <div
                      key={toolName}
                      onClick={() => {
                        if (!saving) toggleTool(toolName);
                      }}
                      className="flex h-8 cursor-pointer items-center gap-2 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 text-left text-xs transition hover:bg-[var(--cgpt-surface)]/70"
                    >
                      <AdminCheckbox
                        checked={checked}
                        onChange={() => {
                          if (!saving) toggleTool(toolName);
                        }}
                        ariaLabel={`Allow ${toolName}`}
                      />
                      <span className="truncate font-mono text-[11px] text-[var(--cgpt-text)]">
                        {toolName}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </SpringCollapse>
        </div>
      </div>

      <div className={`${ADMIN_CARD} space-y-3`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <MonitorSmartphone className="h-4 w-4 text-[var(--cgpt-text-secondary)]" />
            <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
              Online Remote Devices ({totalOnlineDevices})
            </h3>
          </div>
          <button
            type="button"
            disabled={loadingDevices}
            onClick={() => void loadDevices()}
            className={ADMIN_BTN.secondary}
          >
            {loadingDevices ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Refresh
          </button>
        </div>

        {userDevices.length === 0 ? (
          <p className="text-xs text-[var(--cgpt-text-muted)]">
            No remote devices are currently online.
          </p>
        ) : (
          <div className="space-y-3">
            {userDevices.map((group) => (
              <div
                key={group.userId}
                className="space-y-2 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-xs font-semibold text-[var(--cgpt-text)]">
                      {group.username}
                    </span>
                    {group.email && (
                      <span className="truncate text-[11px] text-[var(--cgpt-text-muted)]">
                        {group.email}
                      </span>
                    )}
                  </div>
                  <span className={`${ADMIN_BADGE.neutral} font-mono`}>
                    {group.devices.length} online
                  </span>
                </div>

                <div className="space-y-1.5">
                  {group.devices.map((device) => (
                    <div
                      key={device.deviceId}
                      className="flex flex-col gap-1.5 rounded-lg border border-[var(--cgpt-border)]/80 bg-[var(--cgpt-surface)]/20 px-3 py-2 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <PlatformIcon platform={device.platform} />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-[var(--cgpt-text)]">
                            <span className="truncate">{device.name}</span>
                            <span className={`${ADMIN_BADGE.neutral} uppercase`}>
                              {device.platform}
                            </span>
                            <span className={ADMIN_BADGE.success}>Online</span>
                          </div>
                          <div className="truncate font-mono text-[10.5px] text-[var(--cgpt-text-muted)]">
                            {device.deviceId}
                          </div>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={ADMIN_BADGE.info}>
                          {device.attachedConversationIds.length} attached{' '}
                          {device.attachedConversationIds.length === 1 ? 'chat' : 'chats'}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
