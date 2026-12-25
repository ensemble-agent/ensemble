import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Globe,
  KeyRound,
  Loader2,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Save,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  McpCredentialField,
  McpServerAuthMode,
  McpServerConfig,
  McpServerTransport,
  ModelAccessScope,
} from '../../../shared/types';
import {
  adminDeleteMcpServer,
  adminSaveMcpServer,
  adminTestMcpServer,
} from '../../lib/api';
import { notifySaved } from '../../lib/toast';
import { ThemedSelect } from '../ThemedSelect';
import {
  ADMIN_BADGE,
  ADMIN_BTN,
  ADMIN_CARD,
  ADMIN_INPUT,
  ADMIN_TEXTAREA,
  AdminSwitch,
  MODEL_ACCESS_OPTIONS,
  SpringCollapse,
} from './adminUi';

interface McpServersTabProps {
  servers: McpServerConfig[];
  onReload: () => Promise<void>;
  onConfirm: (opts: {
    title: string;
    description: string;
    label: string;
    run: () => Promise<void>;
  }) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

const AUTH_MODE_OPTIONS: Array<{ value: McpServerAuthMode; label: string; description: string }> = [
  { value: 'none', label: 'No Auth', description: 'Public or network-local server with no credentials' },
  {
    value: 'pre_authenticated',
    label: 'Pre-Authenticated (Shared)',
    description: 'Admin supplies credentials once for all permitted users (e.g. Playwright)',
  },
  {
    value: 'user_credentials',
    label: 'User Credentials (Per-User)',
    description: 'Each user clicks Setup and supplies their own token/key/headers',
  },
  {
    value: 'user_oauth',
    label: 'User OAuth (Per-User Sign-In)',
    description: 'Each user signs in via OAuth 2.0 + PKCE (auto-discovery or custom endpoints)',
  },
];

const TRANSPORT_OPTIONS: Array<{ value: McpServerTransport; label: string }> = [
  { value: 'http', label: 'Streamable HTTP' },
  { value: 'sse', label: 'SSE / HTTP' },
  { value: 'stdio', label: 'Stdio Command (Local)' },
];

export function McpServersTab({ servers, onReload, onConfirm, onDirtyChange }: McpServersTabProps) {
  const [editingId, setEditingId] = useState<string | 'new' | null>(null);

  useEffect(() => {
    onDirtyChange?.(Boolean(editingId));
    return () => onDirtyChange?.(false);
  }, [editingId, onDirtyChange]);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [testNote, setTestNote] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Form fields
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [transport, setTransport] = useState<McpServerTransport>('http');
  const [url, setUrl] = useState('');
  const [command, setCommand] = useState('');
  const [argsText, setArgsText] = useState('');
  const [headersJson, setHeadersJson] = useState('');
  const [envText, setEnvText] = useState('');
  const [authMode, setAuthMode] = useState<McpServerAuthMode>('none');
  const [accessScope, setAccessScope] = useState<ModelAccessScope>('all');
  const [enabled, setEnabled] = useState(true);
  const [defaultEnabled, setDefaultEnabled] = useState(true);
  const [publishedToMarketplace, setPublishedToMarketplace] = useState(true);

  // Pre-auth fields
  const [sharedBearer, setSharedBearer] = useState('');
  const [sharedApiKey, setSharedApiKey] = useState('');
  const [sharedHeaderName, setSharedHeaderName] = useState('X-API-Key');
  const [sharedEnvText, setSharedEnvText] = useState('');

  // User credential fields
  const [credFields, setCredFields] = useState<McpCredentialField[]>([
    {
      key: 'bearerToken',
      label: 'API Key / Bearer Token',
      target: 'bearer',
      secret: true,
      placeholder: 'Paste your token',
      required: true,
    },
  ]);

  // User OAuth fields
  const [oauthAutoDiscover, setOauthAutoDiscover] = useState(true);
  const [oauthAuthUrl, setOauthAuthUrl] = useState('');
  const [oauthTokenUrl, setOauthTokenUrl] = useState('');
  const [oauthClientId, setOauthClientId] = useState('');
  const [oauthClientSecret, setOauthClientSecret] = useState('');
  const [oauthScopes, setOauthScopes] = useState('');
  const [oauthUsePkce, setOauthUsePkce] = useState(true);

  const loadForm = (srv?: McpServerConfig | null) => {
    setName(srv?.name ?? '');
    setDescription(srv?.description ?? '');
    setTransport(srv?.transport ?? 'http');
    setUrl(srv?.url ?? '');
    setCommand(srv?.command ?? '');
    setArgsText((srv?.args ?? []).join(' '));
    setHeadersJson(
      srv?.headers && Object.keys(srv.headers).length > 0 ? JSON.stringify(srv.headers, null, 2) : ''
    );
    setEnvText(
      srv?.env
        ? Object.entries(srv.env)
            .map(([k, v]) => `${k}=${v}`)
            .join('\n')
        : ''
    );
    setAuthMode(srv?.authMode ?? 'none');
    setAccessScope(srv?.accessScope ?? 'all');
    setEnabled(srv?.enabled ?? true);
    setDefaultEnabled(srv?.defaultEnabled ?? true);
    setPublishedToMarketplace(srv?.publishedToMarketplace ?? true);
    setSharedBearer('');
    setSharedApiKey('');
    setSharedHeaderName(srv?.sharedSecret?.headerName || 'X-API-Key');
    setSharedEnvText('');
    setCredFields(
      srv?.credentialFields && srv.credentialFields.length > 0
        ? srv.credentialFields
        : [
            {
              key: 'bearerToken',
              label: 'API Key / Bearer Token',
              target: 'bearer',
              secret: true,
              placeholder: 'Paste your token',
              required: true,
            },
          ]
    );
    setOauthAutoDiscover(srv?.oauthConfig?.autoDiscover !== false);
    setOauthAuthUrl(srv?.oauthConfig?.authorizationUrl ?? '');
    setOauthTokenUrl(srv?.oauthConfig?.tokenUrl ?? '');
    setOauthClientId(srv?.oauthConfig?.clientId ?? '');
    setOauthClientSecret('');
    setOauthScopes(srv?.oauthConfig?.scopes ?? '');
    setOauthUsePkce(srv?.oauthConfig?.usePkce !== false);
  };

  const applyPlaywrightPreset = () => {
    setEditingId('new');
    setName('Playwright Browser');
    setDescription('Headless browser automation via external or internal Playwright MCP HTTP server');
    setTransport('http');
    setUrl('http://playwright-mcp:8931/mcp');
    setCommand('');
    setArgsText('');
    setAuthMode('none');
    setAccessScope('all');
    setEnabled(true);
    setDefaultEnabled(true);
    setPublishedToMarketplace(true);
    setSharedBearer('');
    setSharedApiKey('');
    setSharedEnvText('');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    if (transport !== 'stdio' && !url.trim()) {
      setTestNote('MCP Endpoint URL is required for HTTP/SSE servers.');
      return;
    }
    setSaving(true);
    setTestNote(null);
    try {
      let parsedHeaders: Record<string, string> = {};
      if (headersJson.trim()) {
        try {
          parsedHeaders = JSON.parse(headersJson) as Record<string, string>;
        } catch {
          setTestNote('Invalid Headers JSON format.');
          setSaving(false);
          return;
        }
      }
      const parseEnvLines = (txt: string) => {
        const out: Record<string, string> = {};
        for (const line of txt.split('\n')) {
          const eq = line.indexOf('=');
          if (eq > 0) out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
        }
        return out;
      };

      const envObj = parseEnvLines(envText);
      const sharedEnvObj = parseEnvLines(sharedEnvText);

      const saved = await adminSaveMcpServer({
        id: editingId && editingId !== 'new' ? editingId : undefined,
        name: name.trim(),
        description: description.trim(),
        transport,
        url: transport !== 'stdio' ? url.trim() : null,
        command: transport === 'stdio' ? command.trim() : null,
        args: transport === 'stdio' ? argsText.split(/\s+/).filter(Boolean) : [],
        headers: parsedHeaders,
        env: envObj,
        authMode,
        credentialFields: authMode === 'user_credentials' ? credFields : [],
        sharedSecret:
          authMode === 'pre_authenticated'
            ? {
                ...(sharedBearer.trim() ? { bearerToken: sharedBearer.trim() } : {}),
                ...(sharedApiKey.trim()
                  ? { apiKey: sharedApiKey.trim(), headerName: sharedHeaderName.trim() || 'X-API-Key' }
                  : {}),
                ...(Object.keys(sharedEnvObj).length > 0 ? { env: sharedEnvObj } : {}),
              }
            : null,
        oauthConfig:
          authMode === 'user_oauth'
            ? {
                autoDiscover: oauthAutoDiscover,
                authorizationUrl: oauthAuthUrl.trim() || undefined,
                tokenUrl: oauthTokenUrl.trim() || undefined,
                clientId: oauthClientId.trim() || undefined,
                ...(oauthClientSecret.trim() ? { clientSecret: oauthClientSecret.trim() } : {}),
                scopes: oauthScopes.trim() || undefined,
                usePkce: oauthUsePkce,
              }
            : null,
        accessScope,
        enabled,
        defaultEnabled,
        publishedToMarketplace,
      });

      setEditingId(null);
      await onReload();
      notifySaved(`MCP server "${saved.name}" saved`);
    } catch (err) {
      setTestNote(err instanceof Error ? err.message : 'Failed to save MCP server');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (srv: McpServerConfig, nextEnabled: boolean) => {
    setTogglingId(srv.id);
    setTestNote(null);
    try {
      await adminSaveMcpServer({ id: srv.id, name: srv.name, enabled: nextEnabled });
      await onReload();
      notifySaved(`${srv.name} ${nextEnabled ? 'enabled' : 'disabled'}`);
    } catch (err) {
      setTestNote(err instanceof Error ? err.message : 'Failed to update MCP server');
    } finally {
      setTogglingId(null);
    }
  };

  const handleTest = async (srv: McpServerConfig) => {
    setTestingId(srv.id);
    setTestNote(null);
    try {
      const res = await adminTestMcpServer(srv.id);
      await onReload();
      if (res.ok) {
        setTestNote(`Connected to "${srv.name}": ${res.tools.length} tools discovered.`);
      } else {
        setTestNote(res.error || `Connection test failed for "${srv.name}".`);
      }
    } catch (err) {
      setTestNote(err instanceof Error ? err.message : 'Probe failed');
    } finally {
      setTestingId(null);
    }
  };

  const callbackUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/mcp/oauth/callback`
      : '/api/mcp/oauth/callback';

  return (
    <div className="space-y-4">
      <div className={`${ADMIN_CARD} flex flex-wrap items-center justify-between gap-3`}>
        <div>
          <h3 className="text-xs font-semibold text-[var(--cgpt-text)]">
            Custom MCP Servers ({servers.length})
          </h3>
          <p className="mt-0.5 text-[11px] text-[var(--cgpt-text-muted)]">
            Connect external or internal HTTP/SSE MCP servers (such as Playwright) with no-auth, shared pre-auth, per-user credentials, or OAuth 2.0.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={applyPlaywrightPreset} className={ADMIN_BTN.secondary}>
            <Globe className="h-3.5 w-3.5" />
            Playwright Preset
          </button>
          <button
            type="button"
            onClick={() => {
              if (editingId === 'new') setEditingId(null);
              else {
                loadForm(null);
                setEditingId('new');
              }
            }}
            className={ADMIN_BTN.primary}
          >
            <Plus className="h-3.5 w-3.5" />
            Add MCP Server
          </button>
        </div>
      </div>

      {testNote && (
        <div className="rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/50 px-3 py-2 text-xs text-[var(--cgpt-text)]">
          {testNote}
        </div>
      )}

      <SpringCollapse open={Boolean(editingId)} itemKey={editingId ?? undefined}>
        <form onSubmit={handleSave} className={`${ADMIN_CARD} space-y-4`}>
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold text-[var(--cgpt-text)]">
              {editingId === 'new' ? 'New Custom MCP Server' : `Edit MCP Server: ${name}`}
            </h4>
            <button
              type="button"
              onClick={() => setEditingId(null)}
              className={ADMIN_BTN.icon}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
              Server Name
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Playwright, GitHub, Linear"
                className={`${ADMIN_INPUT} mt-1`}
              />
            </label>

            <div className="text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
              <div className="mb-1">Transport</div>
              <ThemedSelect<McpServerTransport>
                size="sm"
                value={transport}
                onChange={setTransport}
                options={TRANSPORT_OPTIONS}
              />
            </div>

            <div className="text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
              <div className="mb-1">Visibility</div>
              <ThemedSelect<ModelAccessScope>
                size="sm"
                value={accessScope}
                onChange={setAccessScope}
                options={MODEL_ACCESS_OPTIONS}
              />
            </div>

            <label className="text-[11px] font-medium text-[var(--cgpt-text-secondary)] sm:col-span-2 lg:col-span-3">
              Description
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Short description for users and admins"
                className={`${ADMIN_INPUT} mt-1`}
              />
            </label>

            {transport !== 'stdio' ? (
              <label className="text-[11px] font-medium text-[var(--cgpt-text-secondary)] sm:col-span-2 lg:col-span-3">
                MCP Endpoint URL (External HTTPS/HTTP or Internal HTTP)
                <input
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://mcp.example.com/mcp or http://playwright-mcp:8931/mcp or http://host.docker.internal:8931/mcp"
                  className={`${ADMIN_INPUT} mt-1 font-mono`}
                />
              </label>
            ) : (
              <>
                <label className="text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                  Command
                  <input
                    value={command}
                    onChange={(e) => setCommand(e.target.value)}
                    placeholder="npx"
                    className={`${ADMIN_INPUT} mt-1 font-mono`}
                  />
                </label>
                <label className="text-[11px] font-medium text-[var(--cgpt-text-secondary)] sm:col-span-2">
                  Arguments (space-separated)
                  <input
                    value={argsText}
                    onChange={(e) => setArgsText(e.target.value)}
                    placeholder="-y @playwright/mcp@latest --headless"
                    className={`${ADMIN_INPUT} mt-1 font-mono`}
                  />
                </label>
              </>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
              <div className="mb-1">Authentication Mode</div>
              <ThemedSelect<McpServerAuthMode>
                size="sm"
                value={authMode}
                onChange={setAuthMode}
                options={AUTH_MODE_OPTIONS}
              />
            </div>
            <div className="flex flex-col justify-end gap-2">
              <AdminSwitch
                checked={defaultEnabled}
                onChange={setDefaultEnabled}
                label="Enabled by Default in Chats"
                description="Automatically attach when authenticated"
              />
            </div>
          </div>

          <SpringCollapse open={authMode === 'pre_authenticated'} itemKey="pre_authenticated">
            <div className="space-y-3 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/50 p-3">
              <div className="text-[11px] font-semibold text-[var(--cgpt-text)]">
                Shared Pre-Authenticated Secrets (encrypted at rest)
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                  Shared Bearer Token
                  <input
                    type="password"
                    autoComplete="new-password"
                    data-lpignore="true"
                    data-1p-ignore="true"
                    value={sharedBearer}
                    onChange={(e) => setSharedBearer(e.target.value)}
                    placeholder="Leave blank to keep existing"
                    className={`${ADMIN_INPUT} mt-1 font-mono`}
                  />
                </label>
                <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                  API Key Header Name
                  <input
                    value={sharedHeaderName}
                    onChange={(e) => setSharedHeaderName(e.target.value)}
                    placeholder="X-API-Key"
                    className={`${ADMIN_INPUT} mt-1 font-mono`}
                  />
                </label>
                <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                  Shared API Key Value
                  <input
                    type="password"
                    autoComplete="new-password"
                    data-lpignore="true"
                    data-1p-ignore="true"
                    value={sharedApiKey}
                    onChange={(e) => setSharedApiKey(e.target.value)}
                    placeholder="Leave blank to keep existing"
                    className={`${ADMIN_INPUT} mt-1 font-mono`}
                  />
                </label>
              </div>
              {transport === 'stdio' && (
                <label className="block text-[11px] text-[var(--cgpt-text-secondary)]">
                  Secret Environment Variables (KEY=value per line)
                  <textarea
                    rows={2}
                    value={sharedEnvText}
                    onChange={(e) => setSharedEnvText(e.target.value)}
                    placeholder="SERVICE_API_KEY=..."
                    className={`${ADMIN_TEXTAREA} mt-1 font-mono`}
                  />
                </label>
              )}
            </div>
          </SpringCollapse>

          <SpringCollapse open={authMode === 'user_credentials'} itemKey="user_credentials">
            <div className="space-y-2.5 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/50 p-3">
              <div className="flex items-center justify-between">
                <div className="text-[11px] font-semibold text-[var(--cgpt-text)]">
                  Per-User Credential Prompt Fields
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setCredFields((prev) => [
                      ...prev,
                      {
                        key: `field_${prev.length + 1}`,
                        label: 'Token',
                        target: 'header',
                        headerName: 'Authorization',
                        secret: true,
                        required: true,
                      },
                    ])
                  }
                  className={ADMIN_BTN.secondary}
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Field
                </button>
              </div>
              {credFields.map((field, idx) => (
                <div
                  key={idx}
                  className="grid grid-cols-1 gap-2 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/25 p-2 sm:grid-cols-5"
                >
                  <input
                    value={field.label}
                    onChange={(e) =>
                      setCredFields((prev) =>
                        prev.map((f, i) => (i === idx ? { ...f, label: e.target.value } : f))
                      )
                    }
                    placeholder="Field label"
                    className={ADMIN_INPUT}
                  />
                  <ThemedSelect<'bearer' | 'header' | 'env'>
                    size="sm"
                    value={field.target}
                    onChange={(target) =>
                      setCredFields((prev) =>
                        prev.map((f, i) => (i === idx ? { ...f, target } : f))
                      )
                    }
                    options={[
                      { value: 'bearer', label: 'Bearer Token' },
                      { value: 'header', label: 'HTTP Header' },
                      { value: 'env', label: 'Env Var' },
                    ]}
                  />
                  <input
                    value={
                      field.target === 'header'
                        ? field.headerName ?? ''
                        : field.target === 'env'
                          ? field.envName ?? ''
                          : field.key
                    }
                    onChange={(e) =>
                      setCredFields((prev) =>
                        prev.map((f, i) =>
                          i === idx
                            ? field.target === 'header'
                              ? { ...f, headerName: e.target.value }
                              : field.target === 'env'
                                ? { ...f, envName: e.target.value }
                                : { ...f, key: e.target.value }
                            : f
                        )
                      )
                    }
                    placeholder={
                      field.target === 'header'
                        ? 'X-API-Key'
                        : field.target === 'env'
                          ? 'MY_TOKEN'
                          : 'bearerToken'
                    }
                    className={`${ADMIN_INPUT} font-mono`}
                  />
                  <input
                    value={field.placeholder ?? ''}
                    onChange={(e) =>
                      setCredFields((prev) =>
                        prev.map((f, i) => (i === idx ? { ...f, placeholder: e.target.value } : f))
                      )
                    }
                    placeholder="Placeholder"
                    className={ADMIN_INPUT}
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setCredFields((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className={ADMIN_BTN.iconDanger}
                      disabled={credFields.length <= 1}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </SpringCollapse>

          <SpringCollapse open={authMode === 'user_oauth'} itemKey="user_oauth">
            <div className="space-y-3 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[11px] font-semibold text-[var(--cgpt-text)]">
                  OAuth 2.0 + PKCE Configuration
                </div>
                <span className="truncate font-mono text-[10.5px] text-[var(--cgpt-text-muted)]">
                  Callback URL: {callbackUrl}
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <AdminSwitch
                  checked={oauthAutoDiscover}
                  onChange={setOauthAutoDiscover}
                  label="Auto-Discover OAuth Metadata"
                  description="Probe RFC 9728 / 8414 & Dynamic Client Registration"
                />
                <AdminSwitch
                  checked={oauthUsePkce}
                  onChange={setOauthUsePkce}
                  label="Require PKCE (S256)"
                />
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                  Authorization URL (optional if auto-discovered)
                  <input
                    value={oauthAuthUrl}
                    onChange={(e) => setOauthAuthUrl(e.target.value)}
                    placeholder="https://provider.com/oauth/authorize"
                    className={`${ADMIN_INPUT} mt-1 font-mono`}
                  />
                </label>
                <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                  Token URL (optional if auto-discovered)
                  <input
                    value={oauthTokenUrl}
                    onChange={(e) => setOauthTokenUrl(e.target.value)}
                    placeholder="https://provider.com/oauth/token"
                    className={`${ADMIN_INPUT} mt-1 font-mono`}
                  />
                </label>
                <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                  Client ID (optional with Dynamic Registration)
                  <input
                    value={oauthClientId}
                    onChange={(e) => setOauthClientId(e.target.value)}
                    placeholder="OAuth Client ID"
                    className={`${ADMIN_INPUT} mt-1 font-mono`}
                  />
                </label>
                <label className="text-[11px] text-[var(--cgpt-text-secondary)]">
                  Client Secret (optional for public PKCE)
                  <input
                    type="password"
                    autoComplete="new-password"
                    data-lpignore="true"
                    data-1p-ignore="true"
                    value={oauthClientSecret}
                    onChange={(e) => setOauthClientSecret(e.target.value)}
                    placeholder="Leave blank to keep existing"
                    className={`${ADMIN_INPUT} mt-1 font-mono`}
                  />
                </label>
                <label className="text-[11px] text-[var(--cgpt-text-secondary)] sm:col-span-2">
                  Scopes (space-separated)
                  <input
                    value={oauthScopes}
                    onChange={(e) => setOauthScopes(e.target.value)}
                    placeholder="read write offline_access"
                    className={`${ADMIN_INPUT} mt-1 font-mono`}
                  />
                </label>
              </div>
            </div>
          </SpringCollapse>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {transport !== 'stdio' ? (
              <label className="text-[11px] text-[var(--cgpt-text-secondary)] sm:col-span-2">
                Additional Static Headers (JSON, optional)
                <textarea
                  rows={2}
                  value={headersJson}
                  onChange={(e) => setHeadersJson(e.target.value)}
                  placeholder='{"X-Custom-Header": "value"}'
                  className={`${ADMIN_TEXTAREA} mt-1 font-mono`}
                />
              </label>
            ) : (
              <label className="text-[11px] text-[var(--cgpt-text-secondary)] sm:col-span-2">
                Public Environment Variables (KEY=value per line, optional)
                <textarea
                  rows={2}
                  value={envText}
                  onChange={(e) => setEnvText(e.target.value)}
                  placeholder="PLAYWRIGHT_HEADLESS=1"
                  className={`${ADMIN_TEXTAREA} mt-1 font-mono`}
                />
              </label>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex flex-wrap items-center gap-4">
              <AdminSwitch
                checked={enabled}
                onChange={setEnabled}
                label="Server Enabled"
              />
              <AdminSwitch
                checked={publishedToMarketplace}
                onChange={setPublishedToMarketplace}
                label="Publish to MCP Marketplace"
              />
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setEditingId(null)}
                className={ADMIN_BTN.secondary}
              >
                Cancel
              </button>
              <button type="submit" disabled={saving} className={ADMIN_BTN.primary}>
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                Save MCP Server
              </button>
            </div>
          </div>
        </form>
      </SpringCollapse>

      {servers.length === 0 ? (
        <div className={`${ADMIN_CARD} py-10 text-center text-xs text-[var(--cgpt-text-muted)]`}>
          <Plug className="mx-auto mb-2 h-6 w-6 opacity-50" />
          No custom MCP servers added yet. Try the Playwright Preset or add an HTTP/OAuth MCP server.
        </div>
      ) : (
        <div className="space-y-2.5">
          {servers.map((srv) => (
            <div key={srv.id} className={`${ADMIN_CARD} space-y-3`}>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {srv.transport === 'stdio' ? (
                      <Terminal className="h-3.5 w-3.5 shrink-0 text-[var(--cgpt-text-secondary)]" />
                    ) : (
                      <Globe className="h-3.5 w-3.5 shrink-0 text-[var(--cgpt-text-secondary)]" />
                    )}
                    <span className="text-xs font-semibold text-[var(--cgpt-text)]">{srv.name}</span>
                    <span className={`${ADMIN_BADGE.neutral} uppercase`}>{srv.transport}</span>
                    {!srv.enabled && (
                      <span className={ADMIN_BADGE.warning}>Disabled</span>
                    )}
                    <span
                      className={
                        srv.authMode === 'pre_authenticated'
                          ? ADMIN_BADGE.success
                          : srv.authMode === 'none'
                            ? ADMIN_BADGE.neutral
                            : ADMIN_BADGE.info
                      }
                    >
                      {srv.authMode === 'pre_authenticated'
                        ? 'Pre-Auth'
                        : srv.authMode === 'user_credentials'
                          ? 'User Keys'
                          : srv.authMode === 'user_oauth'
                            ? 'User OAuth'
                            : 'No Auth'}
                    </span>
                    {srv.publishedToMarketplace !== false && (
                      <span className={ADMIN_BADGE.info}>Marketplace</span>
                    )}
                    {srv.accessScope !== 'all' && (
                      <span className={ADMIN_BADGE.warning}>
                        {srv.accessScope === 'admin_only' ? 'Admins Only' : 'Hidden'}
                      </span>
                    )}
                    {srv.lastStatus === 'connected' && (
                      <span className={`${ADMIN_BADGE.success} inline-flex items-center gap-1`}>
                        <CheckCircle2 className="h-3 w-3" />
                        {srv.lastTools?.length ?? 0} tools
                      </span>
                    )}
                    {(srv.connectedUsersCount ?? 0) > 0 && (
                      <span className={`${ADMIN_BADGE.neutral} inline-flex items-center gap-1`}>
                        <KeyRound className="h-3 w-3" />
                        {srv.connectedUsersCount} connected
                      </span>
                    )}
                  </div>

                  <div className="truncate font-mono text-[11px] text-[var(--cgpt-text-muted)]">
                    {srv.transport === 'stdio'
                      ? `${srv.command ?? ''} ${(srv.args ?? []).join(' ')}`.trim()
                      : srv.url}
                  </div>
                  {srv.description && (
                    <p className="line-clamp-1 text-[11px] text-[var(--cgpt-text-secondary)]">
                      {srv.description}
                    </p>
                  )}
                  {srv.lastError && (
                    <p className="text-[11px] text-rose-400">{srv.lastError}</p>
                  )}
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={testingId === srv.id}
                    onClick={() => handleTest(srv)}
                    className={ADMIN_BTN.secondary}
                    title="Test connection and discover MCP tools"
                  >
                    {testingId === srv.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    Test Tools
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      loadForm(srv);
                      setEditingId(srv.id);
                    }}
                    className={ADMIN_BTN.secondary}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onConfirm({
                        title: 'Delete MCP server?',
                        description: `Remove "${srv.name}" and any stored user credentials for it?`,
                        label: 'Delete',
                        run: async () => {
                          await adminDeleteMcpServer(srv.id);
                          if (editingId === srv.id) setEditingId(null);
                          await onReload();
                          notifySaved('MCP server deleted');
                        },
                      })
                    }
                    className={ADMIN_BTN.iconDanger}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <AdminSwitch
                checked={srv.enabled}
                disabled={togglingId === srv.id}
                onChange={(checked) => void handleToggleEnabled(srv, checked)}
                label="Server Enabled"
                description="Controls whether this MCP server is active for users and ACP sessions"
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
