import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import type {
  AccountStatus,
  AcpAuthAccountInfo,
  AcpAuthMethodInfo,
  AcpAuthState,
  AdminUserSummary,
  AgentConfig,
  AgentFileInfo,
  AgentToolsConfig,
  ApiFormat,
  ArtifactItem,
  ArtifactType,
  ChatMessage,
  ContainerLifecycleStatus,
  Conversation,
  McpCredentialField,
  McpOAuthConfigInput,
  McpServerAuthMode,
  McpServerConfig,
  McpServerTransport,
  McpSharedSecretInput,
  McpToolSummary,
  ModelAccessScope,
  ModelEntry,
  ModelIconKey,
  PermissionPolicy,
  PortForward,
  ProviderAccount,
  ProviderConfig,
  SiteSettings,
  ThinkingLevel,
  UserMcpServerView,
  UserModelOption,
  UserPublic,
  UserRole,
} from '../shared/types.js';
import { formatModelDisplayName, inferModelIcon } from './model-utils.js';
import { decryptSecret, encryptSecret } from './auth.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const oneUp = resolve(__dirname, '..');
const repoRoot = basename(oneUp) === 'dist' ? resolve(__dirname, '../..') : oneUp;
export const defaultProjectRoot = process.env.ENSEMBLE_PROJECT_ROOT || repoRoot;
export const DATA_DIR = resolve(process.env.ENSEMBLE_DATA_DIR || resolve(defaultProjectRoot, 'data'));
export const WORKSPACES_DIR = resolve(DATA_DIR, 'workspaces');
export const ACCOUNTS_DIR = resolve(DATA_DIR, 'accounts');
export const TOOLS_DIR = resolve(DATA_DIR, 'tools');
export const AGENT_FILES_DIR = resolve(DATA_DIR, 'agent-files');
export const DEFAULT_SESSION_IMAGE = process.env.ENSEMBLE_SESSION_IMAGE || 'ensemble-acp-session:latest';

mkdirSync(DATA_DIR, { recursive: true });
mkdirSync(WORKSPACES_DIR, { recursive: true });
mkdirSync(ACCOUNTS_DIR, { recursive: true });
mkdirSync(TOOLS_DIR, { recursive: true });
mkdirSync(AGENT_FILES_DIR, { recursive: true });

export const db = new DatabaseSync(resolve(DATA_DIR, 'ensemble.db'));

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user',
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS site_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    allow_registration INTEGER NOT NULL DEFAULT 1,
    default_container_image TEXT NOT NULL DEFAULT 'ensemble-acp-session:latest',
    default_container_memory TEXT NOT NULL DEFAULT '512m',
    default_container_cpus TEXT NOT NULL DEFAULT '1',
    container_retention_hours REAL NOT NULL DEFAULT 6,
    auto_scan_interval_minutes INTEGER NOT NULL DEFAULT 30,
    port_forwarding_enabled INTEGER NOT NULL DEFAULT 1,
    max_port_forwards_per_user INTEGER NOT NULL DEFAULT 5,
    rate_limit_switch_delay_seconds INTEGER NOT NULL DEFAULT 20,
    account_reset_check_minutes INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS providers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    description TEXT NOT NULL,
    command TEXT,
    args_json TEXT,
    base_url TEXT,
    auto_scan_models INTEGER NOT NULL DEFAULT 0,
    last_scanned_at INTEGER,
    rate_limit_switch_delay_seconds INTEGER NOT NULL DEFAULT 20,
    container_image TEXT,
    container_memory TEXT,
    container_cpus TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    built_in INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS provider_accounts (
    id TEXT PRIMARY KEY,
    provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
    label TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 1,
    api_key TEXT,
    env_json TEXT,
    auth_subdir TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    rate_limited_until INTEGER,
    last_used_at INTEGER,
    last_error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS models (
    id TEXT PRIMARY KEY,
    raw_model_id TEXT NOT NULL,
    provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
    display_name TEXT NOT NULL,
    icon_key TEXT NOT NULL DEFAULT 'spark',
    description TEXT,
    source TEXT NOT NULL DEFAULT 'manual',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(provider_id, raw_model_id)
  );

  CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    model_entry_id TEXT NOT NULL,
    permission_policy TEXT NOT NULL DEFAULT 'ask',
    acp_session_id TEXT,
    container_name TEXT,
    container_status TEXT NOT NULL DEFAULT 'none',
    ended_at INTEGER,
    remove_after_at INTEGER,
    pinned INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    thought TEXT,
    tool_calls_json TEXT,
    plan_json TEXT,
    permissions_json TEXT,
    trace_json TEXT,
    model_entry_id TEXT,
    model_display_name TEXT,
    stop_reason TEXT,
    error TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS port_forwards (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    container_name TEXT NOT NULL,
    container_port INTEGER NOT NULL,
    label TEXT NOT NULL,
    public_access INTEGER NOT NULL DEFAULT 0,
    share_token TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    expires_at INTEGER,
    created_at INTEGER NOT NULL
  );
`);

function ensureColumn(table: string, col: string, defSql: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === col)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${defSql}`);
  }
}

// Migrate any pre-multi-user tables gracefully
const convCols = db.prepare('PRAGMA table_info(conversations)').all() as Array<{ name: string }>;
if (convCols.some((c) => c.name === 'harness_id')) {
  db.exec(`
    PRAGMA foreign_keys = OFF;
    DROP TABLE IF EXISTS messages;
    DROP TABLE IF EXISTS conversations;
    PRAGMA foreign_keys = ON;
    CREATE TABLE conversations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      model_entry_id TEXT NOT NULL,
      permission_policy TEXT NOT NULL DEFAULT 'ask',
      acp_session_id TEXT,
      container_name TEXT,
      container_status TEXT NOT NULL DEFAULT 'none',
      ended_at INTEGER,
      remove_after_at INTEGER,
      pinned INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      thought TEXT,
      tool_calls_json TEXT,
      plan_json TEXT,
      permissions_json TEXT,
      trace_json TEXT,
      model_entry_id TEXT,
      model_display_name TEXT,
      stop_reason TEXT,
      error TEXT,
      created_at INTEGER NOT NULL
    );
  `);
}

ensureColumn('conversations', 'user_id', "TEXT NOT NULL DEFAULT 'legacy'");
ensureColumn('conversations', 'model_entry_id', "TEXT NOT NULL DEFAULT 'model-ensemble-sandbox-pro'");
ensureColumn('conversations', 'container_name', 'TEXT');
ensureColumn('conversations', 'container_status', "TEXT NOT NULL DEFAULT 'none'");
ensureColumn('conversations', 'ended_at', 'INTEGER');
ensureColumn('conversations', 'remove_after_at', 'INTEGER');
ensureColumn('messages', 'user_id', "TEXT NOT NULL DEFAULT 'legacy'");
ensureColumn('messages', 'model_entry_id', 'TEXT');
ensureColumn('messages', 'model_display_name', 'TEXT');
ensureColumn('providers', 'registry_agent_id', 'TEXT');
ensureColumn('providers', 'registry_version', 'TEXT');
ensureColumn('providers', 'installed_tool_dir', 'TEXT');
ensureColumn('provider_accounts', 'auth_state', "TEXT DEFAULT 'unknown'");
ensureColumn('provider_accounts', 'auth_methods_json', 'TEXT');
ensureColumn('provider_accounts', 'auth_accounts_json', 'TEXT');
ensureColumn('models', 'system_prompt', 'TEXT');
ensureColumn('models', 'temperature', 'REAL');
ensureColumn('models', 'thinking_levels_json', 'TEXT');
ensureColumn('models', 'default_thinking_level', 'TEXT');
ensureColumn('conversations', 'thinking_level', 'TEXT');
ensureColumn('messages', 'blocks_json', 'TEXT');
ensureColumn('site_settings', 'ensemble_mcp_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'workspace_explorer_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'max_upload_size_mb', 'INTEGER NOT NULL DEFAULT 25');
ensureColumn('site_settings', 'artifacts_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'port_forward_retention_hours', 'REAL NOT NULL DEFAULT 6');
ensureColumn('site_settings', 'public_base_url', "TEXT NOT NULL DEFAULT ''");
ensureColumn('site_settings', 'title_generation_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'title_generation_model_id', 'TEXT');
ensureColumn('site_settings', 'model_picker_split_by_provider', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'custom_agents_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'custom_mcp_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('port_forwards', 'expires_at', 'INTEGER');
ensureColumn('provider_accounts', 'api_format', 'TEXT');
ensureColumn('provider_accounts', 'base_url', 'TEXT');
ensureColumn('models', 'account_id', 'TEXT');
ensureColumn('models', 'provider_group', 'TEXT');
ensureColumn('models', 'access_scope', "TEXT NOT NULL DEFAULT 'all'");
db.prepare(
  `UPDATE models SET access_scope = 'hidden' WHERE enabled = 0 AND access_scope = 'all'`
).run();

// Clean up legacy untouched OpenAI-compatible provider row and modernize Ensemble provider name
db.prepare(
  `DELETE FROM providers WHERE id = 'openai-api' AND built_in = 1 AND enabled = 0 AND NOT EXISTS (SELECT 1 FROM models WHERE provider_id = 'openai-api')`
).run();
db.prepare(
  `UPDATE providers SET name = 'Ensemble', description = 'Built-in Ensemble ACP harness supporting multiple API endpoints, URLs, keys, container workspace tools, and port previews.' WHERE id = 'ensemble-sandbox' AND name = 'Ensemble ACP Sandbox'`
).run();

db.exec(`
  CREATE TABLE IF NOT EXISTS artifacts (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message_id TEXT,
    title TEXT NOT NULL,
    file_path TEXT NOT NULL,
    type TEXT NOT NULL,
    language TEXT,
    content TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS mcp_servers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    transport TEXT NOT NULL DEFAULT 'http',
    url TEXT,
    command TEXT,
    args_json TEXT,
    headers_json TEXT,
    env_json TEXT,
    auth_mode TEXT NOT NULL DEFAULT 'none',
    shared_secret_enc TEXT,
    credential_fields_json TEXT,
    oauth_config_enc TEXT,
    access_scope TEXT NOT NULL DEFAULT 'all',
    enabled INTEGER NOT NULL DEFAULT 1,
    default_enabled INTEGER NOT NULL DEFAULT 1,
    last_status TEXT NOT NULL DEFAULT 'unknown',
    last_error TEXT,
    last_tools_json TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS user_mcp_credentials (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    server_id TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
    credentials_enc TEXT,
    status TEXT NOT NULL DEFAULT 'connected',
    account_label TEXT,
    disabled INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(user_id, server_id)
  );
  CREATE TABLE IF NOT EXISTS agents (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    is_global INTEGER NOT NULL DEFAULT 0,
    access_scope TEXT NOT NULL DEFAULT 'all',
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    icon_key TEXT NOT NULL DEFAULT 'agent',
    provider_group TEXT,
    base_model_id TEXT NOT NULL,
    system_prompt TEXT NOT NULL DEFAULT '',
    temperature REAL,
    default_thinking_level TEXT,
    enabled_tools_json TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS agent_files (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    stored_name TEXT NOT NULL,
    size INTEGER NOT NULL DEFAULT 0,
    mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
    created_at INTEGER NOT NULL,
    UNIQUE(agent_id, filename)
  );
  CREATE TABLE IF NOT EXISTS user_hidden_models (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    entry_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(user_id, entry_id)
  );
  CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at ASC);
  CREATE INDEX IF NOT EXISTS idx_forwards_conv ON port_forwards(conversation_id, user_id);
  CREATE INDEX IF NOT EXISTS idx_artifacts_conv ON artifacts(conversation_id, user_id, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_agents_owner ON agents(owner_user_id, is_global, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_agent_files_agent ON agent_files(agent_id, created_at ASC);
`);

// Normalize any scanned models whose icon_key predates raw-model-first inference
for (const row of db
  .prepare("SELECT id, raw_model_id, icon_key, provider_group FROM models WHERE source = 'scanned'")
  .all() as Array<{ id: string; raw_model_id: string; icon_key: string; provider_group: string | null }>) {
  const inferred = inferModelIcon(row.raw_model_id);
  if (inferred !== 'spark' && inferred !== row.icon_key) {
    db.prepare('UPDATE models SET icon_key = ? WHERE id = ?').run(inferred, row.id);
  }
  if (row.raw_model_id.startsWith('opencode-go/') && !row.provider_group) {
    db.prepare('UPDATE models SET provider_group = ? WHERE id = ?').run('OpenCode Go', row.id);
  }
}

function seedDefaults(): void {
  const now = Date.now();
  db.prepare(`INSERT OR IGNORE INTO site_settings (id, default_container_image) VALUES (1, ?)`).run(
    DEFAULT_SESSION_IMAGE
  );

  const providers: Array<{
    id: string;
    name: string;
    kind: string;
    description: string;
    command?: string;
    args?: string[];
    baseUrl?: string;
    autoScan: boolean;
    enabled: boolean;
    memory: string;
    cpus: string;
  }> = [
    {
      id: 'ensemble-sandbox',
      name: 'Ensemble',
      kind: 'acp',
      description: 'Built-in Ensemble ACP harness supporting multiple API endpoints, URLs, keys, container workspace tools, and port previews.',
      command: 'node',
      args: ['/opt/acp-sandbox/demo-acp-agent.js'],
      autoScan: true,
      enabled: true,
      memory: '384m',
      cpus: '0.5',
    },
    {
      id: 'antigravity-acp',
      name: 'Antigravity (agy ACP)',
      kind: 'acp',
      description: 'Official Antigravity ACP provider supporting multi-account rotation and Gemini / Claude models.',
      command: 'agy',
      args: ['acp'],
      autoScan: true,
      enabled: false,
      memory: '1024m',
      cpus: '1',
    },
    {
      id: 'claude-code-acp',
      name: 'Claude Code (Official ACP)',
      kind: 'acp',
      description: 'Official Claude Agent ACP adapter with isolated per-account authentication.',
      command: 'npx',
      args: ['-y', '@agentclientprotocol/claude-agent-acp'],
      autoScan: true,
      enabled: false,
      memory: '768m',
      cpus: '1',
    },
    {
      id: 'opencode-acp',
      name: 'OpenCode (Official ACP)',
      kind: 'acp',
      description: 'OpenCode ACP harness running inside isolated per-chat containers.',
      command: 'opencode',
      args: ['acp'],
      autoScan: true,
      enabled: false,
      memory: '768m',
      cpus: '1',
    },
    {
      id: 'codex-acp',
      name: 'Codex CLI (Official ACP)',
      kind: 'acp',
      description: 'Official OpenAI Codex ACP adapter with isolated session containers.',
      command: 'npx',
      args: ['-y', '@zed-industries/codex-acp'],
      autoScan: true,
      enabled: false,
      memory: '768m',
      cpus: '1',
    },
    {
      id: 'gemini-acp',
      name: 'Gemini CLI (Official ACP)',
      kind: 'acp',
      description: 'Official Gemini CLI native ACP mode (`gemini --acp`).',
      command: 'gemini',
      args: ['--acp'],
      autoScan: true,
      enabled: false,
      memory: '768m',
      cpus: '1',
    },
  ];

  const insertProvider = db.prepare(`
    INSERT OR IGNORE INTO providers (
      id, name, kind, description, command, args_json, base_url,
      auto_scan_models, rate_limit_switch_delay_seconds,
      container_image, container_memory, container_cpus,
      enabled, built_in, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 20, ?, ?, ?, ?, 1, ?, ?)
  `);

  for (const p of providers) {
    insertProvider.run(
      p.id,
      p.name,
      p.kind,
      p.description,
      p.command ?? null,
      p.args ? JSON.stringify(p.args) : null,
      p.baseUrl ?? null,
      p.autoScan ? 1 : 0,
      DEFAULT_SESSION_IMAGE,
      p.memory,
      p.cpus,
      p.enabled ? 1 : 0,
      now,
      now
    );
  }

  const seedModels: Array<{
    id: string;
    rawId: string;
    providerId: string;
    desc: string;
    enabled: boolean;
    thinkingLevels?: ThinkingLevel[];
    defaultThinkingLevel?: ThinkingLevel;
  }> = [
    {
      id: 'model-ensemble-sandbox-pro',
      rawId: 'ensemble-sandbox-pro',
      providerId: 'ensemble-sandbox',
      desc: 'Full ACP reasoning, planning, file inspection, and web preview sandbox.',
      enabled: true,
      thinkingLevels: ['low', 'high'],
      defaultThinkingLevel: 'high',
    },
    {
      id: 'model-ensemble-sandbox-fast',
      rawId: 'ensemble-sandbox-fast',
      providerId: 'ensemble-sandbox',
      desc: 'Low-latency ACP sandbox profile.',
      enabled: true,
      thinkingLevels: ['low'],
      defaultThinkingLevel: 'low',
    },
    {
      id: 'model-gemini-4-hydrogen',
      rawId: 'gemini-4-hydrogen',
      providerId: 'antigravity-acp',
      desc: 'Next-gen Gemini coding and reasoning model.',
      enabled: true,
      thinkingLevels: ['low', 'medium', 'high'],
      defaultThinkingLevel: 'medium',
    },
    {
      id: 'model-claude-sonnet-4-5',
      rawId: 'claude-sonnet-4-5',
      providerId: 'claude-code-acp',
      desc: 'Claude Sonnet 4.5 via official ACP harness.',
      enabled: true,
      thinkingLevels: ['off', 'low', 'medium', 'high', 'xhigh'],
      defaultThinkingLevel: 'medium',
    },
  ];

  const insertModel = db.prepare(`
    INSERT OR IGNORE INTO models (
      id, raw_model_id, provider_id, display_name, icon_key, description, thinking_levels_json, default_thinking_level, source, enabled, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?)
  `);

  for (const m of seedModels) {
    insertModel.run(
      m.id,
      m.rawId,
      m.providerId,
      formatModelDisplayName(m.rawId),
      inferModelIcon(m.rawId, m.providerId),
      m.desc,
      m.thinkingLevels ? JSON.stringify(m.thinkingLevels) : null,
      m.defaultThinkingLevel ?? null,
      m.enabled ? 1 : 0,
      now,
      now
    );
    if (m.thinkingLevels) {
      db.prepare(
        `UPDATE models SET thinking_levels_json = COALESCE(thinking_levels_json, ?), default_thinking_level = COALESCE(default_thinking_level, ?) WHERE id = ?`
      ).run(JSON.stringify(m.thinkingLevels), m.defaultThinkingLevel ?? null, m.id);
    }
  }

  // Seed default accounts for built-in ACP harnesses so OAuth / ACP login is ready immediately
  mkdirSync(resolve(ACCOUNTS_DIR, 'acc-sandbox-primary'), { recursive: true });
  db.prepare(
    `INSERT OR IGNORE INTO provider_accounts (
      id, provider_id, label, priority, auth_subdir, status, auth_state, created_at, updated_at
    ) VALUES ('acc-sandbox-primary', 'ensemble-sandbox', 'Sandbox Account 1', 1, 'acc-sandbox-primary', 'active', 'authenticated', ?, ?)`
  ).run(now, now);

  const acpDefaultAccounts: Array<[string, string, string]> = [
    ['acc-antigravity-primary', 'antigravity-acp', 'Primary OAuth Account'],
    ['acc-claude-primary', 'claude-code-acp', 'Primary OAuth Account'],
    ['acc-opencode-primary', 'opencode-acp', 'Primary OAuth Account'],
    ['acc-codex-primary', 'codex-acp', 'Primary OAuth Account'],
    ['acc-gemini-primary', 'gemini-acp', 'Primary OAuth Account'],
  ];
  for (const [accId, provId, label] of acpDefaultAccounts) {
    mkdirSync(resolve(ACCOUNTS_DIR, accId), { recursive: true });
    db.prepare(
      `INSERT OR IGNORE INTO provider_accounts (
        id, provider_id, label, priority, auth_subdir, status, auth_state, created_at, updated_at
      ) VALUES (?, ?, ?, 1, ?, 'active', 'unauthenticated', ?, ?)`
    ).run(accId, provId, label, accId, now, now);
  }
}

seedDefaults();

// ---- Users & Sessions ----
export function countUsers(): number {
  const row = db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
  return row.cnt;
}

export function listUsers(): UserPublic[] {
  const rows = db.prepare('SELECT id, username, email, role, created_at FROM users ORDER BY created_at ASC').all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    username: String(r.username),
    email: String(r.email),
    role: r.role as UserRole,
    createdAt: Number(r.created_at),
  }));
}

export function getUserByEmailOrUsername(identifier: string): (UserPublic & { passwordHash: string }) | null {
  const clean = identifier.trim().toLowerCase();
  const row = db
    .prepare('SELECT * FROM users WHERE lower(email) = ? OR lower(username) = ?')
    .get(clean, clean) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    id: String(row.id),
    username: String(row.username),
    email: String(row.email),
    role: row.role as UserRole,
    passwordHash: String(row.password_hash),
    createdAt: Number(row.created_at),
  };
}

export function createUser(input: {
  username: string;
  email: string;
  passwordHash: string;
  role: UserRole;
}): UserPublic {
  const id = `usr_${randomBytes(6).toString('hex')}`;
  const now = Date.now();
  db.prepare('INSERT INTO users (id, username, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    id,
    input.username.trim(),
    input.email.trim().toLowerCase(),
    input.passwordHash,
    input.role,
    now
  );
  return { id, username: input.username.trim(), email: input.email.trim().toLowerCase(), role: input.role, createdAt: now };
}

export function getUserById(userId: string): UserPublic | null {
  const row = db
    .prepare('SELECT id, username, email, role, created_at FROM users WHERE id = ?')
    .get(userId) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    id: String(row.id),
    username: String(row.username),
    email: String(row.email),
    role: row.role as UserRole,
    createdAt: Number(row.created_at),
  };
}

export function countAdmins(): number {
  const row = db.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'").get() as { cnt: number };
  return row.cnt;
}

export function updateUserEmail(userId: string, email: string): UserPublic | null {
  const normalized = email.trim().toLowerCase();
  db.prepare('UPDATE users SET email = ? WHERE id = ?').run(normalized, userId);
  return getUserById(userId);
}

export function updateUserPassword(userId: string, passwordHash: string): boolean {
  const res = db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, userId);
  return res.changes > 0;
}

export function calculateDirBytesSafe(dirPath: string): number {
  if (!existsSync(dirPath)) return 0;
  let total = 0;
  const stack = [dirPath];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = resolve(current, entry.name);
      try {
        const st = lstatSync(fullPath);
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
          stack.push(fullPath);
        } else if (st.isFile()) {
          total += st.size;
        }
      } catch {
        // ignore unreadable entries
      }
    }
  }
  return total;
}

export function listAdminUsers(): AdminUserSummary[] {
  const rows = db
    .prepare(
      `SELECT
        u.id,
        u.username,
        u.email,
        u.role,
        u.created_at,
        (SELECT COUNT(*) FROM conversations c WHERE c.user_id = u.id) AS conversation_count,
        (SELECT COUNT(*) FROM messages m WHERE m.user_id = u.id) AS message_count,
        (SELECT COUNT(*) FROM conversations c WHERE c.user_id = u.id AND c.container_status IN ('ready', 'starting', 'initializing', 'provisioning')) AS containers_running,
        (SELECT COUNT(*) FROM conversations c WHERE c.user_id = u.id AND c.container_status = 'stopped') AS containers_stopped,
        (SELECT MAX(c.updated_at) FROM conversations c WHERE c.user_id = u.id) AS last_active_at
       FROM users u
       ORDER BY u.created_at ASC`
    )
    .all() as Array<Record<string, unknown>>;

  return rows.map((r) => {
    const id = String(r.id);
    const userWsRoot = resolve(WORKSPACES_DIR, id);
    return {
      id,
      username: String(r.username),
      email: String(r.email),
      role: r.role as UserRole,
      createdAt: Number(r.created_at),
      conversationCount: Number(r.conversation_count || 0),
      messageCount: Number(r.message_count || 0),
      containersRunning: Number(r.containers_running || 0),
      containersStopped: Number(r.containers_stopped || 0),
      diskUsageBytes: calculateDirBytesSafe(userWsRoot),
      lastActiveAt: r.last_active_at ? Number(r.last_active_at) : null,
    };
  });
}

export function updateUserRole(userId: string, role: UserRole): UserPublic | null {
  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, userId);
  return getUserById(userId);
}

export function createSessionToken(userId: string, ttlMs = 14 * 24 * 60 * 60 * 1000): string {
  const token = randomBytes(32).toString('hex');
  const now = Date.now();
  db.prepare('INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').run(
    token,
    userId,
    now + ttlMs,
    now
  );
  return token;
}

export function getSessionUser(token: string): UserPublic | null {
  const row = db
    .prepare(
      `SELECT u.id, u.username, u.email, u.role, u.created_at, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token = ?`
    )
    .get(token) as Record<string, unknown> | undefined;
  if (!row) return null;
  if (Number(row.expires_at) <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  return {
    id: String(row.id),
    username: String(row.username),
    email: String(row.email),
    role: row.role as UserRole,
    createdAt: Number(row.created_at),
  };
}

export function deleteSessionToken(token: string): void {
  db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

// ---- Site Settings ----
export function getSiteSettings(): SiteSettings {
  const row = db.prepare('SELECT * FROM site_settings WHERE id = 1').get() as Record<string, unknown>;
  return {
    allowRegistration: Boolean(row.allow_registration),
    defaultContainerImage: String(row.default_container_image),
    defaultContainerMemory: String(row.default_container_memory),
    defaultContainerCpus: String(row.default_container_cpus),
    containerRetentionHours: Number(row.container_retention_hours),
    autoScanIntervalMinutes: Number(row.auto_scan_interval_minutes),
    portForwardingEnabled: Boolean(row.port_forwarding_enabled),
    maxPortForwardsPerUser: Number(row.max_port_forwards_per_user),
    portForwardRetentionHours:
      row.port_forward_retention_hours === undefined || row.port_forward_retention_hours === null
        ? 6
        : Number(row.port_forward_retention_hours),
    publicBaseUrl: row.public_base_url ? String(row.public_base_url) : '',
    ensembleMcpEnabled: row.ensemble_mcp_enabled === undefined ? true : Boolean(row.ensemble_mcp_enabled),
    workspaceExplorerEnabled:
      row.workspace_explorer_enabled === undefined ? true : Boolean(row.workspace_explorer_enabled),
    maxUploadSizeMb:
      row.max_upload_size_mb === undefined || row.max_upload_size_mb === null
        ? 25
        : Number(row.max_upload_size_mb),
    artifactsEnabled:
      row.artifacts_enabled === undefined ? true : Boolean(row.artifacts_enabled),
    titleGenerationEnabled:
      row.title_generation_enabled === undefined ? true : Boolean(row.title_generation_enabled),
    titleGenerationModelId: row.title_generation_model_id
      ? String(row.title_generation_model_id)
      : null,
    modelPickerSplitByProvider:
      row.model_picker_split_by_provider === undefined
        ? true
        : Boolean(row.model_picker_split_by_provider),
    rateLimitSwitchDelaySeconds: Number(row.rate_limit_switch_delay_seconds),
    accountResetCheckMinutes: Number(row.account_reset_check_minutes),
    customAgentsEnabled:
      row.custom_agents_enabled === undefined ? true : Boolean(row.custom_agents_enabled),
    customMcpEnabled:
      row.custom_mcp_enabled === undefined ? true : Boolean(row.custom_mcp_enabled),
  };
}

export function updateSiteSettings(patch: Partial<SiteSettings>): SiteSettings {
  const cur = getSiteSettings();
  const next: SiteSettings = { ...cur, ...patch };
  const cleanRetention =
    Number.isFinite(Number(next.portForwardRetentionHours)) && Number(next.portForwardRetentionHours) >= 0
      ? Number(next.portForwardRetentionHours)
      : 6;
  const cleanUploadMb = Math.max(1, Math.min(200, Math.round(Number(next.maxUploadSizeMb || 25))));
  db.prepare(
    `UPDATE site_settings SET
      allow_registration = ?,
      default_container_image = ?,
      default_container_memory = ?,
      default_container_cpus = ?,
      container_retention_hours = ?,
      auto_scan_interval_minutes = ?,
      port_forwarding_enabled = ?,
      max_port_forwards_per_user = ?,
      port_forward_retention_hours = ?,
      public_base_url = ?,
      ensemble_mcp_enabled = ?,
      workspace_explorer_enabled = ?,
      max_upload_size_mb = ?,
      artifacts_enabled = ?,
      title_generation_enabled = ?,
      title_generation_model_id = ?,
      model_picker_split_by_provider = ?,
      rate_limit_switch_delay_seconds = ?,
      account_reset_check_minutes = ?,
      custom_agents_enabled = ?,
      custom_mcp_enabled = ?
    WHERE id = 1`
  ).run(
    next.allowRegistration ? 1 : 0,
    next.defaultContainerImage,
    next.defaultContainerMemory,
    next.defaultContainerCpus,
    next.containerRetentionHours,
    next.autoScanIntervalMinutes,
    next.portForwardingEnabled ? 1 : 0,
    next.maxPortForwardsPerUser,
    cleanRetention,
    (next.publicBaseUrl || '').trim().replace(/\/+$/, ''),
    next.ensembleMcpEnabled ? 1 : 0,
    next.workspaceExplorerEnabled ? 1 : 0,
    cleanUploadMb,
    next.artifactsEnabled ? 1 : 0,
    next.titleGenerationEnabled ? 1 : 0,
    next.titleGenerationModelId ? next.titleGenerationModelId.trim() : null,
    next.modelPickerSplitByProvider ? 1 : 0,
    next.rateLimitSwitchDelaySeconds,
    next.accountResetCheckMinutes,
    next.customAgentsEnabled ? 1 : 0,
    next.customMcpEnabled ? 1 : 0
  );
  return getSiteSettings();
}

// ---- Providers ----
function mapProvider(r: Record<string, unknown>): ProviderConfig {
  return {
    id: String(r.id),
    name: String(r.name),
    kind: r.kind as ProviderConfig['kind'],
    description: String(r.description),
    command: r.command ? String(r.command) : undefined,
    args: r.args_json ? (JSON.parse(String(r.args_json)) as string[]) : undefined,
    baseUrl: r.base_url ? String(r.base_url) : undefined,
    registryAgentId: r.registry_agent_id ? String(r.registry_agent_id) : null,
    registryVersion: r.registry_version ? String(r.registry_version) : null,
    installedToolDir: r.installed_tool_dir ? String(r.installed_tool_dir) : null,
    autoScanModels: Boolean(r.auto_scan_models),
    lastScannedAt: r.last_scanned_at ? Number(r.last_scanned_at) : null,
    rateLimitSwitchDelaySeconds: Number(r.rate_limit_switch_delay_seconds),
    containerImage: r.container_image ? String(r.container_image) : DEFAULT_SESSION_IMAGE,
    containerMemory: r.container_memory ? String(r.container_memory) : '512m',
    containerCpus: r.container_cpus ? String(r.container_cpus) : '1',
    enabled: Boolean(r.enabled),
    builtIn: Boolean(r.built_in),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

export function listProviders(): ProviderConfig[] {
  const rows = db.prepare('SELECT * FROM providers ORDER BY built_in DESC, created_at ASC').all() as Array<Record<string, unknown>>;
  return rows.map(mapProvider);
}

export function getProvider(id: string): ProviderConfig | null {
  const row = db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? mapProvider(row) : null;
}

export function upsertProvider(input: Partial<ProviderConfig> & { id: string; name: string; kind: ProviderConfig['kind'] }): ProviderConfig {
  const existing = getProvider(input.id);
  const now = Date.now();
  const merged: ProviderConfig = {
    id: input.id,
    name: input.name,
    kind: input.kind,
    description: input.description ?? existing?.description ?? '',
    command: input.command !== undefined ? input.command : existing?.command,
    args: input.args !== undefined ? input.args : existing?.args,
    baseUrl: input.baseUrl !== undefined ? input.baseUrl : existing?.baseUrl,
    registryAgentId: input.registryAgentId !== undefined ? input.registryAgentId : existing?.registryAgentId ?? null,
    registryVersion: input.registryVersion !== undefined ? input.registryVersion : existing?.registryVersion ?? null,
    installedToolDir: input.installedToolDir !== undefined ? input.installedToolDir : existing?.installedToolDir ?? null,
    autoScanModels: input.autoScanModels ?? existing?.autoScanModels ?? false,
    lastScannedAt: input.lastScannedAt !== undefined ? input.lastScannedAt : existing?.lastScannedAt ?? null,
    rateLimitSwitchDelaySeconds:
      input.rateLimitSwitchDelaySeconds ?? existing?.rateLimitSwitchDelaySeconds ?? 20,
    containerImage: input.containerImage !== undefined ? input.containerImage : existing?.containerImage ?? DEFAULT_SESSION_IMAGE,
    containerMemory: input.containerMemory !== undefined ? input.containerMemory : existing?.containerMemory ?? '512m',
    containerCpus: input.containerCpus !== undefined ? input.containerCpus : existing?.containerCpus ?? '1',
    enabled: input.enabled ?? existing?.enabled ?? true,
    builtIn: existing?.builtIn ?? false,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  db.prepare(
    `INSERT INTO providers (
      id, name, kind, description, command, args_json, base_url,
      registry_agent_id, registry_version, installed_tool_dir,
      auto_scan_models, last_scanned_at, rate_limit_switch_delay_seconds,
      container_image, container_memory, container_cpus,
      enabled, built_in, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      kind = excluded.kind,
      description = excluded.description,
      command = excluded.command,
      args_json = excluded.args_json,
      base_url = excluded.base_url,
      registry_agent_id = excluded.registry_agent_id,
      registry_version = excluded.registry_version,
      installed_tool_dir = excluded.installed_tool_dir,
      auto_scan_models = excluded.auto_scan_models,
      last_scanned_at = excluded.last_scanned_at,
      rate_limit_switch_delay_seconds = excluded.rate_limit_switch_delay_seconds,
      container_image = excluded.container_image,
      container_memory = excluded.container_memory,
      container_cpus = excluded.container_cpus,
      enabled = excluded.enabled,
      updated_at = excluded.updated_at`
  ).run(
    merged.id,
    merged.name,
    merged.kind,
    merged.description,
    merged.command ?? null,
    merged.args ? JSON.stringify(merged.args) : null,
    merged.baseUrl ?? null,
    merged.registryAgentId ?? null,
    merged.registryVersion ?? null,
    merged.installedToolDir ?? null,
    merged.autoScanModels ? 1 : 0,
    merged.lastScannedAt ?? null,
    merged.rateLimitSwitchDelaySeconds,
    merged.containerImage ?? DEFAULT_SESSION_IMAGE,
    merged.containerMemory ?? '512m',
    merged.containerCpus ?? '1',
    merged.enabled ? 1 : 0,
    merged.builtIn ? 1 : 0,
    merged.createdAt,
    merged.updatedAt
  );

  return getProvider(merged.id)!;
}

export function deleteProvider(id: string): boolean {
  const res = db.prepare('DELETE FROM providers WHERE id = ? AND built_in = 0').run(id);
  return res.changes > 0;
}

// ---- Provider Accounts ----
function maskKey(val: string | null): string | undefined {
  if (!val) return undefined;
  if (val.length <= 8) return '••••••••';
  return `${val.slice(0, 4)}••••${val.slice(-4)}`;
}

function mapAccount(r: Record<string, unknown>, includeSecrets: boolean): ProviderAccount {
  const rawKey = decryptSecret(r.api_key ? String(r.api_key) : null);
  const rawEnvStr = decryptSecret(r.env_json ? String(r.env_json) : null);
  return {
    id: String(r.id),
    providerId: String(r.provider_id),
    label: String(r.label),
    priority: Number(r.priority),
    apiFormat: r.api_format ? (String(r.api_format) as ApiFormat) : null,
    baseUrl: r.base_url ? String(r.base_url) : null,
    hasApiKey: Boolean(rawKey),
    apiKeyMasked: maskKey(rawKey ?? null),
    apiKey: includeSecrets ? rawKey : undefined,
    env: includeSecrets && rawEnvStr ? (JSON.parse(rawEnvStr) as Record<string, string>) : undefined,
    authSubdir: r.auth_subdir ? String(r.auth_subdir) : undefined,
    status: r.status as AccountStatus,
    authState: (r.auth_state as AcpAuthState) || 'unknown',
    authMethods: r.auth_methods_json
      ? (JSON.parse(String(r.auth_methods_json)) as AcpAuthMethodInfo[])
      : undefined,
    authAccounts: r.auth_accounts_json
      ? (JSON.parse(String(r.auth_accounts_json)) as AcpAuthAccountInfo[])
      : undefined,
    rateLimitedUntil: r.rate_limited_until ? Number(r.rate_limited_until) : null,
    lastUsedAt: r.last_used_at ? Number(r.last_used_at) : null,
    lastError: r.last_error ? String(r.last_error) : null,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

export function listProviderAccounts(providerId?: string, includeSecrets = false): ProviderAccount[] {
  const rows = (
    providerId
      ? db.prepare('SELECT * FROM provider_accounts WHERE provider_id = ? ORDER BY priority ASC, created_at ASC').all(providerId)
      : db.prepare('SELECT * FROM provider_accounts ORDER BY provider_id ASC, priority ASC, created_at ASC').all()
  ) as Array<Record<string, unknown>>;
  return rows.map((r) => mapAccount(r, includeSecrets));
}

export function getProviderAccount(id: string, includeSecrets = false): ProviderAccount | null {
  const row = db.prepare('SELECT * FROM provider_accounts WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? mapAccount(row, includeSecrets) : null;
}

export function upsertProviderAccount(
  input: Partial<ProviderAccount> & { id: string; providerId: string; label: string }
): ProviderAccount {
  const existing = getProviderAccount(input.id, true);
  const now = Date.now();
  const authSubdir = input.authSubdir ?? existing?.authSubdir ?? input.id;
  mkdirSync(resolve(ACCOUNTS_DIR, authSubdir), { recursive: true });

  const merged = {
    id: input.id,
    providerId: input.providerId,
    label: input.label,
    priority: input.priority ?? existing?.priority ?? 1,
    apiFormat: input.apiFormat !== undefined ? input.apiFormat : existing?.apiFormat ?? null,
    baseUrl: input.baseUrl !== undefined ? (input.baseUrl?.trim() || null) : existing?.baseUrl ?? null,
    apiKey: input.apiKey !== undefined ? (input.apiKey || undefined) : existing?.apiKey,
    env: input.env !== undefined ? input.env : existing?.env,
    authSubdir,
    status: input.status ?? existing?.status ?? ('active' as AccountStatus),
    authState: input.authState ?? existing?.authState ?? ('unknown' as AcpAuthState),
    authMethods: input.authMethods !== undefined ? input.authMethods : existing?.authMethods,
    authAccounts: input.authAccounts !== undefined ? input.authAccounts : existing?.authAccounts,
    rateLimitedUntil: input.rateLimitedUntil !== undefined ? input.rateLimitedUntil : existing?.rateLimitedUntil ?? null,
    lastUsedAt: input.lastUsedAt !== undefined ? input.lastUsedAt : existing?.lastUsedAt ?? null,
    lastError: input.lastError !== undefined ? input.lastError : existing?.lastError ?? null,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  db.prepare(
    `INSERT INTO provider_accounts (
      id, provider_id, label, priority, api_format, base_url, api_key, env_json, auth_subdir,
      status, auth_state, auth_methods_json, auth_accounts_json,
      rate_limited_until, last_used_at, last_error, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      label = excluded.label,
      priority = excluded.priority,
      api_format = excluded.api_format,
      base_url = excluded.base_url,
      api_key = excluded.api_key,
      env_json = excluded.env_json,
      auth_subdir = excluded.auth_subdir,
      status = excluded.status,
      auth_state = excluded.auth_state,
      auth_methods_json = excluded.auth_methods_json,
      auth_accounts_json = excluded.auth_accounts_json,
      rate_limited_until = excluded.rate_limited_until,
      last_used_at = excluded.last_used_at,
      last_error = excluded.last_error,
      updated_at = excluded.updated_at`
  ).run(
    merged.id,
    merged.providerId,
    merged.label,
    merged.priority,
    merged.apiFormat,
    merged.baseUrl,
    merged.apiKey ? encryptSecret(merged.apiKey) : null,
    merged.env ? encryptSecret(JSON.stringify(merged.env)) : null,
    merged.authSubdir,
    merged.status,
    merged.authState,
    merged.authMethods ? JSON.stringify(merged.authMethods) : null,
    merged.authAccounts ? JSON.stringify(merged.authAccounts) : null,
    merged.rateLimitedUntil,
    merged.lastUsedAt,
    merged.lastError,
    merged.createdAt,
    merged.updatedAt
  );

  return getProviderAccount(merged.id, false)!;
}

export function deleteProviderAccount(id: string): boolean {
  const res = db.prepare('DELETE FROM provider_accounts WHERE id = ?').run(id);
  return res.changes > 0;
}

// ---- Models ----
function normalizeAccessScope(raw: unknown, enabled: boolean): ModelAccessScope {
  if (raw === 'admin_only' || raw === 'hidden' || raw === 'all') {
    return raw;
  }
  return enabled ? 'all' : 'hidden';
}

function mapModel(r: Record<string, unknown>): ModelEntry {
  const enabled = Boolean(r.enabled);
  const accessScope = normalizeAccessScope(r.access_scope, enabled);
  return {
    id: String(r.id),
    rawModelId: String(r.raw_model_id),
    providerId: String(r.provider_id),
    accountId: r.account_id ? String(r.account_id) : null,
    displayName: String(r.display_name),
    iconKey: r.icon_key as ModelIconKey,
    providerGroup: r.provider_group ? String(r.provider_group) : null,
    description: r.description ? String(r.description) : undefined,
    systemPrompt: r.system_prompt ? String(r.system_prompt) : null,
    temperature: r.temperature !== null && r.temperature !== undefined ? Number(r.temperature) : null,
    thinkingLevels: r.thinking_levels_json ? (JSON.parse(String(r.thinking_levels_json)) as ThinkingLevel[]) : null,
    defaultThinkingLevel: r.default_thinking_level ? (String(r.default_thinking_level) as ThinkingLevel) : null,
    source: r.source as 'manual' | 'scanned',
    enabled: accessScope !== 'hidden' && enabled,
    accessScope,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

export function canUserAccessModel(
  userRole: UserRole,
  model: ModelEntry | null | undefined,
  provider: ProviderConfig | null | undefined
): boolean {
  if (!model || !provider || !provider.enabled || !model.enabled) return false;
  if (model.accessScope === 'hidden') return false;
  if (model.accessScope === 'admin_only') return userRole === 'admin';
  return true;
}

export function listAllModels(): ModelEntry[] {
  const rows = db.prepare('SELECT * FROM models ORDER BY provider_id ASC, created_at ASC').all() as Array<Record<string, unknown>>;
  return rows.map(mapModel);
}

/** Public list scoped by caller role (hides harness details and enforces model permissions). */
export function listUserModels(userRole: UserRole = 'user'): UserModelOption[] {
  const roleClause = userRole === 'admin' ? '' : "AND m.access_scope = 'all'";
  const rows = db
    .prepare(
      `SELECT m.id, m.display_name, m.icon_key, m.provider_group, m.description, m.thinking_levels_json, m.default_thinking_level, m.access_scope
       FROM models m
       JOIN providers p ON p.id = m.provider_id
       WHERE m.enabled = 1 AND m.access_scope != 'hidden' AND p.enabled = 1 ${roleClause}
       ORDER BY p.built_in DESC, m.created_at ASC`
    )
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    displayName: String(r.display_name),
    iconKey: r.icon_key as ModelIconKey,
    providerGroup: r.provider_group ? String(r.provider_group) : null,
    description: r.description ? String(r.description) : undefined,
    thinkingLevels: r.thinking_levels_json ? (JSON.parse(String(r.thinking_levels_json)) as ThinkingLevel[]) : null,
    defaultThinkingLevel: r.default_thinking_level ? (String(r.default_thinking_level) as ThinkingLevel) : null,
    accessScope: normalizeAccessScope(r.access_scope, true),
  }));
}

export function getModelEntry(id: string): ModelEntry | null {
  const row = db.prepare('SELECT * FROM models WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? mapModel(row) : null;
}

export function upsertModelEntry(input: {
  id?: string;
  rawModelId: string;
  providerId: string;
  accountId?: string | null;
  displayName?: string;
  iconKey?: ModelIconKey;
  providerGroup?: string | null;
  description?: string;
  systemPrompt?: string | null;
  temperature?: number | null;
  thinkingLevels?: ThinkingLevel[] | null;
  defaultThinkingLevel?: ThinkingLevel | null;
  source?: 'manual' | 'scanned';
  enabled?: boolean;
  accessScope?: ModelAccessScope;
}): ModelEntry {
  const existingByRaw = db
    .prepare('SELECT * FROM models WHERE provider_id = ? AND raw_model_id = ?')
    .get(input.providerId, input.rawModelId) as Record<string, unknown> | undefined;

  const existing = input.id ? getModelEntry(input.id) : existingByRaw ? mapModel(existingByRaw) : null;
  const now = Date.now();
  const provider = getProvider(input.providerId);
  const id =
    existing?.id ??
    input.id ??
    `model-${input.providerId}-${input.rawModelId.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;

  const displayName =
    input.displayName?.trim() || existing?.displayName || formatModelDisplayName(input.rawModelId);
  const iconKey =
    input.iconKey ??
    (input.source === 'scanned'
      ? inferModelIcon(input.rawModelId, provider?.name ?? input.providerId)
      : existing?.iconKey ?? inferModelIcon(input.rawModelId, provider?.name ?? input.providerId));

  const thinkingLevels =
    input.thinkingLevels !== undefined ? input.thinkingLevels : existing?.thinkingLevels ?? null;
  const defaultThinkingLevel =
    input.defaultThinkingLevel !== undefined
      ? input.defaultThinkingLevel
      : existing?.defaultThinkingLevel ?? null;
  const providerGroup =
    input.providerGroup !== undefined
      ? input.providerGroup?.trim() || null
      : existing?.providerGroup ?? (input.rawModelId.trim().startsWith('opencode-go/') ? 'OpenCode Go' : null);

  let accessScope: ModelAccessScope;
  if (input.accessScope) {
    accessScope = normalizeAccessScope(input.accessScope, true);
  } else if (input.enabled === false) {
    accessScope = 'hidden';
  } else if (input.enabled === true) {
    accessScope = existing?.accessScope === 'admin_only' ? 'admin_only' : 'all';
  } else {
    accessScope = existing?.accessScope ?? 'all';
  }
  const enabledInt = accessScope !== 'hidden' ? 1 : 0;

  db.prepare(
    `INSERT INTO models (
      id, raw_model_id, provider_id, account_id, display_name, icon_key, provider_group, description, system_prompt, temperature, thinking_levels_json, default_thinking_level, source, enabled, access_scope, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      raw_model_id = excluded.raw_model_id,
      provider_id = excluded.provider_id,
      account_id = excluded.account_id,
      display_name = excluded.display_name,
      icon_key = excluded.icon_key,
      provider_group = excluded.provider_group,
      description = excluded.description,
      system_prompt = excluded.system_prompt,
      temperature = excluded.temperature,
      thinking_levels_json = excluded.thinking_levels_json,
      default_thinking_level = excluded.default_thinking_level,
      enabled = excluded.enabled,
      access_scope = excluded.access_scope,
      updated_at = excluded.updated_at`
  ).run(
    id,
    input.rawModelId.trim(),
    input.providerId,
    input.accountId !== undefined ? input.accountId : existing?.accountId ?? null,
    displayName,
    iconKey,
    providerGroup,
    input.description ?? existing?.description ?? null,
    input.systemPrompt !== undefined ? input.systemPrompt : existing?.systemPrompt ?? null,
    input.temperature !== undefined ? input.temperature : existing?.temperature ?? null,
    thinkingLevels ? JSON.stringify(thinkingLevels) : null,
    defaultThinkingLevel,
    input.source ?? existing?.source ?? 'manual',
    enabledInt,
    accessScope,
    existing?.createdAt ?? now,
    now
  );

  return getModelEntry(id)!;
}

export function bulkUpdateModels(
  modelIds: string[],
  patch: {
    iconKey?: ModelIconKey;
    providerGroup?: string | null;
    accessScope?: ModelAccessScope;
    systemPrompt?: string | null;
    temperature?: number | null;
    accountId?: string | null;
    thinkingLevels?: ThinkingLevel[] | null;
    defaultThinkingLevel?: ThinkingLevel | null;
  }
): ModelEntry[] {
  const uniqueIds = Array.from(new Set(modelIds.filter((id) => typeof id === 'string' && id.trim())));
  if (uniqueIds.length === 0) return [];
  const updated: ModelEntry[] = [];
  db.exec('BEGIN');
  try {
    for (const id of uniqueIds) {
      const existing = getModelEntry(id);
      if (!existing) continue;
      updated.push(
        upsertModelEntry({
          ...existing,
          ...(patch.iconKey !== undefined ? { iconKey: patch.iconKey } : {}),
          ...(patch.providerGroup !== undefined ? { providerGroup: patch.providerGroup } : {}),
          ...(patch.accessScope !== undefined ? { accessScope: patch.accessScope } : {}),
          ...(patch.systemPrompt !== undefined ? { systemPrompt: patch.systemPrompt } : {}),
          ...(patch.temperature !== undefined ? { temperature: patch.temperature } : {}),
          ...(patch.accountId !== undefined ? { accountId: patch.accountId } : {}),
          ...(patch.thinkingLevels !== undefined ? { thinkingLevels: patch.thinkingLevels } : {}),
          ...(patch.defaultThinkingLevel !== undefined
            ? { defaultThinkingLevel: patch.defaultThinkingLevel }
            : {}),
        })
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return updated;
}

export function bulkDeleteModels(modelIds: string[]): number {
  const uniqueIds = Array.from(new Set(modelIds.filter((id) => typeof id === 'string' && id.trim())));
  if (uniqueIds.length === 0) return 0;
  let removed = 0;
  db.exec('BEGIN');
  try {
    const stmt = db.prepare('DELETE FROM models WHERE id = ?');
    for (const id of uniqueIds) {
      removed += Number(stmt.run(id).changes);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return removed;
}

export function deleteModelEntry(id: string): boolean {
  const res = db.prepare('DELETE FROM models WHERE id = ?').run(id);
  return res.changes > 0;
}

// ---- Conversations (strictly scoped by user_id) ----
function mapConversation(r: Record<string, unknown>): Conversation {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    title: String(r.title),
    modelEntryId: String(r.model_entry_id),
    permissionPolicy: (r.permission_policy as PermissionPolicy) || 'ask',
    thinkingLevel: r.thinking_level ? (String(r.thinking_level) as ThinkingLevel) : null,
    acpSessionId: r.acp_session_id ? String(r.acp_session_id) : null,
    containerName: r.container_name ? String(r.container_name) : null,
    containerStatus: (r.container_status as ContainerLifecycleStatus) || 'none',
    endedAt: r.ended_at ? Number(r.ended_at) : null,
    removeAfterAt: r.remove_after_at ? Number(r.remove_after_at) : null,
    pinned: Boolean(r.pinned),
    messageCount:
      r.message_count === undefined || r.message_count === null ? undefined : Number(r.message_count),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

export function listUserConversations(userId: string): Conversation[] {
  const rows = db
    .prepare(
      `SELECT c.*,
        (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND m.user_id = c.user_id) AS message_count
       FROM conversations c
       WHERE c.user_id = ?
       ORDER BY c.pinned DESC, c.updated_at DESC`
    )
    .all(userId) as Array<Record<string, unknown>>;
  return rows.map(mapConversation);
}

export function getUserConversation(id: string, userId: string): Conversation | null {
  const row = db
    .prepare(
      `SELECT c.*,
        (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND m.user_id = c.user_id) AS message_count
       FROM conversations c
       WHERE c.id = ? AND c.user_id = ?`
    )
    .get(id, userId) as Record<string, unknown> | undefined;
  return row ? mapConversation(row) : null;
}

export function findEmptyUserConversation(userId: string): Conversation | null {
  const row = db
    .prepare(
      `SELECT c.*,
        (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND m.user_id = c.user_id) AS message_count
       FROM conversations c
       WHERE c.user_id = ?
       ORDER BY c.pinned DESC, c.updated_at DESC
       LIMIT 1`
    )
    .get(userId) as Record<string, unknown> | undefined;
  if (!row) return null;

  const conv = mapConversation(row);
  if (
    conv.title !== 'New chat' ||
    (conv.messageCount ?? 0) > 0 ||
    conv.containerStatus !== 'none' ||
    Boolean(conv.containerName) ||
    Boolean(conv.pinned)
  ) {
    return null;
  }

  const hasArtifacts = Boolean(
    db.prepare('SELECT 1 FROM artifacts WHERE conversation_id = ? LIMIT 1').get(conv.id)
  );
  const hasForwards = Boolean(
    db.prepare('SELECT 1 FROM port_forwards WHERE conversation_id = ? LIMIT 1').get(conv.id)
  );
  if (hasArtifacts || hasForwards) return null;

  const workspaceDir = getUserWorkspaceDir(userId, conv.id);
  if (existsSync(workspaceDir)) {
    try {
      if (readdirSync(workspaceDir).length > 0) return null;
    } catch {
      return null;
    }
  }

  return conv;
}

export function getConversationInternal(id: string): Conversation | null {
  const row = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? mapConversation(row) : null;
}

export function listStoppedContainersDueForRemoval(now = Date.now()): Conversation[] {
  const rows = db
    .prepare(
      `SELECT * FROM conversations
       WHERE container_name IS NOT NULL
         AND container_status = 'stopped'
         AND remove_after_at IS NOT NULL
         AND remove_after_at <= ?`
    )
    .all(now) as Array<Record<string, unknown>>;
  return rows.map(mapConversation);
}

export function createConversation(input: {
  id: string;
  userId: string;
  title?: string;
  modelEntryId?: string;
  permissionPolicy?: PermissionPolicy;
  thinkingLevel?: ThinkingLevel | null;
}): Conversation {
  const now = Date.now();
  const modelEntryId = input.modelEntryId || 'model-ensemble-sandbox-pro';
  db.prepare(
    `INSERT INTO conversations (
      id, user_id, title, model_entry_id, permission_policy, thinking_level, container_status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'none', ?, ?)`
  ).run(
    input.id,
    input.userId,
    input.title ?? 'New chat',
    modelEntryId,
    input.permissionPolicy ?? 'ask',
    input.thinkingLevel ?? null,
    now,
    now
  );
  return getUserConversation(input.id, input.userId)!;
}

export function updateConversation(
  id: string,
  userId: string,
  patch: Partial<
    Pick<
      Conversation,
      | 'title'
      | 'modelEntryId'
      | 'permissionPolicy'
      | 'thinkingLevel'
      | 'acpSessionId'
      | 'containerName'
      | 'containerStatus'
      | 'endedAt'
      | 'removeAfterAt'
      | 'pinned'
    >
  >
): Conversation | null {
  const existing = getUserConversation(id, userId);
  if (!existing) return null;
  const now = Date.now();
  db.prepare(
    `UPDATE conversations SET
      title = ?,
      model_entry_id = ?,
      permission_policy = ?,
      thinking_level = ?,
      acp_session_id = ?,
      container_name = ?,
      container_status = ?,
      ended_at = ?,
      remove_after_at = ?,
      pinned = ?,
      updated_at = ?
    WHERE id = ? AND user_id = ?`
  ).run(
    patch.title ?? existing.title,
    patch.modelEntryId ?? existing.modelEntryId,
    patch.permissionPolicy ?? existing.permissionPolicy,
    patch.thinkingLevel !== undefined ? patch.thinkingLevel : existing.thinkingLevel ?? null,
    patch.acpSessionId !== undefined ? patch.acpSessionId : existing.acpSessionId ?? null,
    patch.containerName !== undefined ? patch.containerName : existing.containerName ?? null,
    patch.containerStatus ?? existing.containerStatus,
    patch.endedAt !== undefined ? patch.endedAt : existing.endedAt ?? null,
    patch.removeAfterAt !== undefined ? patch.removeAfterAt : existing.removeAfterAt ?? null,
    (patch.pinned ?? existing.pinned) ? 1 : 0,
    now,
    id,
    userId
  );
  return getUserConversation(id, userId);
}

export function deleteUserConversation(id: string, userId: string): boolean {
  const res = db.prepare('DELETE FROM conversations WHERE id = ? AND user_id = ?').run(id, userId);
  return res.changes > 0;
}

// ---- Messages ----
function mapMessage(r: Record<string, unknown>): ChatMessage {
  return {
    id: String(r.id),
    conversationId: String(r.conversation_id),
    userId: String(r.user_id),
    role: r.role as ChatMessage['role'],
    content: String(r.content),
    thought: r.thought ? String(r.thought) : undefined,
    blocks: r.blocks_json ? (JSON.parse(String(r.blocks_json)) as ChatMessage['blocks']) : undefined,
    toolCalls: r.tool_calls_json ? JSON.parse(String(r.tool_calls_json)) : undefined,
    plan: r.plan_json ? JSON.parse(String(r.plan_json)) : undefined,
    permissions: r.permissions_json ? JSON.parse(String(r.permissions_json)) : undefined,
    trace: r.trace_json ? JSON.parse(String(r.trace_json)) : undefined,
    modelEntryId: r.model_entry_id ? String(r.model_entry_id) : undefined,
    modelDisplayName: r.model_display_name ? String(r.model_display_name) : undefined,
    stopReason: r.stop_reason ? String(r.stop_reason) : undefined,
    error: r.error ? String(r.error) : undefined,
    createdAt: Number(r.created_at),
  };
}

export function listUserMessages(conversationId: string, userId: string): ChatMessage[] {
  const rows = db
    .prepare('SELECT * FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY created_at ASC')
    .all(conversationId, userId) as Array<Record<string, unknown>>;
  return rows.map(mapMessage);
}

export function saveMessage(msg: ChatMessage): ChatMessage {
  db.prepare(
    `INSERT INTO messages (
      id, conversation_id, user_id, role, content, thought, blocks_json, tool_calls_json, plan_json,
      permissions_json, trace_json, model_entry_id, model_display_name, stop_reason, error, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      content = excluded.content,
      thought = excluded.thought,
      blocks_json = excluded.blocks_json,
      tool_calls_json = excluded.tool_calls_json,
      plan_json = excluded.plan_json,
      permissions_json = excluded.permissions_json,
      trace_json = excluded.trace_json,
      model_entry_id = excluded.model_entry_id,
      model_display_name = excluded.model_display_name,
      stop_reason = excluded.stop_reason,
      error = excluded.error`
  ).run(
    msg.id,
    msg.conversationId,
    msg.userId,
    msg.role,
    msg.content,
    msg.thought ?? null,
    msg.blocks ? JSON.stringify(msg.blocks) : null,
    msg.toolCalls ? JSON.stringify(msg.toolCalls) : null,
    msg.plan ? JSON.stringify(msg.plan) : null,
    msg.permissions ? JSON.stringify(msg.permissions) : null,
    msg.trace ? JSON.stringify(msg.trace) : null,
    msg.modelEntryId ?? null,
    msg.modelDisplayName ?? null,
    msg.stopReason ?? null,
    msg.error ?? null,
    msg.createdAt
  );
  return msg;
}

export function deleteUserMessagesFrom(conversationId: string, userId: string, createdAtInclusive: number): void {
  db.prepare('DELETE FROM messages WHERE conversation_id = ? AND user_id = ? AND created_at >= ?').run(
    conversationId,
    userId,
    createdAtInclusive
  );
}

// ---- Port Forwards ----
function mapPortForward(r: Record<string, unknown>): PortForward {
  return {
    id: String(r.id),
    userId: String(r.user_id),
    conversationId: String(r.conversation_id),
    containerName: String(r.container_name),
    containerPort: Number(r.container_port),
    label: String(r.label),
    publicAccess: Boolean(r.public_access),
    shareToken: String(r.share_token),
    status: r.status as 'active' | 'stopped',
    expiresAt: r.expires_at === null || r.expires_at === undefined ? null : Number(r.expires_at),
    createdAt: Number(r.created_at),
  };
}

export function pruneExpiredPortForwards(now = Date.now()): number {
  const res = db
    .prepare('DELETE FROM port_forwards WHERE expires_at IS NOT NULL AND expires_at <= ?')
    .run(now);
  return Number(res.changes);
}

export function listUserPortForwards(userId: string, conversationId?: string): PortForward[] {
  pruneExpiredPortForwards();
  const rows = (
    conversationId
      ? db
          .prepare('SELECT * FROM port_forwards WHERE user_id = ? AND conversation_id = ? ORDER BY created_at DESC')
          .all(userId, conversationId)
      : db.prepare('SELECT * FROM port_forwards WHERE user_id = ? ORDER BY created_at DESC').all(userId)
  ) as Array<Record<string, unknown>>;
  return rows.map(mapPortForward);
}

export function listAllPortForwards(): PortForward[] {
  pruneExpiredPortForwards();
  const rows = db.prepare('SELECT * FROM port_forwards ORDER BY created_at DESC').all() as Array<Record<string, unknown>>;
  return rows.map(mapPortForward);
}

export function getPortForwardById(id: string): PortForward | null {
  pruneExpiredPortForwards();
  const row = db.prepare('SELECT * FROM port_forwards WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? mapPortForward(row) : null;
}

export function createPortForward(input: {
  userId: string;
  conversationId: string;
  containerName: string;
  containerPort: number;
  label?: string;
  publicAccess?: boolean;
}): PortForward {
  pruneExpiredPortForwards();
  const id = `pf_${randomBytes(4).toString('hex')}`;
  const shareToken = randomBytes(12).toString('hex');
  const now = Date.now();
  const settings = getSiteSettings();
  const hours = Number(settings.portForwardRetentionHours ?? 6);
  const expiresAt = hours > 0 ? now + Math.round(hours * 3_600_000) : null;
  db.prepare(
    `INSERT INTO port_forwards (
      id, user_id, conversation_id, container_name, container_port, label, public_access, share_token, status, expires_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`
  ).run(
    id,
    input.userId,
    input.conversationId,
    input.containerName,
    input.containerPort,
    input.label?.trim() || `Port ${input.containerPort}`,
    input.publicAccess ? 1 : 0,
    shareToken,
    expiresAt,
    now
  );
  return getPortForwardById(id)!;
}

export function updatePortForward(
  id: string,
  patch: Partial<Pick<PortForward, 'publicAccess' | 'status' | 'label' | 'containerName'>>
): PortForward | null {
  const cur = getPortForwardById(id);
  if (!cur) return null;
  db.prepare(
    `UPDATE port_forwards SET public_access = ?, status = ?, label = ?, container_name = ? WHERE id = ?`
  ).run(
    (patch.publicAccess ?? cur.publicAccess) ? 1 : 0,
    patch.status ?? cur.status,
    patch.label ?? cur.label,
    patch.containerName ?? cur.containerName,
    id
  );
  return getPortForwardById(id);
}

export function deletePortForward(id: string): boolean {
  const res = db.prepare('DELETE FROM port_forwards WHERE id = ?').run(id);
  return res.changes > 0;
}

export function getUserWorkspaceDir(userId: string, conversationId: string): string {
  const safeUser = userId.replace(/[^a-zA-Z0-9_-]/g, '');
  const safeConv = conversationId.replace(/[^a-zA-Z0-9_-]/g, '');
  const dir = resolve(WORKSPACES_DIR, safeUser, safeConv);
  mkdirSync(dir, { recursive: true });
  return dir;
}

// ---- Artifacts (strictly scoped by user_id + conversation_id) ----
function mapArtifact(r: Record<string, unknown>): ArtifactItem {
  return {
    id: String(r.id),
    conversationId: String(r.conversation_id),
    userId: String(r.user_id),
    messageId: r.message_id ? String(r.message_id) : null,
    title: String(r.title),
    filePath: String(r.file_path),
    type: r.type as ArtifactType,
    language: r.language ? String(r.language) : null,
    content: String(r.content),
    version: Number(r.version),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

export function listConversationArtifacts(conversationId: string, userId: string): ArtifactItem[] {
  const rows = db
    .prepare('SELECT * FROM artifacts WHERE conversation_id = ? AND user_id = ? ORDER BY updated_at DESC')
    .all(conversationId, userId) as Array<Record<string, unknown>>;
  return rows.map(mapArtifact);
}

export function getConversationArtifact(
  artifactId: string,
  conversationId: string,
  userId: string
): ArtifactItem | null {
  const row = db
    .prepare('SELECT * FROM artifacts WHERE id = ? AND conversation_id = ? AND user_id = ?')
    .get(artifactId, conversationId, userId) as Record<string, unknown> | undefined;
  return row ? mapArtifact(row) : null;
}

export function upsertConversationArtifact(input: {
  id?: string;
  conversationId: string;
  userId: string;
  messageId?: string | null;
  title: string;
  filePath: string;
  type: ArtifactType;
  language?: string | null;
  content: string;
}): ArtifactItem {
  const now = Date.now();
  const existingById = input.id
    ? getConversationArtifact(input.id, input.conversationId, input.userId)
    : null;
  const existingByPath = !existingById
    ? (db
        .prepare('SELECT * FROM artifacts WHERE conversation_id = ? AND user_id = ? AND file_path = ?')
        .get(input.conversationId, input.userId, input.filePath) as Record<string, unknown> | undefined)
    : undefined;
  const existing = existingById || (existingByPath ? mapArtifact(existingByPath) : null);

  if (existing) {
    const nextVersion = existing.version + 1;
    db.prepare(
      `UPDATE artifacts SET
        message_id = ?,
        title = ?,
        file_path = ?,
        type = ?,
        language = ?,
        content = ?,
        version = ?,
        updated_at = ?
      WHERE id = ? AND conversation_id = ? AND user_id = ?`
    ).run(
      input.messageId ?? existing.messageId ?? null,
      input.title.trim() || existing.title,
      input.filePath,
      input.type,
      input.language ?? existing.language ?? null,
      input.content,
      nextVersion,
      now,
      existing.id,
      input.conversationId,
      input.userId
    );
    return getConversationArtifact(existing.id, input.conversationId, input.userId)!;
  }

  const id = input.id?.trim() || `art_${randomBytes(5).toString('hex')}`;
  db.prepare(
    `INSERT INTO artifacts (
      id, conversation_id, user_id, message_id, title, file_path, type, language, content, version, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
  ).run(
    id,
    input.conversationId,
    input.userId,
    input.messageId ?? null,
    input.title.trim() || input.filePath.split('/').pop() || 'Artifact',
    input.filePath,
    input.type,
    input.language ?? null,
    input.content,
    now,
    now
  );
  return getConversationArtifact(id, input.conversationId, input.userId)!;
}

export function deleteConversationArtifact(
  artifactId: string,
  conversationId: string,
  userId: string
): boolean {
  const res = db
    .prepare('DELETE FROM artifacts WHERE id = ? AND conversation_id = ? AND user_id = ?')
    .run(artifactId, conversationId, userId);
  return res.changes > 0;
}

// ---- Custom MCP Servers (Admin configured + Per-user encrypted auth) ----
export interface DecryptedSharedMcpSecrets {
  bearerToken?: string;
  apiKey?: string;
  headerName?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
}

export interface DecryptedMcpOAuthConfig {
  authorizationUrl?: string;
  tokenUrl?: string;
  clientId?: string;
  clientSecret?: string;
  scopes?: string;
  usePkce?: boolean;
  autoDiscover?: boolean;
}

export interface StoredUserMcpCreds {
  values?: Record<string, string>;
  accessToken?: string;
  refreshToken?: string;
  tokenType?: string;
  expiresAt?: number;
  scope?: string;
  accountLabel?: string;
}

function sanitizeMcpId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || `mcp-${randomBytes(3).toString('hex')}`;
}

function parseJsonSafe<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapMcpServer(
  r: Record<string, unknown>,
  includeSecrets: boolean
): McpServerConfig & {
  _decryptedSharedSecret?: DecryptedSharedMcpSecrets | null;
  _decryptedOAuthConfig?: DecryptedMcpOAuthConfig | null;
} {
  const rawShared = decryptSecret(r.shared_secret_enc ? String(r.shared_secret_enc) : null);
  const parsedShared = rawShared ? parseJsonSafe<DecryptedSharedMcpSecrets | null>(rawShared, null) : null;

  const rawOAuth = decryptSecret(r.oauth_config_enc ? String(r.oauth_config_enc) : null);
  const parsedOAuth = rawOAuth ? parseJsonSafe<DecryptedMcpOAuthConfig | null>(rawOAuth, null) : null;

  const accessScope = normalizeAccessScope(r.access_scope, Boolean(r.enabled));
  const id = String(r.id);
  const countRow = db
    .prepare("SELECT COUNT(*) AS cnt FROM user_mcp_credentials WHERE server_id = ? AND status = 'connected'")
    .get(id) as { cnt: number } | undefined;

  const sharedHasSecret = Boolean(
    parsedShared &&
      (parsedShared.bearerToken ||
        parsedShared.apiKey ||
        (parsedShared.headers && Object.keys(parsedShared.headers).length > 0) ||
        (parsedShared.env && Object.keys(parsedShared.env).length > 0))
  );

  const sanitizedOAuth: McpOAuthConfigInput | null = parsedOAuth
    ? {
        authorizationUrl: parsedOAuth.authorizationUrl || '',
        tokenUrl: parsedOAuth.tokenUrl || '',
        clientId: parsedOAuth.clientId || '',
        scopes: parsedOAuth.scopes || '',
        usePkce: parsedOAuth.usePkce !== false,
        autoDiscover: parsedOAuth.autoDiscover !== false,
        hasClientSecret: Boolean(parsedOAuth.clientSecret),
        ...(includeSecrets ? { clientSecret: parsedOAuth.clientSecret } : {}),
      }
    : null;

  const sanitizedShared: McpSharedSecretInput | null = parsedShared
    ? includeSecrets
      ? { ...parsedShared, hasSecret: sharedHasSecret }
      : {
          headerName: parsedShared.headerName,
          hasSecret: sharedHasSecret,
        }
    : null;

  return {
    id,
    name: String(r.name),
    description: r.description ? String(r.description) : '',
    transport: (r.transport as McpServerTransport) || 'http',
    url: r.url ? String(r.url) : null,
    command: r.command ? String(r.command) : null,
    args: parseJsonSafe<string[]>(r.args_json, []),
    headers: parseJsonSafe<Record<string, string>>(r.headers_json, {}),
    env: parseJsonSafe<Record<string, string>>(r.env_json, {}),
    authMode: (r.auth_mode as McpServerAuthMode) || 'none',
    credentialFields: parseJsonSafe<McpCredentialField[]>(r.credential_fields_json, []),
    oauthConfig: sanitizedOAuth,
    sharedSecret: sanitizedShared,
    accessScope,
    enabled: Boolean(r.enabled) && accessScope !== 'hidden',
    defaultEnabled: r.default_enabled === undefined ? true : Boolean(r.default_enabled),
    lastStatus: (r.last_status as McpServerConfig['lastStatus']) || 'unknown',
    lastError: r.last_error ? String(r.last_error) : null,
    lastTools: parseJsonSafe<McpToolSummary[]>(r.last_tools_json, []),
    connectedUsersCount: Number(countRow?.cnt || 0),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    ...(includeSecrets
      ? {
          _decryptedSharedSecret: parsedShared,
          _decryptedOAuthConfig: parsedOAuth,
        }
      : {}),
  };
}

export function listAllMcpServers(includeSecrets = false): McpServerConfig[] {
  const rows = db
    .prepare('SELECT * FROM mcp_servers ORDER BY created_at ASC')
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => mapMcpServer(r, includeSecrets));
}

export function getMcpServer(
  id: string,
  includeSecrets = false
): ReturnType<typeof mapMcpServer> | null {
  const row = db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? mapMcpServer(row, includeSecrets) : null;
}

export function canUserAccessMcpServer(
  userRole: UserRole,
  server: McpServerConfig | null | undefined
): boolean {
  if (!server || !server.enabled || server.accessScope === 'hidden') return false;
  if (server.accessScope === 'admin_only' && userRole !== 'admin') return false;
  return true;
}

export function upsertMcpServer(
  input: Partial<McpServerConfig> & { name: string }
): McpServerConfig {
  const now = Date.now();
  const id = input.id?.trim() ? sanitizeMcpId(input.id) : sanitizeMcpId(input.name);
  const existing = getMcpServer(id, true);

  let nextShared = existing?._decryptedSharedSecret ?? null;
  if (input.sharedSecret !== undefined) {
    if (input.sharedSecret === null) {
      nextShared = null;
    } else {
      nextShared = {
        bearerToken:
          input.sharedSecret.bearerToken !== undefined
            ? input.sharedSecret.bearerToken.trim() || undefined
            : existing?._decryptedSharedSecret?.bearerToken,
        apiKey:
          input.sharedSecret.apiKey !== undefined
            ? input.sharedSecret.apiKey.trim() || undefined
            : existing?._decryptedSharedSecret?.apiKey,
        headerName:
          input.sharedSecret.headerName !== undefined
            ? input.sharedSecret.headerName.trim() || undefined
            : existing?._decryptedSharedSecret?.headerName,
        headers:
          input.sharedSecret.headers !== undefined
            ? input.sharedSecret.headers
            : existing?._decryptedSharedSecret?.headers,
        env:
          input.sharedSecret.env !== undefined
            ? input.sharedSecret.env
            : existing?._decryptedSharedSecret?.env,
      };
    }
  }

  let nextOAuth = existing?._decryptedOAuthConfig ?? null;
  if (input.oauthConfig !== undefined) {
    if (input.oauthConfig === null) {
      nextOAuth = null;
    } else {
      nextOAuth = {
        authorizationUrl:
          input.oauthConfig.authorizationUrl !== undefined
            ? input.oauthConfig.authorizationUrl.trim() || undefined
            : existing?._decryptedOAuthConfig?.authorizationUrl,
        tokenUrl:
          input.oauthConfig.tokenUrl !== undefined
            ? input.oauthConfig.tokenUrl.trim() || undefined
            : existing?._decryptedOAuthConfig?.tokenUrl,
        clientId:
          input.oauthConfig.clientId !== undefined
            ? input.oauthConfig.clientId.trim() || undefined
            : existing?._decryptedOAuthConfig?.clientId,
        clientSecret:
          input.oauthConfig.clientSecret !== undefined && input.oauthConfig.clientSecret !== ''
            ? input.oauthConfig.clientSecret
            : existing?._decryptedOAuthConfig?.clientSecret,
        scopes:
          input.oauthConfig.scopes !== undefined
            ? input.oauthConfig.scopes.trim() || undefined
            : existing?._decryptedOAuthConfig?.scopes,
        usePkce:
          input.oauthConfig.usePkce !== undefined
            ? input.oauthConfig.usePkce
            : existing?._decryptedOAuthConfig?.usePkce ?? true,
        autoDiscover:
          input.oauthConfig.autoDiscover !== undefined
            ? input.oauthConfig.autoDiscover
            : existing?._decryptedOAuthConfig?.autoDiscover ?? true,
      };
    }
  }

  const accessScope = normalizeAccessScope(
    input.accessScope ?? existing?.accessScope ?? 'all',
    input.enabled ?? existing?.enabled ?? true
  );
  const enabledInt = accessScope !== 'hidden' && (input.enabled ?? existing?.enabled ?? true) ? 1 : 0;

  db.prepare(
    `INSERT INTO mcp_servers (
      id, name, description, transport, url, command, args_json, headers_json, env_json,
      auth_mode, shared_secret_enc, credential_fields_json, oauth_config_enc,
      access_scope, enabled, default_enabled, last_status, last_error, last_tools_json,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      description = excluded.description,
      transport = excluded.transport,
      url = excluded.url,
      command = excluded.command,
      args_json = excluded.args_json,
      headers_json = excluded.headers_json,
      env_json = excluded.env_json,
      auth_mode = excluded.auth_mode,
      shared_secret_enc = excluded.shared_secret_enc,
      credential_fields_json = excluded.credential_fields_json,
      oauth_config_enc = excluded.oauth_config_enc,
      access_scope = excluded.access_scope,
      enabled = excluded.enabled,
      default_enabled = excluded.default_enabled,
      last_status = excluded.last_status,
      last_error = excluded.last_error,
      last_tools_json = excluded.last_tools_json,
      updated_at = excluded.updated_at`
  ).run(
    id,
    input.name.trim(),
    (input.description ?? existing?.description ?? '').trim(),
    input.transport ?? existing?.transport ?? 'http',
    input.url !== undefined ? input.url?.trim() || null : existing?.url ?? null,
    input.command !== undefined ? input.command?.trim() || null : existing?.command ?? null,
    JSON.stringify(input.args ?? existing?.args ?? []),
    JSON.stringify(input.headers ?? existing?.headers ?? {}),
    JSON.stringify(input.env ?? existing?.env ?? {}),
    input.authMode ?? existing?.authMode ?? 'none',
    nextShared ? encryptSecret(JSON.stringify(nextShared)) : null,
    JSON.stringify(input.credentialFields ?? existing?.credentialFields ?? []),
    nextOAuth ? encryptSecret(JSON.stringify(nextOAuth)) : null,
    accessScope,
    enabledInt,
    (input.defaultEnabled ?? existing?.defaultEnabled ?? true) ? 1 : 0,
    input.lastStatus ?? existing?.lastStatus ?? 'unknown',
    input.lastError !== undefined ? input.lastError : existing?.lastError ?? null,
    JSON.stringify(input.lastTools ?? existing?.lastTools ?? []),
    existing?.createdAt ?? now,
    now
  );

  return getMcpServer(id, false)!;
}

export function deleteMcpServer(id: string): boolean {
  const res = db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(id);
  return res.changes > 0;
}

export function updateMcpServerProbeStatus(
  id: string,
  status: 'unknown' | 'connected' | 'error',
  tools: McpToolSummary[],
  error: string | null = null
): void {
  db.prepare(
    `UPDATE mcp_servers SET last_status = ?, last_tools_json = ?, last_error = ?, updated_at = ? WHERE id = ?`
  ).run(status, JSON.stringify(tools), error, Date.now(), id);
}

export function getUserMcpCredential(
  userId: string,
  serverId: string
): {
  status: 'connected' | 'expired' | 'error';
  accountLabel: string | null;
  disabled: boolean;
  creds: StoredUserMcpCreds | null;
  updatedAt: number;
} | null {
  const row = db
    .prepare('SELECT * FROM user_mcp_credentials WHERE user_id = ? AND server_id = ?')
    .get(userId, serverId) as Record<string, unknown> | undefined;
  if (!row) return null;
  const rawEnc = decryptSecret(row.credentials_enc ? String(row.credentials_enc) : null);
  const creds = rawEnc ? parseJsonSafe<StoredUserMcpCreds | null>(rawEnc, null) : null;
  return {
    status: (row.status as 'connected' | 'expired' | 'error') || 'connected',
    accountLabel: row.account_label ? String(row.account_label) : null,
    disabled: Boolean(row.disabled),
    creds,
    updatedAt: Number(row.updated_at),
  };
}

export function upsertUserMcpCredential(input: {
  userId: string;
  serverId: string;
  creds?: StoredUserMcpCreds | null;
  status?: 'connected' | 'expired' | 'error';
  accountLabel?: string | null;
  disabled?: boolean;
}): void {
  const now = Date.now();
  const existing = getUserMcpCredential(input.userId, input.serverId);
  const id = `umcp_${input.userId}_${input.serverId}`;
  const nextCreds = input.creds !== undefined ? input.creds : existing?.creds ?? null;
  const enc = nextCreds ? encryptSecret(JSON.stringify(nextCreds)) : null;
  db.prepare(
    `INSERT INTO user_mcp_credentials (
      id, user_id, server_id, credentials_enc, status, account_label, disabled, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, server_id) DO UPDATE SET
      credentials_enc = excluded.credentials_enc,
      status = excluded.status,
      account_label = excluded.account_label,
      disabled = excluded.disabled,
      updated_at = excluded.updated_at`
  ).run(
    id,
    input.userId,
    input.serverId,
    enc,
    input.status ?? existing?.status ?? 'connected',
    input.accountLabel !== undefined ? input.accountLabel : existing?.accountLabel ?? null,
    (input.disabled ?? existing?.disabled ?? false) ? 1 : 0,
    now,
    now
  );
}

export function deleteUserMcpCredential(userId: string, serverId: string): boolean {
  const res = db
    .prepare('DELETE FROM user_mcp_credentials WHERE user_id = ? AND server_id = ?')
    .run(userId, serverId);
  return res.changes > 0;
}

export function listUserMcpServers(userId: string, userRole: UserRole): UserMcpServerView[] {
  if (!getSiteSettings().customMcpEnabled) return [];
  const servers = listAllMcpServers(false).filter((s) => canUserAccessMcpServer(userRole, s));
  return servers.map((s) => {
    const userRow = getUserMcpCredential(userId, s.id);
    let userStatus: UserMcpServerView['userStatus'] = 'needs_setup';
    if (s.authMode === 'none' || s.authMode === 'pre_authenticated') {
      userStatus = s.lastStatus === 'error' ? 'error' : 'ready_shared';
    } else if (userRow && userRow.creds) {
      userStatus = userRow.status;
    }
    const defaultFields: McpCredentialField[] =
      s.authMode === 'user_credentials' && (!s.credentialFields || s.credentialFields.length === 0)
        ? [
            {
              key: 'bearerToken',
              label: 'API Key / Bearer Token',
              target: 'bearer',
              secret: true,
              placeholder: 'Paste your token or API key',
              required: true,
            },
          ]
        : s.credentialFields ?? [];

    return {
      id: s.id,
      name: s.name,
      description: s.description,
      transport: s.transport,
      authMode: s.authMode,
      credentialFields: defaultFields,
      defaultEnabled: s.defaultEnabled,
      userStatus,
      accountLabel: userRow?.accountLabel ?? null,
      userDisabled: userRow?.disabled ?? !s.defaultEnabled,
      tools: s.lastTools ?? [],
      lastError: s.lastError ?? null,
    };
  });
}

// ---- Agents & Attached Knowledge Files ----
const DEFAULT_AGENT_TOOLS: AgentToolsConfig = {
  workspaceRead: true,
  workspaceWrite: true,
  terminal: true,
  ports: true,
  artifacts: true,
  mcpServerIds: null,
};

function normalizeAgentTools(raw: unknown): AgentToolsConfig {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    workspaceRead: obj.workspaceRead !== undefined ? Boolean(obj.workspaceRead) : true,
    workspaceWrite: obj.workspaceWrite !== undefined ? Boolean(obj.workspaceWrite) : true,
    terminal: obj.terminal !== undefined ? Boolean(obj.terminal) : true,
    ports: obj.ports !== undefined ? Boolean(obj.ports) : true,
    artifacts: obj.artifacts !== undefined ? Boolean(obj.artifacts) : true,
    mcpServerIds: Array.isArray(obj.mcpServerIds)
      ? obj.mcpServerIds.filter((x): x is string => typeof x === 'string')
      : null,
  };
}

function getAgentFilesRoot(agentId: string): string {
  const safe = agentId.replace(/[^a-zA-Z0-9_-]/g, '');
  const dir = resolve(AGENT_FILES_DIR, safe);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function listAgentFiles(agentId: string): AgentFileInfo[] {
  const rows = db
    .prepare('SELECT * FROM agent_files WHERE agent_id = ? ORDER BY created_at ASC')
    .all(agentId) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    agentId: String(r.agent_id),
    filename: String(r.filename),
    size: Number(r.size),
    mimeType: String(r.mime_type || 'application/octet-stream'),
    createdAt: Number(r.created_at),
  }));
}

export function getAgentFileHostPath(fileId: string, agentId: string): {
  info: AgentFileInfo;
  hostPath: string;
} | null {
  const row = db
    .prepare('SELECT * FROM agent_files WHERE id = ? AND agent_id = ?')
    .get(fileId, agentId) as Record<string, unknown> | undefined;
  if (!row) return null;
  const hostPath = resolve(getAgentFilesRoot(agentId), String(row.stored_name));
  if (!existsSync(hostPath)) return null;
  return {
    info: {
      id: String(row.id),
      agentId: String(row.agent_id),
      filename: String(row.filename),
      size: Number(row.size),
      mimeType: String(row.mime_type || 'application/octet-stream'),
      createdAt: Number(row.created_at),
    },
    hostPath,
  };
}

export function saveAgentFile(input: {
  agentId: string;
  filename: string;
  mimeType: string;
  data: Buffer;
}): AgentFileInfo {
  const safeName = basename(input.filename.replace(/\\/g, '/')).replace(/[\0<>:"|?*]/g, '').trim();
  if (!safeName || safeName === '.' || safeName === '..') {
    throw new Error('Invalid filename');
  }
  const now = Date.now();
  const dir = getAgentFilesRoot(input.agentId);
  const existing = db
    .prepare('SELECT id, stored_name FROM agent_files WHERE agent_id = ? AND filename = ?')
    .get(input.agentId, safeName) as { id: string; stored_name: string } | undefined;

  const id = existing?.id ?? `agf_${randomBytes(6).toString('hex')}`;
  const storedName = existing?.stored_name ?? `${id}_${safeName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
  writeFileSync(resolve(dir, storedName), input.data);

  db.prepare(
    `INSERT INTO agent_files (id, agent_id, filename, stored_name, size, mime_type, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       size = excluded.size,
       mime_type = excluded.mime_type,
       created_at = excluded.created_at`
  ).run(id, input.agentId, safeName, storedName, input.data.length, input.mimeType || 'application/octet-stream', now);

  return {
    id,
    agentId: input.agentId,
    filename: safeName,
    size: input.data.length,
    mimeType: input.mimeType || 'application/octet-stream',
    createdAt: now,
  };
}

export function deleteAgentFile(fileId: string, agentId: string): boolean {
  const row = db
    .prepare('SELECT stored_name FROM agent_files WHERE id = ? AND agent_id = ?')
    .get(fileId, agentId) as { stored_name: string } | undefined;
  if (!row) return false;
  try {
    rmSync(resolve(getAgentFilesRoot(agentId), row.stored_name), { force: true });
  } catch {
    // ignore
  }
  const res = db.prepare('DELETE FROM agent_files WHERE id = ? AND agent_id = ?').run(fileId, agentId);
  return res.changes > 0;
}

function mapAgent(r: Record<string, unknown>): AgentConfig {
  const id = String(r.id);
  const baseModelId = String(r.base_model_id);
  const baseModel = getModelEntry(baseModelId);
  const accessScope = normalizeAccessScope(r.access_scope, Boolean(r.enabled));
  return {
    id,
    ownerUserId: String(r.owner_user_id),
    isGlobal: Boolean(r.is_global),
    accessScope,
    name: String(r.name),
    description: r.description ? String(r.description) : '',
    iconKey: (r.icon_key as ModelIconKey) || 'agent',
    providerGroup: r.provider_group ? String(r.provider_group) : null,
    baseModelId,
    baseModelDisplayName: baseModel?.displayName,
    systemPrompt: r.system_prompt ? String(r.system_prompt) : '',
    temperature: r.temperature !== null && r.temperature !== undefined ? Number(r.temperature) : null,
    defaultThinkingLevel: r.default_thinking_level
      ? (String(r.default_thinking_level) as ThinkingLevel)
      : null,
    thinkingLevels: baseModel?.thinkingLevels ?? null,
    enabledTools: normalizeAgentTools(parseJsonSafe(r.enabled_tools_json, DEFAULT_AGENT_TOOLS)),
    enabled: Boolean(r.enabled) && accessScope !== 'hidden',
    files: listAgentFiles(id),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

export function getAgentById(id: string): AgentConfig | null {
  const row = db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? mapAgent(row) : null;
}

export function listGlobalAgents(): AgentConfig[] {
  const rows = db
    .prepare('SELECT * FROM agents WHERE is_global = 1 ORDER BY updated_at DESC')
    .all() as Array<Record<string, unknown>>;
  return rows.map(mapAgent);
}

export function listUserOwnedAgents(userId: string): AgentConfig[] {
  const rows = db
    .prepare('SELECT * FROM agents WHERE owner_user_id = ? AND is_global = 0 ORDER BY updated_at DESC')
    .all(userId) as Array<Record<string, unknown>>;
  return rows.map(mapAgent);
}

export function upsertAgent(input: {
  id?: string;
  ownerUserId: string;
  isGlobal: boolean;
  accessScope?: ModelAccessScope;
  name: string;
  description?: string;
  iconKey?: ModelIconKey;
  providerGroup?: string | null;
  baseModelId: string;
  systemPrompt?: string;
  temperature?: number | null;
  defaultThinkingLevel?: ThinkingLevel | null;
  enabledTools?: AgentToolsConfig;
  enabled?: boolean;
}): AgentConfig {
  const existing = input.id ? getAgentById(input.id) : null;
  const id = existing?.id ?? input.id ?? `agent_${randomBytes(6).toString('hex')}`;
  const now = Date.now();
  const accessScope = normalizeAccessScope(
    input.accessScope ?? existing?.accessScope ?? 'all',
    input.enabled ?? existing?.enabled ?? true
  );
  const enabledInt =
    accessScope !== 'hidden' && (input.enabled ?? existing?.enabled ?? true) ? 1 : 0;
  const tools = normalizeAgentTools(input.enabledTools ?? existing?.enabledTools ?? DEFAULT_AGENT_TOOLS);

  db.prepare(
    `INSERT INTO agents (
      id, owner_user_id, is_global, access_scope, name, description, icon_key, provider_group,
      base_model_id, system_prompt, temperature, default_thinking_level, enabled_tools_json,
      enabled, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      is_global = excluded.is_global,
      access_scope = excluded.access_scope,
      name = excluded.name,
      description = excluded.description,
      icon_key = excluded.icon_key,
      provider_group = excluded.provider_group,
      base_model_id = excluded.base_model_id,
      system_prompt = excluded.system_prompt,
      temperature = excluded.temperature,
      default_thinking_level = excluded.default_thinking_level,
      enabled_tools_json = excluded.enabled_tools_json,
      enabled = excluded.enabled,
      updated_at = excluded.updated_at`
  ).run(
    id,
    existing?.ownerUserId ?? input.ownerUserId,
    input.isGlobal ? 1 : 0,
    accessScope,
    input.name.trim() || 'Untitled Agent',
    (input.description ?? existing?.description ?? '').trim(),
    input.iconKey ?? existing?.iconKey ?? 'agent',
    input.providerGroup !== undefined
      ? input.providerGroup?.trim() || null
      : existing?.providerGroup ?? null,
    input.baseModelId,
    input.systemPrompt !== undefined ? input.systemPrompt : existing?.systemPrompt ?? '',
    input.temperature !== undefined ? input.temperature : existing?.temperature ?? null,
    input.defaultThinkingLevel !== undefined
      ? input.defaultThinkingLevel
      : existing?.defaultThinkingLevel ?? null,
    JSON.stringify(tools),
    enabledInt,
    existing?.createdAt ?? now,
    now
  );

  return getAgentById(id)!;
}

export function deleteAgent(id: string): boolean {
  try {
    rmSync(resolve(AGENT_FILES_DIR, id.replace(/[^a-zA-Z0-9_-]/g, '')), {
      recursive: true,
      force: true,
    });
  } catch {
    // ignore
  }
  const res = db.prepare('DELETE FROM agents WHERE id = ?').run(id);
  return res.changes > 0;
}

// ---- Per-User Model & Agent Visibility ----
export function listUserHiddenModelIds(userId: string): string[] {
  const rows = db
    .prepare('SELECT entry_id FROM user_hidden_models WHERE user_id = ? ORDER BY created_at ASC')
    .all(userId) as Array<{ entry_id: string }>;
  return rows.map((r) => r.entry_id);
}

export function setUserModelHidden(userId: string, entryId: string, hidden: boolean): string[] {
  if (hidden) {
    db.prepare(
      'INSERT OR IGNORE INTO user_hidden_models (user_id, entry_id, created_at) VALUES (?, ?, ?)'
    ).run(userId, entryId, Date.now());
  } else {
    db.prepare('DELETE FROM user_hidden_models WHERE user_id = ? AND entry_id = ?').run(
      userId,
      entryId
    );
  }
  return listUserHiddenModelIds(userId);
}

export function setUserHiddenModelIds(userId: string, entryIds: string[]): string[] {
  const unique = Array.from(new Set(entryIds.filter((id) => typeof id === 'string' && id.trim())));
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM user_hidden_models WHERE user_id = ?').run(userId);
    const stmt = db.prepare(
      'INSERT INTO user_hidden_models (user_id, entry_id, created_at) VALUES (?, ?, ?)'
    );
    const now = Date.now();
    for (const id of unique) {
      stmt.run(userId, id, now);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return listUserHiddenModelIds(userId);
}

export function canUserAccessAgent(
  userId: string,
  userRole: UserRole,
  agent: AgentConfig | null | undefined
): {
  allowed: boolean;
  baseModel: ModelEntry | null;
  provider: ProviderConfig | null;
} {
  if (!agent || !agent.enabled || agent.accessScope === 'hidden') {
    return { allowed: false, baseModel: null, provider: null };
  }
  if (!getSiteSettings().customAgentsEnabled && !agent.isGlobal) {
    return { allowed: false, baseModel: null, provider: null };
  }
  const baseModel = getModelEntry(agent.baseModelId);
  const provider = baseModel ? getProvider(baseModel.providerId) : null;
  if (!baseModel || !provider || !provider.enabled || !baseModel.enabled || baseModel.accessScope === 'hidden') {
    return { allowed: false, baseModel: null, provider: null };
  }

  if (agent.isGlobal) {
    if (agent.accessScope === 'admin_only' && userRole !== 'admin') {
      return { allowed: false, baseModel: null, provider: null };
    }
    return { allowed: true, baseModel, provider };
  }

  if (agent.ownerUserId !== userId) {
    return { allowed: false, baseModel: null, provider: null };
  }
  if (!canUserAccessModel(userRole, baseModel, provider)) {
    return { allowed: false, baseModel: null, provider: null };
  }
  return { allowed: true, baseModel, provider };
}

export function listUserModelsAndAgents(
  userId: string,
  userRole: UserRole,
  includeHidden = false
): UserModelOption[] {
  const hiddenSet = new Set(listUserHiddenModelIds(userId));
  const baseModels: UserModelOption[] = listUserModels(userRole).map((m) => ({
    ...m,
    kind: 'model',
    isHidden: hiddenSet.has(m.id),
  }));

  const agentRows = db
    .prepare(
      `SELECT * FROM agents
       WHERE (is_global = 1 OR owner_user_id = ?)
       ORDER BY is_global ASC, updated_at DESC`
    )
    .all(userId) as Array<Record<string, unknown>>;

  const agentOptions: UserModelOption[] = [];
  for (const row of agentRows) {
    const ag = mapAgent(row);
    const check = canUserAccessAgent(userId, userRole, ag);
    if (!check.allowed || !check.baseModel) continue;
    agentOptions.push({
      id: ag.id,
      displayName: ag.name,
      iconKey: ag.iconKey,
      providerGroup: ag.isGlobal ? ag.providerGroup || 'Shared Agents' : 'Your Agents',
      description: ag.description || `Agent · ${check.baseModel.displayName}`,
      thinkingLevels: check.baseModel.thinkingLevels ?? null,
      defaultThinkingLevel: ag.defaultThinkingLevel ?? check.baseModel.defaultThinkingLevel ?? null,
      accessScope: ag.accessScope,
      kind: 'agent',
      agentId: ag.id,
      baseModelId: ag.baseModelId,
      isGlobalAgent: ag.isGlobal,
      isHidden: hiddenSet.has(ag.id),
    });
  }

  const combined = [...agentOptions, ...baseModels];
  return includeHidden ? combined : combined.filter((item) => !item.isHidden);
}

export function resolveModelOrAgentForUser(
  entryId: string,
  userId: string,
  userRole: UserRole
): {
  modelEntry: ModelEntry;
  provider: ProviderConfig;
  agent: AgentConfig | null;
} | null {
  const direct = getModelEntry(entryId);
  if (direct) {
    const provider = getProvider(direct.providerId);
    if (!canUserAccessModel(userRole, direct, provider)) return null;
    return { modelEntry: direct, provider: provider!, agent: null };
  }

  const ag = getAgentById(entryId);
  if (!ag) return null;
  const check = canUserAccessAgent(userId, userRole, ag);
  if (!check.allowed || !check.baseModel || !check.provider) return null;

  const mergedSystem = [check.baseModel.systemPrompt?.trim() || '', ag.systemPrompt.trim()]
    .filter(Boolean)
    .join('\n\n');

  const effectiveModel: ModelEntry = {
    ...check.baseModel,
    displayName: ag.name,
    systemPrompt: mergedSystem || null,
    temperature: ag.temperature ?? check.baseModel.temperature ?? null,
    defaultThinkingLevel: ag.defaultThinkingLevel ?? check.baseModel.defaultThinkingLevel ?? null,
  };

  return { modelEntry: effectiveModel, provider: check.provider, agent: ag };
}
