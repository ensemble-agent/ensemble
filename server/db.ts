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
  AcpCommandInfo,
  AdminUserSummary,
  AgentConfig,
  AgentFileInfo,
  AgentToolsConfig,
  ApiFormat,
  ArtifactItem,
  ArtifactType,
  ChatAttachment,
  ChatMessage,
  ChatShareMode,
  ContainerLifecycleStatus,
  ConversationSearchResult,
  LogLevel,
  Conversation,
  CustomPrompt,
  CustomSkill,
  McpCredentialField,
  McpMarketplaceItem,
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
  Project,
  ProviderAccount,
  ProviderConfig,
  SpeechApiPreset,
  SpeechEngineMode,
  SiteSettings,
  ThinkingLevel,
  UserMcpServerView,
  UserModelOption,
  UserPublic,
  UserRole,
  UserVoicePreferences,
  WebSearchProviderName,
} from '../shared/types.js';
import { formatModelDisplayName, inferModelIcon } from './model-utils.js';
import { sortThinkingLevels } from '../shared/model-providers.js';
import { decryptSecret, encryptSecret } from './auth.js';
import {
  normalizePermissionPolicy,
  resolveEffectivePermissionSettings,
} from '../shared/permissions.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const oneUp = resolve(__dirname, '..');
const repoRoot = basename(oneUp) === 'dist' ? resolve(__dirname, '../..') : oneUp;
export const defaultProjectRoot = process.env.ENSEMBLE_PROJECT_ROOT || repoRoot;
export const DATA_DIR = resolve(process.env.ENSEMBLE_DATA_DIR || resolve(defaultProjectRoot, 'data'));
export const WORKSPACES_DIR = resolve(DATA_DIR, 'workspaces');
export const ACCOUNTS_DIR = resolve(DATA_DIR, 'accounts');
export const TOOLS_DIR = resolve(DATA_DIR, 'tools');
export const AGENT_FILES_DIR = resolve(DATA_DIR, 'agent-files');
export const PROJECTS_DIR = resolve(DATA_DIR, 'projects');
export const DEFAULT_SESSION_IMAGE =
  process.env.ENSEMBLE_SESSION_IMAGE || 'ghcr.io/ensemble-agent/ensemble-acp-session:latest';

mkdirSync(DATA_DIR, { recursive: true });
mkdirSync(WORKSPACES_DIR, { recursive: true });
mkdirSync(ACCOUNTS_DIR, { recursive: true });
mkdirSync(TOOLS_DIR, { recursive: true });
mkdirSync(AGENT_FILES_DIR, { recursive: true });
mkdirSync(PROJECTS_DIR, { recursive: true });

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
    default_container_image TEXT NOT NULL DEFAULT 'ghcr.io/ensemble-agent/ensemble-acp-session:latest',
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

  CREATE TABLE IF NOT EXISTS app_flags (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

export function getAppFlag(key: string): string | null {
  const row = db.prepare('SELECT value FROM app_flags WHERE key = ?').get(key) as { value?: string } | undefined;
  return typeof row?.value === 'string' ? row.value : null;
}

export function setAppFlag(key: string, value: string): void {
  db.prepare(
    `INSERT INTO app_flags (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, value);
}

export function hasAppFlag(key: string): boolean {
  return getAppFlag(key) !== null;
}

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
ensureColumn('providers', 'cached_commands_json', 'TEXT');
ensureColumn('providers', 'context_window_tokens', 'INTEGER');
ensureColumn('provider_accounts', 'auth_state', "TEXT DEFAULT 'unknown'");
ensureColumn('provider_accounts', 'auth_methods_json', 'TEXT');
ensureColumn('provider_accounts', 'auth_accounts_json', 'TEXT');
ensureColumn('models', 'system_prompt', 'TEXT');
ensureColumn('models', 'temperature', 'REAL');
ensureColumn('models', 'thinking_levels_json', 'TEXT');
ensureColumn('models', 'default_thinking_level', 'TEXT');
ensureColumn('models', 'context_window_tokens', 'INTEGER');
ensureColumn('conversations', 'thinking_level', 'TEXT');
ensureColumn('conversations', 'compaction_summary', 'TEXT');
ensureColumn('conversations', 'compacted_before_at', 'INTEGER');
ensureColumn('conversations', 'compacted_count', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('conversations', 'last_compacted_at', 'INTEGER');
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
ensureColumn('site_settings', 'tasks_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'custom_prompts_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'custom_skills_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'projects_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'mcp_marketplace_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'user_custom_mcp_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'allow_user_internal_mcp_urls', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('site_settings', 'context_indicator_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'default_context_window_tokens', 'INTEGER NOT NULL DEFAULT 128000');
ensureColumn('site_settings', 'auto_compact_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'auto_compact_threshold_percent', 'INTEGER NOT NULL DEFAULT 80');
ensureColumn('site_settings', 'voice_input_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'tts_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'stt_mode', "TEXT NOT NULL DEFAULT 'web'");
ensureColumn('site_settings', 'stt_preset', "TEXT NOT NULL DEFAULT 'groqcloud'");
ensureColumn('site_settings', 'stt_base_url', "TEXT NOT NULL DEFAULT ''");
ensureColumn('site_settings', 'stt_model', "TEXT NOT NULL DEFAULT ''");
ensureColumn('site_settings', 'stt_api_key_enc', 'TEXT');
ensureColumn('site_settings', 'tts_mode', "TEXT NOT NULL DEFAULT 'web'");
ensureColumn('site_settings', 'tts_preset', "TEXT NOT NULL DEFAULT 'groqcloud'");
ensureColumn('site_settings', 'tts_base_url', "TEXT NOT NULL DEFAULT ''");
ensureColumn('site_settings', 'tts_model', "TEXT NOT NULL DEFAULT ''");
ensureColumn('site_settings', 'tts_voice', "TEXT NOT NULL DEFAULT 'alloy'");
ensureColumn('site_settings', 'tts_api_key_enc', 'TEXT');
ensureColumn('site_settings', 'live_voice_enabled', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('site_settings', 'live_voice_camera_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'live_voice_auto_approve_permissions', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'live_voice_preset', "TEXT NOT NULL DEFAULT 'openrouter'");
ensureColumn('site_settings', 'live_voice_base_url', "TEXT NOT NULL DEFAULT 'https://openrouter.ai/api/alpha/realtime'");
ensureColumn('site_settings', 'live_voice_model', "TEXT NOT NULL DEFAULT 'google/gemini-live-1'");
ensureColumn('site_settings', 'live_voice_voice', "TEXT NOT NULL DEFAULT 'alloy'");
ensureColumn('site_settings', 'live_voice_api_key_enc', 'TEXT');
ensureColumn('site_settings', 'drafts_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'blocked_port_forwards', "TEXT NOT NULL DEFAULT '18080, 22'");
ensureColumn('site_settings', 'file_uploads_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'chat_sharing_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'chat_collaboration_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'allow_public_chat_sharing', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'allow_antigravity_apparmor_unconfined', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'container_idle_timeout_minutes', 'INTEGER NOT NULL DEFAULT 30');
ensureColumn('site_settings', 'inactive_chat_data_retention_days', 'REAL NOT NULL DEFAULT 0');
ensureColumn('site_settings', 'inactive_chat_delete_after_days', 'REAL NOT NULL DEFAULT 0');
ensureColumn('site_settings', 'notifications_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'device_control_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'device_tool_timeout_ms', 'INTEGER NOT NULL DEFAULT 120000');
ensureColumn('site_settings', 'device_allowed_tools', 'TEXT');
ensureColumn('site_settings', 'device_max_transfer_upload_bytes', 'INTEGER NOT NULL DEFAULT 20971520');
ensureColumn('site_settings', 'device_max_transfer_download_bytes', 'INTEGER NOT NULL DEFAULT 20971520');
ensureColumn('site_settings', 'web_search_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn(
  'site_settings',
  'web_search_providers_json',
  `TEXT NOT NULL DEFAULT '["firecrawl","tavily","parallel","exa","duckduckgo"]'`
);
ensureColumn('site_settings', 'web_search_timeout_ms', 'INTEGER NOT NULL DEFAULT 20000');
ensureColumn('site_settings', 'web_search_scrape_direct_timeout_ms', 'INTEGER NOT NULL DEFAULT 15000');
ensureColumn('site_settings', 'web_search_scrape_reader_timeout_ms', 'INTEGER NOT NULL DEFAULT 45000');
ensureColumn('site_settings', 'web_search_scrape_max_chars', 'INTEGER NOT NULL DEFAULT 20000');
ensureColumn('site_settings', 'web_search_jina_fallback_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'web_search_allow_private_urls', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('site_settings', 'web_search_rate_limit_per_minute', 'INTEGER NOT NULL DEFAULT 30');
ensureColumn('site_settings', 'web_search_max_concurrent', 'INTEGER NOT NULL DEFAULT 6');
ensureColumn('site_settings', 'web_search_cache_ttl_seconds', 'INTEGER NOT NULL DEFAULT 300');
ensureColumn('site_settings', 'web_search_firecrawl_api_key_enc', 'TEXT');
ensureColumn('site_settings', 'web_search_tavily_api_key_enc', 'TEXT');
ensureColumn('site_settings', 'web_search_parallel_api_key_enc', 'TEXT');
ensureColumn('site_settings', 'web_search_exa_api_key_enc', 'TEXT');
ensureColumn('site_settings', 'web_search_jina_api_key_enc', 'TEXT');
ensureColumn('site_settings', 'browser_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'browser_idle_timeout_minutes', 'INTEGER NOT NULL DEFAULT 15');
ensureColumn('site_settings', 'browser_max_concurrent_global', 'INTEGER NOT NULL DEFAULT 4');
ensureColumn('site_settings', 'browser_max_concurrent_per_user', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn(
  'site_settings',
  'browser_container_image',
  "TEXT NOT NULL DEFAULT 'mcr.microsoft.com/playwright/mcp:latest'"
);
ensureColumn('site_settings', 'browser_container_memory', "TEXT NOT NULL DEFAULT '1536m'");
ensureColumn('site_settings', 'browser_container_cpus', "TEXT NOT NULL DEFAULT '1.0'");
ensureColumn('site_settings', 'browser_allow_unsafe_code', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('site_settings', 'browser_allow_private_urls', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('messages', 'attachments_json', 'TEXT');
ensureColumn('messages', 'parent_id', 'TEXT');
ensureColumn('messages', 'selected_child_id', 'TEXT');
ensureColumn('conversations', 'active_leaf_id', 'TEXT');
ensureColumn('conversations', 'last_accessed_at', 'INTEGER');
ensureColumn('conversations', 'project_id', 'TEXT');
ensureColumn('conversations', 'mcp_server_ids_json', 'TEXT');
ensureColumn('conversations', 'share_token', 'TEXT');
ensureColumn('conversations', 'share_mode', 'TEXT');
ensureColumn('conversations', 'shared_at', 'INTEGER');
ensureColumn('conversations', 'share_expires_at', 'INTEGER');
ensureColumn('conversations', 'share_one_time', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('conversations', 'archived', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('conversations', 'unread_count', 'INTEGER NOT NULL DEFAULT 0');
db.exec(`
  CREATE TABLE IF NOT EXISTS user_voice_prefs (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    stt_mode TEXT NOT NULL DEFAULT 'default',
    stt_preset TEXT NOT NULL DEFAULT 'groqcloud',
    stt_base_url TEXT NOT NULL DEFAULT '',
    stt_model TEXT NOT NULL DEFAULT '',
    stt_api_key_enc TEXT,
    tts_mode TEXT NOT NULL DEFAULT 'default',
    tts_preset TEXT NOT NULL DEFAULT 'groqcloud',
    tts_base_url TEXT NOT NULL DEFAULT '',
    tts_model TEXT NOT NULL DEFAULT '',
    tts_voice TEXT NOT NULL DEFAULT '',
    tts_api_key_enc TEXT,
    tts_auto_play INTEGER NOT NULL DEFAULT 0,
    tts_rate REAL NOT NULL DEFAULT 1.0,
    updated_at INTEGER NOT NULL
  );
`);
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
    owner_user_id TEXT,
    published_to_marketplace INTEGER NOT NULL DEFAULT 1,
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
  CREATE TABLE IF NOT EXISTS user_mcp_installs (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    server_id TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(user_id, server_id)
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
  CREATE TABLE IF NOT EXISTS user_model_permissions (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    entry_id TEXT NOT NULL,
    permission_policy TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(user_id, entry_id)
  );
  CREATE TABLE IF NOT EXISTS custom_prompts (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    is_global INTEGER NOT NULL DEFAULT 0,
    access_scope TEXT NOT NULL DEFAULT 'all',
    name TEXT NOT NULL,
    slug TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS skills (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    is_global INTEGER NOT NULL DEFAULT 0,
    access_scope TEXT NOT NULL DEFAULT 'all',
    name TEXT NOT NULL,
    slug TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    instructions TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS user_disabled_skills (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(user_id, skill_id)
  );
  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    instructions TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_conversations_project ON conversations(user_id, project_id, updated_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_share_token ON conversations(share_token) WHERE share_token IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_projects_user ON projects(user_id, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at ASC);
  CREATE INDEX IF NOT EXISTS idx_forwards_conv ON port_forwards(conversation_id, user_id);
  CREATE INDEX IF NOT EXISTS idx_artifacts_conv ON artifacts(conversation_id, user_id, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_agents_owner ON agents(owner_user_id, is_global, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_agent_files_agent ON agent_files(agent_id, created_at ASC);
  CREATE INDEX IF NOT EXISTS idx_custom_prompts_owner ON custom_prompts(owner_user_id, is_global, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_skills_owner ON skills(owner_user_id, is_global, updated_at DESC);
`);

ensureColumn('mcp_servers', 'owner_user_id', 'TEXT');
ensureColumn('mcp_servers', 'published_to_marketplace', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('providers', 'default_permission_policy', 'TEXT');
ensureColumn('providers', 'max_permission_policy', 'TEXT');
ensureColumn('models', 'default_permission_policy', 'TEXT');
ensureColumn('models', 'max_permission_policy', 'TEXT');
ensureColumn('agents', 'default_permission_policy', 'TEXT');
ensureColumn('agents', 'max_permission_policy', 'TEXT');
ensureColumn('site_settings', 'protect_edited_models', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('site_settings', 'log_level', "TEXT NOT NULL DEFAULT 'info'");
ensureColumn('site_settings', 'log_retention_days', 'INTEGER NOT NULL DEFAULT 14');
ensureColumn('site_settings', 'client_log_reporting_enabled', 'INTEGER NOT NULL DEFAULT 1');

const hadCustomizedColumn = (db.prepare('PRAGMA table_info(models)').all() as Array<{ name: string }>).some(
  (c) => c.name === 'customized'
);
ensureColumn('models', 'customized', 'INTEGER NOT NULL DEFAULT 0');
if (!hadCustomizedColumn) {
  // Databases from before the flag existed: guess which models an admin has already edited.
  for (const row of db.prepare('SELECT * FROM models').all() as Array<Record<string, unknown>>) {
    const rawId = String(row.raw_model_id);
    const formatted = formatModelDisplayName(rawId);
    const icon = inferModelIcon(rawId);
    const edited =
      row.source === 'manual' ||
      String(row.display_name).replace(/\bPRO\b/g, 'Pro') !== formatted ||
      (icon !== 'spark' && row.icon_key !== icon) ||
      row.system_prompt ||
      row.temperature !== null ||
      row.context_window_tokens !== null ||
      row.default_permission_policy ||
      row.max_permission_policy;
    if (edited) db.prepare('UPDATE models SET customized = 1 WHERE id = ?').run(String(row.id));
  }
}

// Normalize any scanned models whose icon_key, Pro casing, or OpenCode group predates current formatting
for (const row of db
  .prepare("SELECT id, raw_model_id, display_name, icon_key, provider_group FROM models WHERE source = 'scanned' AND customized = 0")
  .all() as Array<{
    id: string;
    raw_model_id: string;
    display_name: string;
    icon_key: string;
    provider_group: string | null;
  }>) {
  const inferred = inferModelIcon(row.raw_model_id);
  if (inferred !== 'spark' && inferred !== row.icon_key) {
    db.prepare('UPDATE models SET icon_key = ? WHERE id = ?').run(inferred, row.id);
  }
  const formatted = formatModelDisplayName(row.raw_model_id);
  if (row.display_name !== formatted && row.display_name.replace(/\bPRO\b/g, 'Pro') === formatted) {
    db.prepare('UPDATE models SET display_name = ? WHERE id = ?').run(formatted, row.id);
  }
  if (
    row.provider_group === 'OpenCode Go' ||
    (row.raw_model_id.startsWith('opencode-go/') && !row.provider_group)
  ) {
    db.prepare('UPDATE models SET provider_group = ? WHERE id = ?').run('OpenCode', row.id);
  }
}

// Upgrade legacy scanned HY/Muse models (including rows marked customized before detection existed)
// when they still carry a generic fallback icon instead of their brand icon.
for (const row of db
  .prepare(
    "SELECT id, raw_model_id FROM models WHERE source = 'scanned' AND icon_key IN ('opencode', 'sandbox', 'spark')"
  )
  .all() as Array<{ id: string; raw_model_id: string }>) {
  const inferred = inferModelIcon(row.raw_model_id);
  if (inferred === 'hunyuan' || inferred === 'muse') {
    db.prepare('UPDATE models SET icon_key = ? WHERE id = ?').run(inferred, row.id);
  }
}

export function seedDefaultProviderAccounts(): void {
  const now = Date.now();
  const accountCountRow = db.prepare('SELECT COUNT(*) AS cnt FROM provider_accounts').get() as { cnt: number };
  const userCountRow = db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
  const alreadySeeded =
    hasAppFlag('seeded_default_accounts_v1') ||
    accountCountRow.cnt > 0 ||
    userCountRow.cnt > 0;
  if (alreadySeeded) {
    if (!hasAppFlag('seeded_default_accounts_v1')) {
      setAppFlag('seeded_default_accounts_v1', '1');
    }
    return;
  }

  // Seed initial default accounts for a fresh DB only; deleted default accounts stay deleted across restarts
  if (!hasAppFlag('provider_account_deleted:ensemble-sandbox') && !hasAppFlag('deleted_default_account:acc-sandbox-primary')) {
    mkdirSync(resolve(ACCOUNTS_DIR, 'acc-sandbox-primary'), { recursive: true });
    db.prepare(
      `INSERT OR IGNORE INTO provider_accounts (
        id, provider_id, label, priority, auth_subdir, status, auth_state, created_at, updated_at
      ) VALUES ('acc-sandbox-primary', 'ensemble-sandbox', 'Sandbox Account 1', 1, 'acc-sandbox-primary', 'active', 'authenticated', ?, ?)`
    ).run(now, now);
  }

  const acpDefaultAccounts: Array<[string, string, string]> = [
    ['acc-antigravity-primary', 'antigravity-acp', 'Primary OAuth Account'],
    ['acc-claude-primary', 'claude-code-acp', 'Primary OAuth Account'],
    ['acc-opencode-primary', 'opencode-acp', 'Primary OAuth Account'],
    ['acc-codex-primary', 'codex-acp', 'Primary OAuth Account'],
    ['acc-gemini-primary', 'gemini-acp', 'Primary OAuth Account'],
  ];
  for (const [accId, provId, label] of acpDefaultAccounts) {
    if (
      hasAppFlag(`provider_account_deleted:${provId}`) ||
      hasAppFlag(`deleted_default_account:${accId}`)
    ) {
      continue;
    }
    mkdirSync(resolve(ACCOUNTS_DIR, accId), { recursive: true });
    db.prepare(
      `INSERT OR IGNORE INTO provider_accounts (
        id, provider_id, label, priority, auth_subdir, status, auth_state, created_at, updated_at
      ) VALUES (?, ?, ?, 1, ?, 'active', 'unauthenticated', ?, ?)`
    ).run(accId, provId, label, accId, now, now);
  }

  setAppFlag('seeded_default_accounts_v1', '1');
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

  seedDefaultProviderAccounts();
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
function clampDeviceToolTimeoutMs(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return 120_000;
  return Math.max(1000, Math.min(900_000, Math.round(n)));
}

const MIN_DEVICE_TRANSFER_BYTES = 1 * 1024 * 1024;
const MAX_DEVICE_TRANSFER_BYTES = 2048 * 1024 * 1024;
const DEFAULT_DEVICE_TRANSFER_BYTES = 20 * 1024 * 1024;

function clampDeviceTransferBytes(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return DEFAULT_DEVICE_TRANSFER_BYTES;
  return Math.max(MIN_DEVICE_TRANSFER_BYTES, Math.min(MAX_DEVICE_TRANSFER_BYTES, Math.round(n)));
}

export function getDeviceTransferLimits(): {
  maxTransferUploadBytes: number;
  maxTransferDownloadBytes: number;
} {
  const row = db
    .prepare(
      'SELECT device_max_transfer_upload_bytes, device_max_transfer_download_bytes FROM site_settings WHERE id = 1'
    )
    .get() as Record<string, unknown> | undefined;
  return {
    maxTransferUploadBytes:
      row?.device_max_transfer_upload_bytes === undefined ||
      row?.device_max_transfer_upload_bytes === null
        ? DEFAULT_DEVICE_TRANSFER_BYTES
        : clampDeviceTransferBytes(row.device_max_transfer_upload_bytes),
    maxTransferDownloadBytes:
      row?.device_max_transfer_download_bytes === undefined ||
      row?.device_max_transfer_download_bytes === null
        ? DEFAULT_DEVICE_TRANSFER_BYTES
        : clampDeviceTransferBytes(row.device_max_transfer_download_bytes),
  };
}

export function updateDeviceTransferLimits(patch: {
  maxTransferUploadBytes?: number;
  maxTransferDownloadBytes?: number;
}): {
  maxTransferUploadBytes: number;
  maxTransferDownloadBytes: number;
} {
  const current = getDeviceTransferLimits();
  const nextUpload =
    patch.maxTransferUploadBytes === undefined
      ? current.maxTransferUploadBytes
      : clampDeviceTransferBytes(patch.maxTransferUploadBytes);
  const nextDownload =
    patch.maxTransferDownloadBytes === undefined
      ? current.maxTransferDownloadBytes
      : clampDeviceTransferBytes(patch.maxTransferDownloadBytes);
  db.prepare(
    `UPDATE site_settings SET
      device_max_transfer_upload_bytes = ?,
      device_max_transfer_download_bytes = ?
    WHERE id = 1`
  ).run(nextUpload, nextDownload);
  return getDeviceTransferLimits();
}

function parseDeviceAllowedTools(raw: unknown): string[] | null {
  if (raw === null || raw === undefined || raw === '') return null;
  let arr: unknown = raw;
  if (typeof raw === 'string') {
    try {
      arr = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(arr)) return null;
  return Array.from(
    new Set(
      arr
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter((item) => item.length > 0)
    )
  );
}

export function getSiteSettings(): SiteSettings {
  const row = db.prepare('SELECT * FROM site_settings WHERE id = 1').get() as Record<string, unknown>;
  return {
    allowRegistration: Boolean(row.allow_registration),
    defaultContainerImage: String(row.default_container_image),
    defaultContainerMemory: String(row.default_container_memory),
    defaultContainerCpus: String(row.default_container_cpus),
    allowAntigravityAppArmorUnconfined:
      row.allow_antigravity_apparmor_unconfined === undefined
        ? true
        : Boolean(row.allow_antigravity_apparmor_unconfined),
    containerIdleTimeoutMinutes:
      row.container_idle_timeout_minutes === undefined || row.container_idle_timeout_minutes === null
        ? 30
        : Math.max(0, Number(row.container_idle_timeout_minutes)),
    containerRetentionHours: Number(row.container_retention_hours),
    inactiveChatDataRetentionDays:
      row.inactive_chat_data_retention_days === undefined ||
      row.inactive_chat_data_retention_days === null
        ? 0
        : Math.max(0, Number(row.inactive_chat_data_retention_days)),
    inactiveChatDeleteAfterDays:
      row.inactive_chat_delete_after_days === undefined ||
      row.inactive_chat_delete_after_days === null
        ? 0
        : Math.max(0, Number(row.inactive_chat_delete_after_days)),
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
    tasksEnabled:
      row.tasks_enabled === undefined ? true : Boolean(row.tasks_enabled),
    customPromptsEnabled:
      row.custom_prompts_enabled === undefined ? true : Boolean(row.custom_prompts_enabled),
    customSkillsEnabled:
      row.custom_skills_enabled === undefined ? true : Boolean(row.custom_skills_enabled),
    projectsEnabled:
      row.projects_enabled === undefined ? true : Boolean(row.projects_enabled),
    mcpMarketplaceEnabled:
      row.mcp_marketplace_enabled === undefined ? true : Boolean(row.mcp_marketplace_enabled),
    userCustomMcpEnabled:
      row.user_custom_mcp_enabled === undefined ? true : Boolean(row.user_custom_mcp_enabled),
    allowUserInternalMcpUrls:
      row.allow_user_internal_mcp_urls === undefined
        ? false
        : Boolean(row.allow_user_internal_mcp_urls),
    contextIndicatorEnabled:
      row.context_indicator_enabled === undefined ? true : Boolean(row.context_indicator_enabled),
    defaultContextWindowTokens:
      row.default_context_window_tokens === undefined || row.default_context_window_tokens === null
        ? 128000
        : Math.max(1024, Number(row.default_context_window_tokens)),
    autoCompactEnabled:
      row.auto_compact_enabled === undefined ? true : Boolean(row.auto_compact_enabled),
    autoCompactThresholdPercent:
      row.auto_compact_threshold_percent === undefined || row.auto_compact_threshold_percent === null
        ? 80
        : Math.max(10, Math.min(99, Number(row.auto_compact_threshold_percent))),
    voiceInputEnabled:
      row.voice_input_enabled === undefined ? true : Boolean(row.voice_input_enabled),
    ttsEnabled: row.tts_enabled === undefined ? true : Boolean(row.tts_enabled),
    sttMode: (row.stt_mode === 'openai' ? 'openai' : 'web') as SpeechEngineMode,
    sttPreset: (row.stt_preset === 'openrouter' || row.stt_preset === 'custom'
      ? row.stt_preset
      : 'groqcloud') as SpeechApiPreset,
    sttBaseUrl: typeof row.stt_base_url === 'string' ? row.stt_base_url : '',
    sttModel: typeof row.stt_model === 'string' ? row.stt_model : '',
    sttHasApiKey: Boolean(row.stt_api_key_enc),
    ttsMode: (row.tts_mode === 'openai' ? 'openai' : 'web') as SpeechEngineMode,
    ttsPreset: (row.tts_preset === 'openrouter' || row.tts_preset === 'custom'
      ? row.tts_preset
      : 'groqcloud') as SpeechApiPreset,
    ttsBaseUrl: typeof row.tts_base_url === 'string' ? row.tts_base_url : '',
    ttsModel: typeof row.tts_model === 'string' ? row.tts_model : '',
    ttsVoice: typeof row.tts_voice === 'string' && row.tts_voice.trim() ? row.tts_voice : 'alloy',
    ttsHasApiKey: Boolean(row.tts_api_key_enc),
    liveVoiceEnabled:
      row.live_voice_enabled === undefined ? false : Boolean(row.live_voice_enabled),
    liveVoiceCameraEnabled:
      row.live_voice_camera_enabled === undefined ? true : Boolean(row.live_voice_camera_enabled),
    liveVoiceAutoApprovePermissions:
      row.live_voice_auto_approve_permissions === undefined
        ? true
        : Boolean(row.live_voice_auto_approve_permissions),
    liveVoicePreset: (row.live_voice_preset === 'openai' || row.live_voice_preset === 'custom'
      ? row.live_voice_preset
      : 'openrouter') as SiteSettings['liveVoicePreset'],
    liveVoiceBaseUrl:
      typeof row.live_voice_base_url === 'string' && row.live_voice_base_url.trim()
        ? row.live_voice_base_url
        : 'https://openrouter.ai/api/alpha/realtime',
    liveVoiceModel:
      typeof row.live_voice_model === 'string' && row.live_voice_model.trim()
        ? row.live_voice_model
        : 'google/gemini-live-1',
    liveVoiceVoice:
      typeof row.live_voice_voice === 'string' && row.live_voice_voice.trim()
        ? row.live_voice_voice
        : 'alloy',
    liveVoiceHasApiKey: Boolean(row.live_voice_api_key_enc),
    draftsEnabled: row.drafts_enabled === undefined ? true : Boolean(row.drafts_enabled),
    blockedPortForwards:
      typeof row.blocked_port_forwards === 'string' && row.blocked_port_forwards.trim().length > 0
        ? row.blocked_port_forwards
        : '18080, 22',
    fileUploadsEnabled: row.file_uploads_enabled === undefined ? true : Boolean(row.file_uploads_enabled),
    chatSharingEnabled:
      row.chat_sharing_enabled === undefined ? true : Boolean(row.chat_sharing_enabled),
    chatCollaborationEnabled:
      row.chat_collaboration_enabled === undefined
        ? true
        : Boolean(row.chat_collaboration_enabled),
    notificationsEnabled:
      row.notifications_enabled === undefined ? true : Boolean(row.notifications_enabled),
    protectEditedModels:
      row.protect_edited_models === undefined ? true : Boolean(row.protect_edited_models),
    logLevel: normalizeLogLevel(row.log_level),
    logRetentionDays: clampLogRetentionDays(row.log_retention_days),
    clientLogReportingEnabled:
      row.client_log_reporting_enabled === undefined
        ? true
        : Boolean(row.client_log_reporting_enabled),
    allowPublicChatSharing:
      row.allow_public_chat_sharing === undefined
        ? true
        : Boolean(row.allow_public_chat_sharing),
    deviceControlEnabled:
      row.device_control_enabled === undefined ? true : Boolean(row.device_control_enabled),
    deviceToolTimeoutMs:
      row.device_tool_timeout_ms === undefined || row.device_tool_timeout_ms === null
        ? 120_000
        : clampDeviceToolTimeoutMs(row.device_tool_timeout_ms),
    deviceAllowedTools: parseDeviceAllowedTools(row.device_allowed_tools),
    webSearchEnabled:
      row.web_search_enabled === undefined ? true : Boolean(row.web_search_enabled),
    webSearchProviders: parseWebSearchProviders(row.web_search_providers_json),
    webSearchTimeoutMs: clampWebSearchTimeoutMs(row.web_search_timeout_ms, 20_000),
    webSearchScrapeDirectTimeoutMs: clampWebSearchTimeoutMs(
      row.web_search_scrape_direct_timeout_ms,
      15_000
    ),
    webSearchScrapeReaderTimeoutMs: clampWebSearchTimeoutMs(
      row.web_search_scrape_reader_timeout_ms,
      45_000
    ),
    webSearchScrapeMaxChars: clampWebSearchMaxChars(row.web_search_scrape_max_chars),
    webSearchJinaFallbackEnabled:
      row.web_search_jina_fallback_enabled === undefined
        ? true
        : Boolean(row.web_search_jina_fallback_enabled),
    webSearchAllowPrivateUrls:
      row.web_search_allow_private_urls === undefined
        ? false
        : Boolean(row.web_search_allow_private_urls),
    webSearchRateLimitPerMinute: clampWebSearchRateLimit(row.web_search_rate_limit_per_minute),
    webSearchMaxConcurrent: clampWebSearchConcurrency(row.web_search_max_concurrent),
    webSearchCacheTtlSeconds: clampWebSearchCacheTtl(row.web_search_cache_ttl_seconds),
    webSearchHasFirecrawlApiKey: Boolean(row.web_search_firecrawl_api_key_enc),
    webSearchHasTavilyApiKey: Boolean(row.web_search_tavily_api_key_enc),
    webSearchHasParallelApiKey: Boolean(row.web_search_parallel_api_key_enc),
    webSearchHasExaApiKey: Boolean(row.web_search_exa_api_key_enc),
    webSearchHasJinaApiKey: Boolean(row.web_search_jina_api_key_enc),
    browserEnabled:
      row.browser_enabled === undefined ? true : Boolean(row.browser_enabled),
    browserIdleTimeoutMinutes:
      row.browser_idle_timeout_minutes === undefined || row.browser_idle_timeout_minutes === null
        ? 15
        : Math.max(0, Math.min(1440, Math.round(Number(row.browser_idle_timeout_minutes)))),
    browserMaxConcurrentGlobal:
      row.browser_max_concurrent_global === undefined || row.browser_max_concurrent_global === null
        ? 4
        : Math.max(1, Math.min(32, Math.round(Number(row.browser_max_concurrent_global)))),
    browserMaxConcurrentPerUser:
      row.browser_max_concurrent_per_user === undefined || row.browser_max_concurrent_per_user === null
        ? 1
        : Math.max(1, Math.min(10, Math.round(Number(row.browser_max_concurrent_per_user)))),
    browserContainerImage:
      typeof row.browser_container_image === 'string' && row.browser_container_image.trim()
        ? row.browser_container_image.trim()
        : 'mcr.microsoft.com/playwright/mcp:latest',
    browserContainerMemory:
      typeof row.browser_container_memory === 'string' && row.browser_container_memory.trim()
        ? row.browser_container_memory.trim()
        : '1536m',
    browserContainerCpus:
      typeof row.browser_container_cpus === 'string' && row.browser_container_cpus.trim()
        ? row.browser_container_cpus.trim()
        : '1.0',
    browserAllowUnsafeCode:
      row.browser_allow_unsafe_code === undefined
        ? false
        : Boolean(row.browser_allow_unsafe_code),
    browserAllowPrivateUrls:
      row.browser_allow_private_urls === undefined
        ? false
        : Boolean(row.browser_allow_private_urls),
  };
}

const DEFAULT_WEB_SEARCH_PROVIDERS: WebSearchProviderName[] = [
  'firecrawl',
  'tavily',
  'parallel',
  'exa',
  'duckduckgo',
];

function parseWebSearchProviders(raw: unknown): WebSearchProviderName[] {
  const parsed =
    typeof raw === 'string'
      ? parseJsonSafe<unknown>(raw, DEFAULT_WEB_SEARCH_PROVIDERS)
      : Array.isArray(raw)
        ? raw
        : null;
  if (!Array.isArray(parsed)) return [...DEFAULT_WEB_SEARCH_PROVIDERS];
  const valid = new Set<string>(DEFAULT_WEB_SEARCH_PROVIDERS);
  const seen = new Set<WebSearchProviderName>();
  const out: WebSearchProviderName[] = [];
  for (const item of parsed) {
    if (typeof item === 'string' && valid.has(item) && !seen.has(item as WebSearchProviderName)) {
      seen.add(item as WebSearchProviderName);
      out.push(item as WebSearchProviderName);
    }
  }
  return out;
}

function clampWebSearchTimeoutMs(value: unknown, fallback: number): number {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(180_000, Math.max(500, n)) : fallback;
}

function clampWebSearchMaxChars(value: unknown): number {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(200_000, Math.max(200, n)) : 20_000;
}

function clampWebSearchRateLimit(value: unknown): number {
  if (value === undefined || value === null || value === '') return 30;
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(600, Math.max(0, n)) : 30;
}

function clampWebSearchConcurrency(value: unknown): number {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(32, Math.max(1, n)) : 6;
}

function clampWebSearchCacheTtl(value: unknown): number {
  if (value === undefined || value === null || value === '') return 300;
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(86_400, Math.max(0, n)) : 300;
}

export function getWebSearchSecretsInternal(): {
  firecrawlApiKey: string;
  tavilyApiKey: string;
  parallelApiKey: string;
  exaApiKey: string;
  jinaApiKey: string;
} {
  const row = db
    .prepare(
      `SELECT
        web_search_firecrawl_api_key_enc,
        web_search_tavily_api_key_enc,
        web_search_parallel_api_key_enc,
        web_search_exa_api_key_enc,
        web_search_jina_api_key_enc
      FROM site_settings WHERE id = 1`
    )
    .get() as Record<string, unknown> | undefined;
  return {
    firecrawlApiKey:
      decryptSecret(
        row?.web_search_firecrawl_api_key_enc ? String(row.web_search_firecrawl_api_key_enc) : null
      ) || '',
    tavilyApiKey:
      decryptSecret(
        row?.web_search_tavily_api_key_enc ? String(row.web_search_tavily_api_key_enc) : null
      ) || '',
    parallelApiKey:
      decryptSecret(
        row?.web_search_parallel_api_key_enc ? String(row.web_search_parallel_api_key_enc) : null
      ) || '',
    exaApiKey:
      decryptSecret(
        row?.web_search_exa_api_key_enc ? String(row.web_search_exa_api_key_enc) : null
      ) || '',
    jinaApiKey:
      decryptSecret(
        row?.web_search_jina_api_key_enc ? String(row.web_search_jina_api_key_enc) : null
      ) || '',
  };
}

function updateEncryptedKey(prev: string, patchVal: unknown): string | null {
  let enc: string | null = prev ? encryptSecret(prev) : null;
  if (typeof patchVal === 'string') {
    const trimmed = patchVal.trim();
    if (trimmed === '__CLEAR__') enc = null;
    else if (trimmed.length > 0) enc = encryptSecret(trimmed);
  }
  return enc;
}

function normalizeLogLevel(value: unknown): LogLevel {
  return value === 'debug' || value === 'warn' || value === 'error' ? value : 'info';
}

function clampLogRetentionDays(value: unknown): number {
  const days = Math.round(Number(value));
  return Number.isFinite(days) ? Math.min(365, Math.max(1, days)) : 14;
}

export function getSpeechSecretsInternal(): {
  sttApiKey: string;
  ttsApiKey: string;
  liveVoiceApiKey: string;
} {
  const row = db
    .prepare('SELECT stt_api_key_enc, tts_api_key_enc, live_voice_api_key_enc FROM site_settings WHERE id = 1')
    .get() as Record<string, unknown> | undefined;
  return {
    sttApiKey: decryptSecret(row?.stt_api_key_enc ? String(row.stt_api_key_enc) : null) || '',
    ttsApiKey: decryptSecret(row?.tts_api_key_enc ? String(row.tts_api_key_enc) : null) || '',
    liveVoiceApiKey:
      decryptSecret(row?.live_voice_api_key_enc ? String(row.live_voice_api_key_enc) : null) || '',
  };
}

export function updateSiteSettings(patch: Partial<SiteSettings>): SiteSettings {
  const cur = getSiteSettings();
  const prevSecrets = getSpeechSecretsInternal();
  const prevWebSecrets = getWebSearchSecretsInternal();
  const next: SiteSettings = {
    ...cur,
    ...patch,
    // Never let malformed/non-boolean values fail open for security switches.
    allowAntigravityAppArmorUnconfined:
      typeof patch.allowAntigravityAppArmorUnconfined === 'boolean'
        ? patch.allowAntigravityAppArmorUnconfined
        : cur.allowAntigravityAppArmorUnconfined,
    webSearchAllowPrivateUrls:
      typeof patch.webSearchAllowPrivateUrls === 'boolean'
        ? patch.webSearchAllowPrivateUrls
        : cur.webSearchAllowPrivateUrls,
    browserAllowUnsafeCode:
      typeof patch.browserAllowUnsafeCode === 'boolean'
        ? patch.browserAllowUnsafeCode
        : cur.browserAllowUnsafeCode,
    browserAllowPrivateUrls:
      typeof patch.browserAllowPrivateUrls === 'boolean'
        ? patch.browserAllowPrivateUrls
        : cur.browserAllowPrivateUrls,
  };
  const nextSttMode: SpeechEngineMode = next.sttMode === 'openai' ? 'openai' : 'web';
  const nextSttPreset: SpeechApiPreset =
    next.sttPreset === 'openrouter' || next.sttPreset === 'custom' ? next.sttPreset : 'groqcloud';
  const nextTtsMode: SpeechEngineMode = next.ttsMode === 'openai' ? 'openai' : 'web';
  const nextTtsPreset: SpeechApiPreset =
    next.ttsPreset === 'openrouter' || next.ttsPreset === 'custom' ? next.ttsPreset : 'groqcloud';
  const nextLiveVoicePreset: SiteSettings['liveVoicePreset'] =
    next.liveVoicePreset === 'openai' || next.liveVoicePreset === 'custom'
      ? next.liveVoicePreset
      : 'openrouter';

  let nextSttKeyEnc: string | null = prevSecrets.sttApiKey ? encryptSecret(prevSecrets.sttApiKey) : null;
  if (typeof patch.sttApiKey === 'string') {
    const trimmed = patch.sttApiKey.trim();
    if (trimmed === '__CLEAR__') nextSttKeyEnc = null;
    else if (trimmed.length > 0) nextSttKeyEnc = encryptSecret(trimmed);
  }
  let nextTtsKeyEnc: string | null = prevSecrets.ttsApiKey ? encryptSecret(prevSecrets.ttsApiKey) : null;
  if (typeof patch.ttsApiKey === 'string') {
    const trimmed = patch.ttsApiKey.trim();
    if (trimmed === '__CLEAR__') nextTtsKeyEnc = null;
    else if (trimmed.length > 0) nextTtsKeyEnc = encryptSecret(trimmed);
  }
  let nextLiveVoiceKeyEnc: string | null = prevSecrets.liveVoiceApiKey
    ? encryptSecret(prevSecrets.liveVoiceApiKey)
    : null;
  if (typeof patch.liveVoiceApiKey === 'string') {
    const trimmed = patch.liveVoiceApiKey.trim();
    if (trimmed === '__CLEAR__') nextLiveVoiceKeyEnc = null;
    else if (trimmed.length > 0) nextLiveVoiceKeyEnc = encryptSecret(trimmed);
  }
  const cleanIdleTimeoutMinutes = Math.max(
    0,
    Math.round(Number(next.containerIdleTimeoutMinutes ?? 30))
  );
  const cleanInactiveDataDays =
    Number.isFinite(Number(next.inactiveChatDataRetentionDays)) &&
    Number(next.inactiveChatDataRetentionDays) >= 0
      ? Number(next.inactiveChatDataRetentionDays)
      : 0;
  const cleanInactiveDeleteDays =
    Number.isFinite(Number(next.inactiveChatDeleteAfterDays)) &&
    Number(next.inactiveChatDeleteAfterDays) >= 0
      ? Number(next.inactiveChatDeleteAfterDays)
      : 0;
  const cleanRetention =
    Number.isFinite(Number(next.portForwardRetentionHours)) && Number(next.portForwardRetentionHours) >= 0
      ? Number(next.portForwardRetentionHours)
      : 6;
  const cleanUploadMb = Math.max(1, Math.min(200, Math.round(Number(next.maxUploadSizeMb || 25))));
  const cleanContextWindow = Math.max(
    1024,
    Math.min(10_000_000, Math.round(Number(next.defaultContextWindowTokens || 128000)))
  );
  const cleanCompactThreshold = Math.max(
    10,
    Math.min(99, Math.round(Number(next.autoCompactThresholdPercent || 80)))
  );
  const cleanDeviceTimeoutMs = clampDeviceToolTimeoutMs(next.deviceToolTimeoutMs ?? 120_000);
  const parsedDeviceAllowedTools =
    next.deviceAllowedTools === null || next.deviceAllowedTools === undefined
      ? null
      : parseDeviceAllowedTools(next.deviceAllowedTools);
  const cleanDeviceAllowedTools =
    parsedDeviceAllowedTools === null ? null : JSON.stringify(parsedDeviceAllowedTools);
  const cleanBlockedPorts =
    typeof next.blockedPortForwards === 'string'
      ? Array.from(
          new Set(
            next.blockedPortForwards
              .split(/[\s,]+/)
              .map((s) => Number(s.trim()))
              .filter((n) => Number.isInteger(n) && n >= 1 && n <= 65535)
              .concat([18080])
          )
        )
          .sort((a, b) => a - b)
          .join(', ')
      : '18080, 22';
  db.prepare(
    `UPDATE site_settings SET
      allow_registration = ?,
      default_container_image = ?,
      default_container_memory = ?,
      default_container_cpus = ?,
      allow_antigravity_apparmor_unconfined = ?,
      container_idle_timeout_minutes = ?,
      container_retention_hours = ?,
      inactive_chat_data_retention_days = ?,
      inactive_chat_delete_after_days = ?,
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
      custom_mcp_enabled = ?,
      tasks_enabled = ?,
      custom_prompts_enabled = ?,
      custom_skills_enabled = ?,
      projects_enabled = ?,
      mcp_marketplace_enabled = ?,
      user_custom_mcp_enabled = ?,
      allow_user_internal_mcp_urls = ?,
      context_indicator_enabled = ?,
      default_context_window_tokens = ?,
      auto_compact_enabled = ?,
      auto_compact_threshold_percent = ?,
      voice_input_enabled = ?,
      tts_enabled = ?,
      stt_mode = ?,
      stt_preset = ?,
      stt_base_url = ?,
      stt_model = ?,
      stt_api_key_enc = ?,
      tts_mode = ?,
      tts_preset = ?,
      tts_base_url = ?,
      tts_model = ?,
      tts_voice = ?,
      tts_api_key_enc = ?,
      live_voice_enabled = ?,
      live_voice_camera_enabled = ?,
      live_voice_auto_approve_permissions = ?,
      live_voice_preset = ?,
      live_voice_base_url = ?,
      live_voice_model = ?,
      live_voice_voice = ?,
      live_voice_api_key_enc = ?,
      drafts_enabled = ?,
      blocked_port_forwards = ?,
      file_uploads_enabled = ?,
      chat_sharing_enabled = ?,
      chat_collaboration_enabled = ?,
      notifications_enabled = ?,
      allow_public_chat_sharing = ?,
      device_control_enabled = ?,
      device_tool_timeout_ms = ?,
      device_allowed_tools = ?,
      protect_edited_models = ?,
      log_level = ?,
      log_retention_days = ?,
      client_log_reporting_enabled = ?,
      web_search_enabled = ?,
      web_search_providers_json = ?,
      web_search_timeout_ms = ?,
      web_search_scrape_direct_timeout_ms = ?,
      web_search_scrape_reader_timeout_ms = ?,
      web_search_scrape_max_chars = ?,
      web_search_jina_fallback_enabled = ?,
      web_search_allow_private_urls = ?,
      web_search_rate_limit_per_minute = ?,
      web_search_max_concurrent = ?,
      web_search_cache_ttl_seconds = ?,
      web_search_firecrawl_api_key_enc = ?,
      web_search_tavily_api_key_enc = ?,
      web_search_parallel_api_key_enc = ?,
      web_search_exa_api_key_enc = ?,
      web_search_jina_api_key_enc = ?,
      browser_enabled = ?,
      browser_idle_timeout_minutes = ?,
      browser_max_concurrent_global = ?,
      browser_max_concurrent_per_user = ?,
      browser_container_image = ?,
      browser_container_memory = ?,
      browser_container_cpus = ?,
      browser_allow_unsafe_code = ?,
      browser_allow_private_urls = ?
    WHERE id = 1`
  ).run(
    next.allowRegistration ? 1 : 0,
    next.defaultContainerImage,
    next.defaultContainerMemory,
    next.defaultContainerCpus,
    next.allowAntigravityAppArmorUnconfined === false ? 0 : 1,
    cleanIdleTimeoutMinutes,
    next.containerRetentionHours,
    cleanInactiveDataDays,
    cleanInactiveDeleteDays,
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
    next.customMcpEnabled ? 1 : 0,
    next.tasksEnabled ? 1 : 0,
    next.customPromptsEnabled ? 1 : 0,
    next.customSkillsEnabled ? 1 : 0,
    next.projectsEnabled ? 1 : 0,
    next.mcpMarketplaceEnabled ? 1 : 0,
    next.userCustomMcpEnabled ? 1 : 0,
    next.allowUserInternalMcpUrls ? 1 : 0,
    next.contextIndicatorEnabled ? 1 : 0,
    cleanContextWindow,
    next.autoCompactEnabled ? 1 : 0,
    cleanCompactThreshold,
    next.voiceInputEnabled ? 1 : 0,
    next.ttsEnabled ? 1 : 0,
    nextSttMode,
    nextSttPreset,
    (next.sttBaseUrl || '').trim().replace(/\/+$/, ''),
    (next.sttModel || '').trim(),
    nextSttKeyEnc,
    nextTtsMode,
    nextTtsPreset,
    (next.ttsBaseUrl || '').trim().replace(/\/+$/, ''),
    (next.ttsModel || '').trim(),
    (next.ttsVoice || 'alloy').trim() || 'alloy',
    nextTtsKeyEnc,
    next.liveVoiceEnabled ? 1 : 0,
    next.liveVoiceCameraEnabled === false ? 0 : 1,
    next.liveVoiceAutoApprovePermissions === false ? 0 : 1,
    nextLiveVoicePreset,
    (next.liveVoiceBaseUrl || '').trim().replace(/\/+$/, ''),
    (next.liveVoiceModel || '').trim(),
    (next.liveVoiceVoice || 'alloy').trim() || 'alloy',
    nextLiveVoiceKeyEnc,
    next.draftsEnabled ? 1 : 0,
    cleanBlockedPorts,
    next.fileUploadsEnabled === false ? 0 : 1,
    next.chatSharingEnabled === false ? 0 : 1,
    next.chatCollaborationEnabled === false ? 0 : 1,
    next.notificationsEnabled === false ? 0 : 1,
    next.allowPublicChatSharing === false ? 0 : 1,
    next.deviceControlEnabled === false ? 0 : 1,
    cleanDeviceTimeoutMs,
    cleanDeviceAllowedTools,
    next.protectEditedModels === false ? 0 : 1,
    normalizeLogLevel(next.logLevel),
    clampLogRetentionDays(next.logRetentionDays),
    next.clientLogReportingEnabled === false ? 0 : 1,
    next.webSearchEnabled === false ? 0 : 1,
    JSON.stringify(
      Array.isArray(patch.webSearchProviders)
        ? parseWebSearchProviders(patch.webSearchProviders)
        : parseWebSearchProviders(cur.webSearchProviders)
    ),
    clampWebSearchTimeoutMs(next.webSearchTimeoutMs, 20_000),
    clampWebSearchTimeoutMs(next.webSearchScrapeDirectTimeoutMs, 15_000),
    clampWebSearchTimeoutMs(next.webSearchScrapeReaderTimeoutMs, 45_000),
    clampWebSearchMaxChars(next.webSearchScrapeMaxChars),
    next.webSearchJinaFallbackEnabled === false ? 0 : 1,
    next.webSearchAllowPrivateUrls ? 1 : 0,
    clampWebSearchRateLimit(next.webSearchRateLimitPerMinute),
    clampWebSearchConcurrency(next.webSearchMaxConcurrent),
    clampWebSearchCacheTtl(next.webSearchCacheTtlSeconds),
    updateEncryptedKey(prevWebSecrets.firecrawlApiKey, patch.webSearchFirecrawlApiKey),
    updateEncryptedKey(prevWebSecrets.tavilyApiKey, patch.webSearchTavilyApiKey),
    updateEncryptedKey(prevWebSecrets.parallelApiKey, patch.webSearchParallelApiKey),
    updateEncryptedKey(prevWebSecrets.exaApiKey, patch.webSearchExaApiKey),
    updateEncryptedKey(prevWebSecrets.jinaApiKey, patch.webSearchJinaApiKey),
    next.browserEnabled === false ? 0 : 1,
    Number.isFinite(Number(next.browserIdleTimeoutMinutes))
      ? Math.max(0, Math.min(1440, Math.round(Number(next.browserIdleTimeoutMinutes))))
      : 15,
    Number.isFinite(Number(next.browserMaxConcurrentGlobal))
      ? Math.max(1, Math.min(32, Math.round(Number(next.browserMaxConcurrentGlobal))))
      : 4,
    Number.isFinite(Number(next.browserMaxConcurrentPerUser))
      ? Math.max(1, Math.min(10, Math.round(Number(next.browserMaxConcurrentPerUser))))
      : 1,
    (next.browserContainerImage || '').trim() || 'mcr.microsoft.com/playwright/mcp:latest',
    (next.browserContainerMemory || '').trim() || '1536m',
    (next.browserContainerCpus || '').trim() || '1.0',
    next.browserAllowUnsafeCode ? 1 : 0,
    next.browserAllowPrivateUrls ? 1 : 0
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
    contextWindowTokens:
      r.context_window_tokens !== null && r.context_window_tokens !== undefined
        ? Number(r.context_window_tokens)
        : null,
    defaultPermissionPolicy: normalizePermissionPolicy(r.default_permission_policy),
    maxPermissionPolicy: normalizePermissionPolicy(r.max_permission_policy),
    cachedCommands: parseJsonSafe<AcpCommandInfo[]>(r.cached_commands_json, []),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    lastAccessedAt: r.last_accessed_at ? Number(r.last_accessed_at) : Number(r.updated_at),
  };
}

export function updateProviderCachedCommands(providerId: string, commands: AcpCommandInfo[]): void {
  db.prepare('UPDATE providers SET cached_commands_json = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(commands),
    Date.now(),
    providerId
  );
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
    contextWindowTokens:
      input.contextWindowTokens !== undefined
        ? input.contextWindowTokens !== null && Number(input.contextWindowTokens) > 0
          ? Math.round(Number(input.contextWindowTokens))
          : null
        : existing?.contextWindowTokens ?? null,
    defaultPermissionPolicy:
      input.defaultPermissionPolicy !== undefined
        ? normalizePermissionPolicy(input.defaultPermissionPolicy)
        : existing?.defaultPermissionPolicy ?? null,
    maxPermissionPolicy:
      input.maxPermissionPolicy !== undefined
        ? normalizePermissionPolicy(input.maxPermissionPolicy)
        : existing?.maxPermissionPolicy ?? null,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  db.prepare(
    `INSERT INTO providers (
      id, name, kind, description, command, args_json, base_url,
      registry_agent_id, registry_version, installed_tool_dir,
      auto_scan_models, last_scanned_at, rate_limit_switch_delay_seconds,
      container_image, container_memory, container_cpus,
      enabled, built_in, context_window_tokens, default_permission_policy, max_permission_policy, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      context_window_tokens = excluded.context_window_tokens,
      default_permission_policy = excluded.default_permission_policy,
      max_permission_policy = excluded.max_permission_policy,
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
    merged.contextWindowTokens ?? null,
    merged.defaultPermissionPolicy ?? null,
    merged.maxPermissionPolicy ?? null,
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
  return '••••••••';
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
    lastAccessedAt: r.last_accessed_at ? Number(r.last_accessed_at) : Number(r.updated_at),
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
  const existing = getProviderAccount(id, false);
  const res = db.prepare('DELETE FROM provider_accounts WHERE id = ?').run(id);
  if (res.changes > 0 && existing) {
    setAppFlag(`deleted_default_account:${id}`, '1');
    setAppFlag(`provider_account_deleted:${existing.providerId}`, '1');
    setAppFlag('seeded_default_accounts_v1', '1');
  }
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
    thinkingLevels: r.thinking_levels_json
      ? sortThinkingLevels(JSON.parse(String(r.thinking_levels_json)) as ThinkingLevel[])
      : null,
    defaultThinkingLevel: r.default_thinking_level ? (String(r.default_thinking_level) as ThinkingLevel) : null,
    contextWindowTokens:
      r.context_window_tokens !== null && r.context_window_tokens !== undefined
        ? Number(r.context_window_tokens)
        : null,
    defaultPermissionPolicy: normalizePermissionPolicy(r.default_permission_policy),
    maxPermissionPolicy: normalizePermissionPolicy(r.max_permission_policy),
    source: r.source as 'manual' | 'scanned',
    customized: Boolean(r.customized),
    enabled: accessScope !== 'hidden' && enabled,
    accessScope,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    lastAccessedAt: r.last_accessed_at ? Number(r.last_accessed_at) : Number(r.updated_at),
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
  const defaultCtx = getSiteSettings().defaultContextWindowTokens;
  const rows = db
    .prepare(
      `SELECT m.id, m.display_name, m.icon_key, m.provider_group, m.description, m.thinking_levels_json, m.default_thinking_level, m.access_scope, m.context_window_tokens AS model_ctx, m.default_permission_policy AS model_def_perm, m.max_permission_policy AS model_max_perm, p.context_window_tokens AS provider_ctx, p.default_permission_policy AS provider_def_perm, p.max_permission_policy AS provider_max_perm, p.cached_commands_json
       FROM models m
       JOIN providers p ON p.id = m.provider_id
       WHERE m.enabled = 1 AND m.access_scope != 'hidden' AND p.enabled = 1 ${roleClause}
       ORDER BY p.built_in DESC, m.created_at ASC`
    )
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => {
    const mCtx =
      r.model_ctx !== null && r.model_ctx !== undefined && Number(r.model_ctx) > 0
        ? Number(r.model_ctx)
        : null;
    const pCtx =
      r.provider_ctx !== null && r.provider_ctx !== undefined && Number(r.provider_ctx) > 0
        ? Number(r.provider_ctx)
        : null;
    const perms = resolveEffectivePermissionSettings({
      providerDefault: normalizePermissionPolicy(r.provider_def_perm),
      providerMax: normalizePermissionPolicy(r.provider_max_perm),
      modelDefault: normalizePermissionPolicy(r.model_def_perm),
      modelMax: normalizePermissionPolicy(r.model_max_perm),
    });
    return {
      id: String(r.id),
      displayName: String(r.display_name),
      iconKey: r.icon_key as ModelIconKey,
      providerGroup: r.provider_group ? String(r.provider_group) : null,
      description: r.description ? String(r.description) : undefined,
      thinkingLevels: r.thinking_levels_json
      ? sortThinkingLevels(JSON.parse(String(r.thinking_levels_json)) as ThinkingLevel[])
      : null,
      defaultThinkingLevel: r.default_thinking_level ? (String(r.default_thinking_level) as ThinkingLevel) : null,
      accessScope: normalizeAccessScope(r.access_scope, true),
      contextWindowTokens: mCtx ?? pCtx ?? defaultCtx,
      defaultPermissionPolicy: perms.defaultPermissionPolicy,
      maxPermissionPolicy: perms.maxPermissionPolicy,
      availableCommands: parseJsonSafe<AcpCommandInfo[]>(r.cached_commands_json, []),
    };
  });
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
  description?: string | null;
  systemPrompt?: string | null;
  temperature?: number | null;
  thinkingLevels?: ThinkingLevel[] | null;
  defaultThinkingLevel?: ThinkingLevel | null;
  contextWindowTokens?: number | null;
  defaultPermissionPolicy?: PermissionPolicy | null;
  maxPermissionPolicy?: PermissionPolicy | null;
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

  const rawThinkingLevels =
    input.thinkingLevels !== undefined ? input.thinkingLevels : existing?.thinkingLevels ?? null;
  const thinkingLevels = rawThinkingLevels ? sortThinkingLevels(rawThinkingLevels) : null;
  const defaultThinkingLevel =
    input.defaultThinkingLevel !== undefined
      ? input.defaultThinkingLevel
      : existing?.defaultThinkingLevel ?? null;
  const contextWindowTokens =
    input.contextWindowTokens !== undefined
      ? input.contextWindowTokens !== null && Number(input.contextWindowTokens) > 0
        ? Math.round(Number(input.contextWindowTokens))
        : null
      : existing?.contextWindowTokens ?? null;
  const normalizedExistingGroup =
    existing?.providerGroup === 'OpenCode Go' ? 'OpenCode' : existing?.providerGroup ?? null;
  const providerGroup =
    input.providerGroup !== undefined
      ? input.providerGroup?.trim() || null
      : normalizedExistingGroup ?? (input.rawModelId.trim().startsWith('opencode-go/') ? 'OpenCode' : null);

  const defaultPermissionPolicy =
    input.defaultPermissionPolicy !== undefined
      ? normalizePermissionPolicy(input.defaultPermissionPolicy)
      : existing?.defaultPermissionPolicy ?? null;
  const maxPermissionPolicy =
    input.maxPermissionPolicy !== undefined
      ? normalizePermissionPolicy(input.maxPermissionPolicy)
      : existing?.maxPermissionPolicy ?? null;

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
      id, raw_model_id, provider_id, account_id, display_name, icon_key, provider_group, description, system_prompt, temperature, thinking_levels_json, default_thinking_level, context_window_tokens, default_permission_policy, max_permission_policy, source, enabled, access_scope, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      context_window_tokens = excluded.context_window_tokens,
      default_permission_policy = excluded.default_permission_policy,
      max_permission_policy = excluded.max_permission_policy,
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
    input.description !== undefined ? input.description?.trim() || null : existing?.description ?? null,
    input.systemPrompt !== undefined ? input.systemPrompt : existing?.systemPrompt ?? null,
    input.temperature !== undefined ? input.temperature : existing?.temperature ?? null,
    thinkingLevels ? JSON.stringify(thinkingLevels) : null,
    defaultThinkingLevel,
    contextWindowTokens,
    defaultPermissionPolicy,
    maxPermissionPolicy,
    input.source ?? existing?.source ?? 'manual',
    enabledInt,
    accessScope,
    existing?.createdAt ?? now,
    now
  );

  return getModelEntry(id)!;
}

const EDITABLE_MODEL_FIELDS = [
  'displayName',
  'iconKey',
  'providerGroup',
  'description',
  'systemPrompt',
  'temperature',
  'thinkingLevels',
  'defaultThinkingLevel',
  'contextWindowTokens',
  'defaultPermissionPolicy',
  'maxPermissionPolicy',
] as const;

/** Flags a model as admin-edited when something other than visibility or account binding changed. */
export function markModelIfEdited(before: ModelEntry | null, after: ModelEntry): ModelEntry {
  const changed =
    !before ||
    EDITABLE_MODEL_FIELDS.some(
      (key) => JSON.stringify(before[key] ?? null) !== JSON.stringify(after[key] ?? null)
    );
  if (!changed) return after;
  db.prepare('UPDATE models SET customized = 1 WHERE id = ?').run(after.id);
  return { ...after, customized: true };
}

export function upsertScannedModel(
  input: Parameters<typeof upsertModelEntry>[0],
  opts: { overwriteEdited?: boolean } = {}
): ModelEntry {
  const row = db
    .prepare('SELECT * FROM models WHERE provider_id = ? AND raw_model_id = ?')
    .get(input.providerId, input.rawModelId) as Record<string, unknown> | undefined;
  if (row?.customized && !opts.overwriteEdited && getSiteSettings().protectEditedModels) {
    return mapModel(row);
  }
  return upsertModelEntry({ ...input, source: 'scanned' });
}

export function resetModelToStock(id: string): ModelEntry | null {
  const existing = getModelEntry(id);
  if (!existing) return null;
  const provider = getProvider(existing.providerId);
  db.prepare(
    `UPDATE models SET display_name = ?, icon_key = ?, description = NULL, system_prompt = NULL,
      temperature = NULL, thinking_levels_json = NULL, default_thinking_level = NULL,
      context_window_tokens = NULL, default_permission_policy = NULL, max_permission_policy = NULL,
      customized = 0, updated_at = ? WHERE id = ?`
  ).run(
    formatModelDisplayName(existing.rawModelId),
    inferModelIcon(existing.rawModelId, provider?.name ?? existing.providerId),
    Date.now(),
    id
  );
  return getModelEntry(id);
}

export function bulkUpdateModels(
  modelIds: string[],
  patch: {
    iconKey?: ModelIconKey;
    providerGroup?: string | null;
    description?: string | null;
    accessScope?: ModelAccessScope;
    systemPrompt?: string | null;
    temperature?: number | null;
    accountId?: string | null;
    thinkingLevels?: ThinkingLevel[] | null;
    defaultThinkingLevel?: ThinkingLevel | null;
    contextWindowTokens?: number | null;
    defaultPermissionPolicy?: PermissionPolicy | null;
    maxPermissionPolicy?: PermissionPolicy | null;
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
        markModelIfEdited(existing, upsertModelEntry({
          ...existing,
          ...(patch.iconKey !== undefined ? { iconKey: patch.iconKey } : {}),
          ...(patch.providerGroup !== undefined ? { providerGroup: patch.providerGroup } : {}),
          ...(patch.description !== undefined ? { description: patch.description } : {}),
          ...(patch.accessScope !== undefined ? { accessScope: patch.accessScope } : {}),
          ...(patch.systemPrompt !== undefined ? { systemPrompt: patch.systemPrompt } : {}),
          ...(patch.temperature !== undefined ? { temperature: patch.temperature } : {}),
          ...(patch.accountId !== undefined ? { accountId: patch.accountId } : {}),
          ...(patch.thinkingLevels !== undefined ? { thinkingLevels: patch.thinkingLevels } : {}),
          ...(patch.defaultThinkingLevel !== undefined
            ? { defaultThinkingLevel: patch.defaultThinkingLevel }
            : {}),
          ...(patch.contextWindowTokens !== undefined
            ? { contextWindowTokens: patch.contextWindowTokens }
            : {}),
          ...(patch.defaultPermissionPolicy !== undefined
            ? { defaultPermissionPolicy: patch.defaultPermissionPolicy }
            : {}),
          ...(patch.maxPermissionPolicy !== undefined
            ? { maxPermissionPolicy: patch.maxPermissionPolicy }
            : {}),
        }))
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
  let mcpServerIds: string[] | null = null;
  if (typeof r.mcp_server_ids_json === 'string' && r.mcp_server_ids_json.trim()) {
    try {
      const parsed = JSON.parse(r.mcp_server_ids_json);
      if (Array.isArray(parsed)) {
        mcpServerIds = parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
      }
    } catch {
      mcpServerIds = null;
    }
  }
  return {
    id: String(r.id),
    userId: String(r.user_id),
    projectId: r.project_id ? String(r.project_id) : null,
    title: String(r.title),
    modelEntryId: String(r.model_entry_id),
    permissionPolicy: (r.permission_policy as PermissionPolicy) || 'ask',
    thinkingLevel: r.thinking_level ? (String(r.thinking_level) as ThinkingLevel) : null,
    mcpServerIds,
    acpSessionId: r.acp_session_id ? String(r.acp_session_id) : null,
    compactionSummary: r.compaction_summary ? String(r.compaction_summary) : null,
    compactedBeforeAt: r.compacted_before_at ? Number(r.compacted_before_at) : null,
    compactedCount: r.compacted_count ? Number(r.compacted_count) : 0,
    lastCompactedAt: r.last_compacted_at ? Number(r.last_compacted_at) : null,
    containerName: r.container_name ? String(r.container_name) : null,
    containerStatus: (r.container_status as ContainerLifecycleStatus) || 'none',
    activeLeafId: r.active_leaf_id ? String(r.active_leaf_id) : null,
    endedAt: r.ended_at ? Number(r.ended_at) : null,
    removeAfterAt: r.remove_after_at ? Number(r.remove_after_at) : null,
    pinned: Boolean(r.pinned),
    archived: Boolean(r.archived),
    unreadCount: Math.max(0, Number(r.unread_count ?? 0) || 0),
    shareMode:
      r.share_mode === 'public' || r.share_mode === 'registered'
        ? (r.share_mode as ChatShareMode)
        : null,
    shareToken: r.share_token ? String(r.share_token) : null,
    sharedAt: r.shared_at ? Number(r.shared_at) : null,
    shareExpiresAt: r.share_expires_at ? Number(r.share_expires_at) : null,
    shareOneTime: Boolean(r.share_one_time),
    messageCount:
      r.message_count === undefined || r.message_count === null ? undefined : Number(r.message_count),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    lastAccessedAt: r.last_accessed_at ? Number(r.last_accessed_at) : Number(r.updated_at),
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

export function findEmptyUserConversation(
  userId: string,
  projectId: string | null = null
): Conversation | null {
  const row = db
    .prepare(
      `SELECT c.*,
        (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND m.user_id = c.user_id) AS message_count
       FROM conversations c
       WHERE c.user_id = ?
         AND ((? IS NULL AND c.project_id IS NULL) OR c.project_id = ?)
       ORDER BY c.pinned DESC, c.updated_at DESC
       LIMIT 1`
    )
    .get(userId, projectId, projectId) as Record<string, unknown> | undefined;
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

export function getConversationByContainerName(containerName: string): Conversation | null {
  const row = db
    .prepare('SELECT * FROM conversations WHERE container_name = ? LIMIT 1')
    .get(containerName) as Record<string, unknown> | undefined;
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

export function listActiveContainerConversations(): Conversation[] {
  const rows = db
    .prepare(
      `SELECT * FROM conversations
       WHERE container_name IS NOT NULL
         AND container_status IN ('ready', 'starting', 'provisioning')`
    )
    .all() as Array<Record<string, unknown>>;
  return rows.map(mapConversation);
}

export function touchConversationAccessed(id: string, userId: string, at = Date.now()): void {
  db.prepare(
    'UPDATE conversations SET last_accessed_at = ? WHERE id = ? AND user_id = ?'
  ).run(at, id, userId);
}

export function listInactiveConversations(cutoffMs: number, options?: { skipPinned?: boolean }): Conversation[] {
  const skipPinnedSql = options?.skipPinned ? 'AND COALESCE(pinned, 0) = 0' : '';
  const rows = db
    .prepare(
      `SELECT * FROM conversations
       WHERE COALESCE(last_accessed_at, updated_at) <= ?
         AND container_status NOT IN ('ready', 'starting', 'provisioning')
         ${skipPinnedSql}`
    )
    .all(cutoffMs) as Array<Record<string, unknown>>;
  return rows.map(mapConversation);
}

export function createConversation(input: {
  id: string;
  userId: string;
  projectId?: string | null;
  title?: string;
  modelEntryId?: string;
  permissionPolicy?: PermissionPolicy;
  thinkingLevel?: ThinkingLevel | null;
  mcpServerIds?: string[] | null;
}): Conversation {
  const now = Date.now();
  const modelEntryId = input.modelEntryId || 'model-ensemble-sandbox-pro';
  const mcpServerIdsJson = Array.isArray(input.mcpServerIds)
    ? JSON.stringify(Array.from(new Set(input.mcpServerIds.filter(Boolean))))
    : null;
  db.prepare(
    `INSERT INTO conversations (
      id, user_id, project_id, title, model_entry_id, permission_policy, thinking_level, mcp_server_ids_json, container_status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'none', ?, ?)`
  ).run(
    input.id,
    input.userId,
    input.projectId ?? null,
    input.title ?? 'New chat',
    modelEntryId,
    input.permissionPolicy ?? 'ask',
    input.thinkingLevel ?? null,
    mcpServerIdsJson,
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
      | 'projectId'
      | 'title'
      | 'modelEntryId'
      | 'permissionPolicy'
      | 'thinkingLevel'
      | 'mcpServerIds'
      | 'acpSessionId'
      | 'compactionSummary'
      | 'compactedBeforeAt'
      | 'compactedCount'
      | 'lastCompactedAt'
      | 'containerName'
      | 'containerStatus'
      | 'endedAt'
      | 'removeAfterAt'
      | 'pinned'
      | 'archived'
      | 'unreadCount'
    >
  >
): Conversation | null {
  const existing = getUserConversation(id, userId);
  if (!existing) return null;
  const now = Date.now();
  const nextMcpServerIds =
    patch.mcpServerIds !== undefined ? patch.mcpServerIds : existing.mcpServerIds ?? null;
  const nextMcpServerIdsJson = Array.isArray(nextMcpServerIds)
    ? JSON.stringify(Array.from(new Set(nextMcpServerIds.filter(Boolean))))
    : null;
  db.prepare(
    `UPDATE conversations SET
      project_id = ?,
      title = ?,
      model_entry_id = ?,
      permission_policy = ?,
      thinking_level = ?,
      mcp_server_ids_json = ?,
      acp_session_id = ?,
      compaction_summary = ?,
      compacted_before_at = ?,
      compacted_count = ?,
      last_compacted_at = ?,
      container_name = ?,
      container_status = ?,
      ended_at = ?,
      remove_after_at = ?,
      pinned = ?,
      archived = ?,
      unread_count = ?,
      updated_at = ?
    WHERE id = ? AND user_id = ?`
  ).run(
    patch.projectId !== undefined ? patch.projectId : existing.projectId ?? null,
    patch.title ?? existing.title,
    patch.modelEntryId ?? existing.modelEntryId,
    patch.permissionPolicy ?? existing.permissionPolicy,
    patch.thinkingLevel !== undefined ? patch.thinkingLevel : existing.thinkingLevel ?? null,
    nextMcpServerIdsJson,
    patch.acpSessionId !== undefined ? patch.acpSessionId : existing.acpSessionId ?? null,
    patch.compactionSummary !== undefined
      ? patch.compactionSummary
      : existing.compactionSummary ?? null,
    patch.compactedBeforeAt !== undefined
      ? patch.compactedBeforeAt
      : existing.compactedBeforeAt ?? null,
    patch.compactedCount !== undefined ? patch.compactedCount : existing.compactedCount ?? 0,
    patch.lastCompactedAt !== undefined ? patch.lastCompactedAt : existing.lastCompactedAt ?? null,
    patch.containerName !== undefined ? patch.containerName : existing.containerName ?? null,
    patch.containerStatus ?? existing.containerStatus,
    patch.endedAt !== undefined ? patch.endedAt : existing.endedAt ?? null,
    patch.removeAfterAt !== undefined ? patch.removeAfterAt : existing.removeAfterAt ?? null,
    (patch.pinned ?? existing.pinned) ? 1 : 0,
    (patch.archived ?? existing.archived) ? 1 : 0,
    Math.max(0, Math.round(patch.unreadCount ?? existing.unreadCount ?? 0)),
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

export function setConversationShare(
  id: string,
  userId: string,
  mode: ChatShareMode | 'off',
  options?: { expiresAt?: number | null; oneTime?: boolean }
): Conversation | null {
  const existing = getUserConversation(id, userId);
  if (!existing) return null;
  if (mode === 'off') {
    db.prepare(
      'UPDATE conversations SET share_mode = NULL, share_token = NULL, shared_at = NULL, share_expires_at = NULL, share_one_time = 0 WHERE id = ? AND user_id = ?'
    ).run(id, userId);
    return getUserConversation(id, userId);
  }
  const token = existing.shareToken || randomBytes(24).toString('hex');
  const sharedAt = existing.sharedAt || Date.now();
  const expiresAt =
    options?.expiresAt !== undefined ? options.expiresAt : existing.shareExpiresAt ?? null;
  const oneTime =
    options?.oneTime !== undefined ? Boolean(options.oneTime) : Boolean(existing.shareOneTime);
  db.prepare(
    'UPDATE conversations SET share_mode = ?, share_token = ?, shared_at = ?, share_expires_at = ?, share_one_time = ? WHERE id = ? AND user_id = ?'
  ).run(mode, token, sharedAt, expiresAt, oneTime ? 1 : 0, id, userId);
  return getUserConversation(id, userId);
}

export function consumeOneTimeShare(id: string, token: string): boolean {
  const res = db
    .prepare(
      `UPDATE conversations
       SET share_mode = NULL, share_token = NULL, shared_at = NULL, share_expires_at = NULL, share_one_time = 0
       WHERE id = ? AND share_token = ? AND share_mode IS NOT NULL AND share_one_time = 1`
    )
    .run(id, token);
  return res.changes > 0;
}

export function getConversationByShareToken(token: string): Conversation | null {
  if (!token) return null;
  const row = db
    .prepare(
      `SELECT c.*,
        (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND m.user_id = c.user_id) AS message_count
       FROM conversations c
       WHERE c.share_token = ? AND c.share_mode IN ('public', 'registered')
       LIMIT 1`
    )
    .get(token) as Record<string, unknown> | undefined;
  return row ? mapConversation(row) : null;
}

// ---- Messages ----
function mapMessage(r: Record<string, unknown>): ChatMessage {
  return {
    id: String(r.id),
    conversationId: String(r.conversation_id),
    userId: String(r.user_id),
    role: r.role as ChatMessage['role'],
    content: String(r.content),
    attachments: r.attachments_json ? (JSON.parse(String(r.attachments_json)) as ChatAttachment[]) : undefined,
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
    parentId: r.parent_id === undefined || r.parent_id === null ? null : String(r.parent_id),
    selectedChildId:
      r.selected_child_id === undefined || r.selected_child_id === null
        ? null
        : String(r.selected_child_id),
    createdAt: Number(r.created_at),
  };
}

function getAllConversationMessagesRaw(conversationId: string, userId: string): ChatMessage[] {
  const rows = db
    .prepare(
      'SELECT * FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY created_at ASC, rowid ASC'
    )
    .all(conversationId, userId) as Array<Record<string, unknown>>;
  return rows.map(mapMessage);
}

function hasAnyBranchLinks(all: ChatMessage[]): boolean {
  return all.some((m) => m.parentId !== null && m.parentId !== undefined);
}

function buildActiveBranchPath(
  all: ChatMessage[],
  activeLeafId: string | null | undefined
): ChatMessage[] {
  if (all.length === 0) return [];

  // Legacy conversations (no parent_id links yet) behave as a single linear thread.
  if (!hasAnyBranchLinks(all)) {
    if (activeLeafId === null) {
      return [];
    }
    if (activeLeafId) {
      const idx = all.findIndex((m) => m.id === activeLeafId);
      const slice = idx >= 0 ? all.slice(0, idx + 1) : all;
      return slice.map((m) => ({
        ...m,
        versionIndex: 0,
        versionCount: 1,
        siblingIds: [m.id],
      }));
    }
    return all.map((m) => ({
      ...m,
      versionIndex: 0,
      versionCount: 1,
      siblingIds: [m.id],
    }));
  }

  const byId = new Map(all.map((m) => [m.id, m]));
  const childrenByParent = new Map<string, ChatMessage[]>();
  const ROOT_KEY = '__root__';
  for (const m of all) {
    const key = m.parentId && byId.has(m.parentId) ? m.parentId : ROOT_KEY;
    const list = childrenByParent.get(key) ?? [];
    list.push(m);
    childrenByParent.set(key, list);
  }

  let leaf: ChatMessage | undefined;
  if (activeLeafId === null) {
    // Explicit null leaf (e.g. while replacing the root message before the new version is inserted).
    return [];
  }
  if (activeLeafId && byId.has(activeLeafId)) {
    leaf = byId.get(activeLeafId);
  } else {
    // Follow selectedChildId down from the latest root if activeLeafId is missing/stale.
    const roots = childrenByParent.get(ROOT_KEY) ?? [];
    let cur = roots[roots.length - 1];
    while (cur) {
      const children = childrenByParent.get(cur.id) ?? [];
      if (children.length === 0) break;
      cur =
        (cur.selectedChildId && children.find((c) => c.id === cur!.selectedChildId)) ||
        children[children.length - 1];
    }
    leaf = cur ?? all[all.length - 1];
  }

  const pathReversed: ChatMessage[] = [];
  const visited = new Set<string>();
  let cursor: ChatMessage | undefined = leaf;
  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    pathReversed.push(cursor);
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  const path = pathReversed.reverse();

  return path.map((m) => {
    const key = m.parentId && byId.has(m.parentId) ? m.parentId : ROOT_KEY;
    const siblings = (childrenByParent.get(key) ?? []).filter((s) => s.role === m.role);
    const siblingIds = siblings.map((s) => s.id);
    const idx = siblingIds.indexOf(m.id);
    return {
      ...m,
      versionIndex: idx >= 0 ? idx : 0,
      versionCount: Math.max(1, siblingIds.length),
      siblingIds: siblingIds.length > 0 ? siblingIds : [m.id],
    };
  });
}

export function ensureConversationBranchLinks(conversationId: string, userId: string): void {
  const all = getAllConversationMessagesRaw(conversationId, userId);
  if (all.length === 0) return;
  if (hasAnyBranchLinks(all)) return;

  const updateParent = db.prepare(
    'UPDATE messages SET parent_id = ?, selected_child_id = ? WHERE id = ? AND conversation_id = ? AND user_id = ?'
  );
  const updateLeaf = db.prepare(
    'UPDATE conversations SET active_leaf_id = ? WHERE id = ? AND user_id = ?'
  );
  db.exec('BEGIN');
  try {
    for (let i = 0; i < all.length; i += 1) {
      const parentId = i === 0 ? null : all[i - 1].id;
      const selectedChildId = i + 1 < all.length ? all[i + 1].id : null;
      updateParent.run(parentId, selectedChildId, all[i].id, conversationId, userId);
    }
    updateLeaf.run(all[all.length - 1].id, conversationId, userId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getUserMessage(conversationId: string, userId: string, messageId: string): ChatMessage | null {
  const row = db
    .prepare('SELECT * FROM messages WHERE id = ? AND conversation_id = ? AND user_id = ? LIMIT 1')
    .get(messageId, conversationId, userId) as Record<string, unknown> | undefined;
  return row ? mapMessage(row) : null;
}

export function setConversationActiveLeaf(
  conversationId: string,
  userId: string,
  activeLeafId: string | null
): void {
  db.prepare('UPDATE conversations SET active_leaf_id = ? WHERE id = ? AND user_id = ?').run(
    activeLeafId,
    conversationId,
    userId
  );
}

export function getActiveLeafIdForNewTurn(conversationId: string, userId: string): string | null {
  const convRow = db
    .prepare('SELECT active_leaf_id FROM conversations WHERE id = ? AND user_id = ? LIMIT 1')
    .get(conversationId, userId) as { active_leaf_id?: string | null } | undefined;
  if (!convRow) return null;
  if (convRow.active_leaf_id !== undefined && convRow.active_leaf_id !== null) {
    return convRow.active_leaf_id;
  }
  const all = getAllConversationMessagesRaw(conversationId, userId);
  if (all.length === 0) return null;
  // If branch links exist and active_leaf_id is explicitly NULL, we're inserting a new root sibling.
  if (hasAnyBranchLinks(all)) return null;
  return all[all.length - 1].id;
}

export function switchConversationMessageBranch(
  conversationId: string,
  userId: string,
  messageId: string
): ChatMessage[] | null {
  ensureConversationBranchLinks(conversationId, userId);
  const all = getAllConversationMessagesRaw(conversationId, userId);
  const byId = new Map(all.map((m) => [m.id, m]));
  const target = byId.get(messageId);
  if (!target) return null;

  // Remember this choice on the parent so future switches back restore this branch.
  if (target.parentId && byId.has(target.parentId)) {
    db.prepare(
      'UPDATE messages SET selected_child_id = ? WHERE id = ? AND conversation_id = ? AND user_id = ?'
    ).run(target.id, target.parentId, conversationId, userId);
  }

  const childrenByParent = new Map<string, ChatMessage[]>();
  for (const m of all) {
    if (!m.parentId) continue;
    const list = childrenByParent.get(m.parentId) ?? [];
    list.push(m);
    childrenByParent.set(m.parentId, list);
  }

  // Walk down from the selected message to the remembered (or latest) leaf.
  let leaf: ChatMessage = target;
  const visited = new Set<string>([target.id]);
  while (true) {
    const children = childrenByParent.get(leaf.id) ?? [];
    if (children.length === 0) break;
    const next =
      (leaf.selectedChildId && children.find((c) => c.id === leaf.selectedChildId)) ||
      children[children.length - 1];
    if (!next || visited.has(next.id)) break;
    visited.add(next.id);
    leaf = next;
  }

  setConversationActiveLeaf(conversationId, userId, leaf.id);
  return listUserMessages(conversationId, userId);
}

export function attachMessageBranchMeta(
  conversationId: string,
  userId: string,
  message: ChatMessage
): ChatMessage {
  const path = listUserMessages(conversationId, userId);
  const found = path.find((m) => m.id === message.id);
  if (!found) return message;
  return {
    ...message,
    parentId: found.parentId,
    selectedChildId: found.selectedChildId,
    versionIndex: found.versionIndex,
    versionCount: found.versionCount,
    siblingIds: found.siblingIds,
  };
}

export function listUserMessages(conversationId: string, userId: string): ChatMessage[] {
  const convRow = db
    .prepare('SELECT active_leaf_id FROM conversations WHERE id = ? AND user_id = ? LIMIT 1')
    .get(conversationId, userId) as { active_leaf_id?: string | null } | undefined;
  const all = getAllConversationMessagesRaw(conversationId, userId);
  const activeLeafId =
    convRow && 'active_leaf_id' in convRow ? (convRow.active_leaf_id ?? undefined) : undefined;
  // Distinguish explicit SQL NULL (when branches exist) from uninitialized legacy chats.
  const effectiveLeaf =
    convRow?.active_leaf_id === null && hasAnyBranchLinks(all) ? null : activeLeafId;
  return buildActiveBranchPath(all, effectiveLeaf);
}

export function saveMessage(msg: ChatMessage): ChatMessage {
  db.prepare(
    `INSERT INTO messages (
      id, conversation_id, user_id, role, content, attachments_json, thought, blocks_json, tool_calls_json, plan_json,
      permissions_json, trace_json, model_entry_id, model_display_name, stop_reason, error, parent_id, selected_child_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      content = excluded.content,
      attachments_json = excluded.attachments_json,
      thought = excluded.thought,
      blocks_json = excluded.blocks_json,
      tool_calls_json = excluded.tool_calls_json,
      plan_json = excluded.plan_json,
      permissions_json = excluded.permissions_json,
      trace_json = excluded.trace_json,
      model_entry_id = excluded.model_entry_id,
      model_display_name = excluded.model_display_name,
      stop_reason = excluded.stop_reason,
      error = excluded.error,
      parent_id = COALESCE(excluded.parent_id, messages.parent_id),
      selected_child_id = COALESCE(excluded.selected_child_id, messages.selected_child_id)`
  ).run(
    msg.id,
    msg.conversationId,
    msg.userId,
    msg.role,
    msg.content,
    msg.attachments ? JSON.stringify(msg.attachments) : null,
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
    msg.parentId ?? null,
    msg.selectedChildId ?? null,
    msg.createdAt
  );
  if (msg.parentId) {
    db.prepare(
      'UPDATE messages SET selected_child_id = ? WHERE id = ? AND conversation_id = ? AND user_id = ?'
    ).run(msg.id, msg.parentId, msg.conversationId, msg.userId);
  }
  return msg;
}

/**
 * Atomically insert a user + assistant turn pair inside a single SQLite write transaction.
 * When `explicitParentId` is undefined (normal new messages), re-reads `active_leaf_id` inside
 * the transaction so concurrent or reconnecting devices always append in order and never collide
 * on the same parent slot or timestamp.
 */
export function createTurnMessages(
  conversationId: string,
  userId: string,
  userMsg: ChatMessage,
  assistantMsg: ChatMessage,
  explicitParentId?: string | null
): { userMsg: ChatMessage; assistantMsg: ChatMessage } {
  const insertStmt = db.prepare(
    `INSERT INTO messages (
      id, conversation_id, user_id, role, content, attachments_json, thought, blocks_json, tool_calls_json, plan_json,
      permissions_json, trace_json, model_entry_id, model_display_name, stop_reason, error, parent_id, selected_child_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const updateChildStmt = db.prepare(
    'UPDATE messages SET selected_child_id = ? WHERE id = ? AND conversation_id = ? AND user_id = ?'
  );
  const updateLeafStmt = db.prepare(
    'UPDATE conversations SET active_leaf_id = ? WHERE id = ? AND user_id = ?'
  );
  const maxCreatedStmt = db.prepare(
    'SELECT MAX(created_at) AS max_ts FROM messages WHERE conversation_id = ? AND user_id = ?'
  );

  db.exec('BEGIN IMMEDIATE');
  try {
    const resolvedParentId =
      explicitParentId !== undefined
        ? explicitParentId
        : getActiveLeafIdForNewTurn(conversationId, userId);

    const maxRow = maxCreatedStmt.get(conversationId, userId) as { max_ts?: number | null } | undefined;
    const prevMaxTs = Number(maxRow?.max_ts ?? 0);
    const userCreatedAt = Math.max(userMsg.createdAt, prevMaxTs + 1);
    const assistantCreatedAt = Math.max(assistantMsg.createdAt, userCreatedAt + 1);

    const finalUserMsg: ChatMessage = {
      ...userMsg,
      parentId: resolvedParentId,
      createdAt: userCreatedAt,
    };
    const finalAssistantMsg: ChatMessage = {
      ...assistantMsg,
      parentId: finalUserMsg.id,
      createdAt: assistantCreatedAt,
    };

    insertStmt.run(
      finalUserMsg.id,
      finalUserMsg.conversationId,
      finalUserMsg.userId,
      finalUserMsg.role,
      finalUserMsg.content,
      finalUserMsg.attachments ? JSON.stringify(finalUserMsg.attachments) : null,
      finalUserMsg.thought ?? null,
      finalUserMsg.blocks ? JSON.stringify(finalUserMsg.blocks) : null,
      finalUserMsg.toolCalls ? JSON.stringify(finalUserMsg.toolCalls) : null,
      finalUserMsg.plan ? JSON.stringify(finalUserMsg.plan) : null,
      finalUserMsg.permissions ? JSON.stringify(finalUserMsg.permissions) : null,
      finalUserMsg.trace ? JSON.stringify(finalUserMsg.trace) : null,
      finalUserMsg.modelEntryId ?? null,
      finalUserMsg.modelDisplayName ?? null,
      finalUserMsg.stopReason ?? null,
      finalUserMsg.error ?? null,
      finalUserMsg.parentId ?? null,
      finalAssistantMsg.id,
      finalUserMsg.createdAt
    );

    if (finalUserMsg.parentId) {
      updateChildStmt.run(finalUserMsg.id, finalUserMsg.parentId, conversationId, userId);
    }

    insertStmt.run(
      finalAssistantMsg.id,
      finalAssistantMsg.conversationId,
      finalAssistantMsg.userId,
      finalAssistantMsg.role,
      finalAssistantMsg.content,
      finalAssistantMsg.attachments ? JSON.stringify(finalAssistantMsg.attachments) : null,
      finalAssistantMsg.thought ?? null,
      finalAssistantMsg.blocks ? JSON.stringify(finalAssistantMsg.blocks) : null,
      finalAssistantMsg.toolCalls ? JSON.stringify(finalAssistantMsg.toolCalls) : null,
      finalAssistantMsg.plan ? JSON.stringify(finalAssistantMsg.plan) : null,
      finalAssistantMsg.permissions ? JSON.stringify(finalAssistantMsg.permissions) : null,
      finalAssistantMsg.trace ? JSON.stringify(finalAssistantMsg.trace) : null,
      finalAssistantMsg.modelEntryId ?? null,
      finalAssistantMsg.modelDisplayName ?? null,
      finalAssistantMsg.stopReason ?? null,
      finalAssistantMsg.error ?? null,
      finalAssistantMsg.parentId ?? null,
      null,
      finalAssistantMsg.createdAt
    );

    updateLeafStmt.run(finalAssistantMsg.id, conversationId, userId);
    db.exec('COMMIT');
    return { userMsg: finalUserMsg, assistantMsg: finalAssistantMsg };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function deleteUserMessagesFrom(conversationId: string, userId: string, createdAtInclusive: number): void {
  db.prepare('DELETE FROM messages WHERE conversation_id = ? AND user_id = ? AND created_at >= ?').run(
    conversationId,
    userId,
    createdAtInclusive
  );
  const remaining = getAllConversationMessagesRaw(conversationId, userId);
  const nextLeaf =
    hasAnyBranchLinks(remaining) && remaining.length > 0
      ? remaining[remaining.length - 1].id
      : null;
  setConversationActiveLeaf(conversationId, userId, nextLeaf);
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

// ---- Projects / Folders (strictly scoped by user_id) ----
export function getProjectWorkspaceDir(userId: string, projectId: string): string {
  const safeUser = userId.replace(/[^a-zA-Z0-9_-]/g, '');
  const safeProj = projectId.replace(/[^a-zA-Z0-9_-]/g, '');
  const dir = resolve(PROJECTS_DIR, safeUser, safeProj);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function countDirFilesRecursive(dir: string, depth = 0): number {
  if (!existsSync(dir) || depth > 4) return 0;
  let total = 0;
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        total += countDirFilesRecursive(resolve(dir, entry.name), depth + 1);
      } else {
        total += 1;
      }
    }
  } catch {
    // ignore
  }
  return total;
}

function mapProject(r: Record<string, unknown>): Project {
  const id = String(r.id);
  const userId = String(r.user_id);
  const dir = resolve(
    PROJECTS_DIR,
    userId.replace(/[^a-zA-Z0-9_-]/g, ''),
    id.replace(/[^a-zA-Z0-9_-]/g, '')
  );
  return {
    id,
    userId,
    name: String(r.name),
    description: r.description ? String(r.description) : '',
    instructions: r.instructions ? String(r.instructions) : '',
    chatCount:
      r.chat_count === undefined || r.chat_count === null ? undefined : Number(r.chat_count),
    fileCount: countDirFilesRecursive(dir),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    lastAccessedAt: r.last_accessed_at ? Number(r.last_accessed_at) : Number(r.updated_at),
  };
}

export function listUserProjects(userId: string): Project[] {
  const rows = db
    .prepare(
      `SELECT p.*,
        (SELECT COUNT(*) FROM conversations c WHERE c.project_id = p.id AND c.user_id = p.user_id) AS chat_count
       FROM projects p
       WHERE p.user_id = ?
       ORDER BY p.updated_at DESC`
    )
    .all(userId) as Array<Record<string, unknown>>;
  return rows.map(mapProject);
}

export function getUserProject(projectId: string, userId: string): Project | null {
  const row = db
    .prepare(
      `SELECT p.*,
        (SELECT COUNT(*) FROM conversations c WHERE c.project_id = p.id AND c.user_id = p.user_id) AS chat_count
       FROM projects p
       WHERE p.id = ? AND p.user_id = ?`
    )
    .get(projectId, userId) as Record<string, unknown> | undefined;
  return row ? mapProject(row) : null;
}

export function upsertProject(input: {
  id?: string;
  userId: string;
  name: string;
  description?: string | null;
  instructions?: string;
}): Project {
  const now = Date.now();
  const id = input.id?.trim() || `prj_${randomBytes(6).toString('hex')}`;
  const existing = getUserProject(id, input.userId);
  if (input.id && !existing) {
    // Prevent overwriting another user's project id
    const anyRow = db.prepare('SELECT 1 FROM projects WHERE id = ?').get(id);
    if (anyRow) {
      throw new Error('Project not found');
    }
  }
  const name = input.name.trim() || existing?.name || 'Untitled Project';
  db.prepare(
    `INSERT INTO projects (id, user_id, name, description, instructions, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       description = excluded.description,
       instructions = excluded.instructions,
       updated_at = excluded.updated_at`
  ).run(
    id,
    input.userId,
    name,
    (input.description ?? existing?.description ?? '').trim(),
    input.instructions !== undefined ? input.instructions : existing?.instructions ?? '',
    existing?.createdAt ?? now,
    now
  );
  getProjectWorkspaceDir(input.userId, id);
  return getUserProject(id, input.userId)!;
}

export function deleteUserProject(
  projectId: string,
  userId: string,
  deleteChats = false
): boolean {
  const existing = getUserProject(projectId, userId);
  if (!existing) return false;
  if (deleteChats) {
    const convs = db
      .prepare('SELECT id FROM conversations WHERE project_id = ? AND user_id = ?')
      .all(projectId, userId) as Array<{ id: string }>;
    for (const c of convs) {
      deleteUserConversation(c.id, userId);
    }
  } else {
    db.prepare('UPDATE conversations SET project_id = NULL WHERE project_id = ? AND user_id = ?').run(
      projectId,
      userId
    );
  }
  try {
    rmSync(
      resolve(
        PROJECTS_DIR,
        userId.replace(/[^a-zA-Z0-9_-]/g, ''),
        projectId.replace(/[^a-zA-Z0-9_-]/g, '')
      ),
      { recursive: true, force: true }
    );
  } catch {
    // ignore
  }
  const res = db.prepare('DELETE FROM projects WHERE id = ? AND user_id = ?').run(projectId, userId);
  return res.changes > 0;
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
    lastAccessedAt: r.last_accessed_at ? Number(r.last_accessed_at) : Number(r.updated_at),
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
    ownerUserId: r.owner_user_id ? String(r.owner_user_id) : null,
    publishedToMarketplace:
      r.published_to_marketplace === undefined ? true : Boolean(r.published_to_marketplace),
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
    .prepare('SELECT * FROM mcp_servers WHERE owner_user_id IS NULL ORDER BY created_at ASC')
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => mapMcpServer(r, includeSecrets));
}

export function listUserPersonalMcpServers(userId: string, includeSecrets = false): McpServerConfig[] {
  const rows = db
    .prepare('SELECT * FROM mcp_servers WHERE owner_user_id = ? ORDER BY created_at ASC')
    .all(userId) as Array<Record<string, unknown>>;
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
  server: McpServerConfig | null | undefined,
  userId?: string | null
): boolean {
  if (!server || !server.enabled || server.accessScope === 'hidden') return false;
  if (server.ownerUserId) {
    return Boolean(userId && server.ownerUserId === userId);
  }
  if (server.accessScope === 'admin_only' && userRole !== 'admin') return false;
  return true;
}

export function listUserInstalledMcpServerIds(userId: string): Set<string> {
  const rows = db
    .prepare('SELECT server_id FROM user_mcp_installs WHERE user_id = ?')
    .all(userId) as Array<{ server_id: string }>;
  return new Set(rows.map((r) => r.server_id));
}

export function isUserMcpInstalled(userId: string, serverId: string): boolean {
  const row = db
    .prepare('SELECT 1 FROM user_mcp_installs WHERE user_id = ? AND server_id = ? LIMIT 1')
    .get(userId, serverId);
  return Boolean(row);
}

export function installMarketplaceMcpServer(userId: string, serverId: string): void {
  db.prepare(
    'INSERT OR IGNORE INTO user_mcp_installs (user_id, server_id, created_at) VALUES (?, ?, ?)'
  ).run(userId, serverId, Date.now());
}

export function uninstallMarketplaceMcpServer(userId: string, serverId: string): boolean {
  deleteUserMcpCredential(userId, serverId);
  const res = db
    .prepare('DELETE FROM user_mcp_installs WHERE user_id = ? AND server_id = ?')
    .run(userId, serverId);
  return res.changes > 0;
}

export function upsertMcpServer(
  input: Partial<McpServerConfig> & { name: string }
): McpServerConfig {
  const now = Date.now();
  const isPersonal = Boolean(input.ownerUserId);
  const id = input.id?.trim()
    ? sanitizeMcpId(input.id)
    : isPersonal
      ? `umcp_${randomBytes(6).toString('hex')}`
      : sanitizeMcpId(input.name);
  const existing = getMcpServer(id, true);
  if (existing && existing.ownerUserId && existing.ownerUserId !== (input.ownerUserId ?? null)) {
    throw new Error('MCP server not found');
  }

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

  const ownerUserId =
    input.ownerUserId !== undefined ? input.ownerUserId : existing?.ownerUserId ?? null;
  const publishedToMarketplace =
    ownerUserId !== null
      ? 0
      : (input.publishedToMarketplace ?? existing?.publishedToMarketplace ?? true)
        ? 1
        : 0;

  db.prepare(
    `INSERT INTO mcp_servers (
      id, owner_user_id, published_to_marketplace, name, description, transport, url, command, args_json, headers_json, env_json,
      auth_mode, shared_secret_enc, credential_fields_json, oauth_config_enc,
      access_scope, enabled, default_enabled, last_status, last_error, last_tools_json,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      published_to_marketplace = excluded.published_to_marketplace,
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
    ownerUserId,
    publishedToMarketplace,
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

export function listMarketplaceMcpServers(
  userId: string,
  userRole: UserRole
): McpMarketplaceItem[] {
  const settings = getSiteSettings();
  if (!settings.customMcpEnabled || !settings.mcpMarketplaceEnabled) return [];
  const installedIds = listUserInstalledMcpServerIds(userId);
  return listAllMcpServers(false)
    .filter((s) => canUserAccessMcpServer(userRole, s, userId) && s.publishedToMarketplace !== false)
    .map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description,
      transport: s.transport,
      authMode: s.authMode,
      credentialFields:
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
          : s.credentialFields ?? [],
      tools: s.lastTools ?? [],
      installed: installedIds.has(s.id),
      accessScope: s.accessScope,
      lastStatus: s.lastStatus ?? 'unknown',
      lastError: s.lastError ?? null,
    }));
}

export function listUserMcpServers(userId: string, userRole: UserRole): UserMcpServerView[] {
  const settings = getSiteSettings();
  if (!settings.customMcpEnabled) return [];
  const installedIds = listUserInstalledMcpServerIds(userId);
  const marketplaceInstalled = settings.mcpMarketplaceEnabled
    ? listAllMcpServers(false).filter(
        (s) => installedIds.has(s.id) && canUserAccessMcpServer(userRole, s, userId)
      )
    : [];
  const personalServers =
    settings.userCustomMcpEnabled || userRole === 'admin'
      ? listUserPersonalMcpServers(userId, false).filter((s) =>
          canUserAccessMcpServer(userRole, s, userId)
        )
      : [];

  const servers = [...personalServers, ...marketplaceInstalled];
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
      ownerUserId: s.ownerUserId ?? null,
      isPersonal: Boolean(s.ownerUserId),
      installed: !s.ownerUserId ? installedIds.has(s.id) : true,
      url: s.ownerUserId ? s.url ?? null : null,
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
  web: true,
  browser: true,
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
    web: obj.web !== undefined ? Boolean(obj.web) : true,
    browser: obj.browser !== undefined ? Boolean(obj.browser) : true,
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
    defaultPermissionPolicy: normalizePermissionPolicy(r.default_permission_policy),
    maxPermissionPolicy: normalizePermissionPolicy(r.max_permission_policy),
    enabledTools: normalizeAgentTools(parseJsonSafe(r.enabled_tools_json, DEFAULT_AGENT_TOOLS)),
    enabled: Boolean(r.enabled) && accessScope !== 'hidden',
    files: listAgentFiles(id),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    lastAccessedAt: r.last_accessed_at ? Number(r.last_accessed_at) : Number(r.updated_at),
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
  description?: string | null;
  iconKey?: ModelIconKey;
  providerGroup?: string | null;
  baseModelId: string;
  systemPrompt?: string;
  temperature?: number | null;
  defaultThinkingLevel?: ThinkingLevel | null;
  defaultPermissionPolicy?: PermissionPolicy | null;
  maxPermissionPolicy?: PermissionPolicy | null;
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
  const defaultPermissionPolicy =
    input.defaultPermissionPolicy !== undefined
      ? normalizePermissionPolicy(input.defaultPermissionPolicy)
      : existing?.defaultPermissionPolicy ?? null;
  const maxPermissionPolicy =
    input.maxPermissionPolicy !== undefined
      ? normalizePermissionPolicy(input.maxPermissionPolicy)
      : existing?.maxPermissionPolicy ?? null;

  db.prepare(
    `INSERT INTO agents (
      id, owner_user_id, is_global, access_scope, name, description, icon_key, provider_group,
      base_model_id, system_prompt, temperature, default_thinking_level, default_permission_policy, max_permission_policy, enabled_tools_json,
      enabled, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      default_permission_policy = excluded.default_permission_policy,
      max_permission_policy = excluded.max_permission_policy,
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
    defaultPermissionPolicy,
    maxPermissionPolicy,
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

// ---- Per-User Model & Agent Visibility + Permissions ----
export function listUserModelPermissions(userId: string): Map<string, PermissionPolicy> {
  const rows = db
    .prepare('SELECT entry_id, permission_policy FROM user_model_permissions WHERE user_id = ?')
    .all(userId) as Array<{ entry_id: string; permission_policy: string }>;
  const map = new Map<string, PermissionPolicy>();
  for (const r of rows) {
    const norm = normalizePermissionPolicy(r.permission_policy);
    if (norm) map.set(r.entry_id, norm);
  }
  return map;
}

export function setUserModelPermission(
  userId: string,
  entryId: string,
  policy: PermissionPolicy | null
): void {
  const norm = normalizePermissionPolicy(policy);
  if (!norm) {
    db.prepare('DELETE FROM user_model_permissions WHERE user_id = ? AND entry_id = ?').run(
      userId,
      entryId
    );
    return;
  }
  db.prepare(
    `INSERT INTO user_model_permissions (user_id, entry_id, permission_policy, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id, entry_id) DO UPDATE SET
       permission_policy = excluded.permission_policy,
       updated_at = excluded.updated_at`
  ).run(userId, entryId, norm, Date.now());
}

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
  const userPermMap = listUserModelPermissions(userId);
  const allProviders = listProviders();
  const providerMap = new Map(allProviders.map((p) => [p.id, p]));
  const providerCommandMap = new Map(allProviders.map((p) => [p.id, p.cachedCommands ?? []]));
  const providerContextMap = new Map(allProviders.map((p) => [p.id, p.contextWindowTokens ?? null]));
  const defaultCtx = getSiteSettings().defaultContextWindowTokens;
  const baseModels: UserModelOption[] = listUserModels(userRole).map((m) => {
    const userOverride = userPermMap.get(m.id) ?? null;
    const effective = resolveEffectivePermissionSettings({
      providerDefault: m.defaultPermissionPolicy,
      providerMax: m.maxPermissionPolicy,
      userOverride,
    });
    return {
      ...m,
      kind: 'model',
      isHidden: hiddenSet.has(m.id),
      defaultPermissionPolicy: effective.defaultPermissionPolicy,
      maxPermissionPolicy: effective.maxPermissionPolicy,
      userPermissionPolicy: userOverride,
    };
  });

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
    const baseProv = providerMap.get(check.baseModel.providerId);
    const userOverride = userPermMap.get(ag.id) ?? null;
    const perms = resolveEffectivePermissionSettings({
      providerDefault: baseProv?.defaultPermissionPolicy ?? null,
      providerMax: baseProv?.maxPermissionPolicy ?? null,
      modelDefault: check.baseModel.defaultPermissionPolicy ?? null,
      modelMax: check.baseModel.maxPermissionPolicy ?? null,
      agentDefault: ag.defaultPermissionPolicy ?? null,
      agentMax: ag.maxPermissionPolicy ?? null,
      userOverride,
    });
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
      contextWindowTokens:
        check.baseModel.contextWindowTokens ??
        providerContextMap.get(check.baseModel.providerId) ??
        defaultCtx,
      defaultPermissionPolicy: perms.defaultPermissionPolicy,
      maxPermissionPolicy: perms.maxPermissionPolicy,
      userPermissionPolicy: userOverride,
      availableCommands: providerCommandMap.get(check.baseModel.providerId) ?? [],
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
  defaultPermissionPolicy: PermissionPolicy;
  maxPermissionPolicy: PermissionPolicy;
} | null {
  const userOverride = listUserModelPermissions(userId).get(entryId) ?? null;
  const direct = getModelEntry(entryId);
  if (direct) {
    const provider = getProvider(direct.providerId);
    if (!canUserAccessModel(userRole, direct, provider)) return null;
    const perms = resolveEffectivePermissionSettings({
      providerDefault: provider?.defaultPermissionPolicy ?? null,
      providerMax: provider?.maxPermissionPolicy ?? null,
      modelDefault: direct.defaultPermissionPolicy ?? null,
      modelMax: direct.maxPermissionPolicy ?? null,
      userOverride,
    });
    return {
      modelEntry: direct,
      provider: provider!,
      agent: null,
      ...perms,
    };
  }

  const ag = getAgentById(entryId);
  if (!ag) return null;
  const check = canUserAccessAgent(userId, userRole, ag);
  if (!check.allowed || !check.baseModel || !check.provider) return null;

  const perms = resolveEffectivePermissionSettings({
    providerDefault: check.provider.defaultPermissionPolicy ?? null,
    providerMax: check.provider.maxPermissionPolicy ?? null,
    modelDefault: check.baseModel.defaultPermissionPolicy ?? null,
    modelMax: check.baseModel.maxPermissionPolicy ?? null,
    agentDefault: ag.defaultPermissionPolicy ?? null,
    agentMax: ag.maxPermissionPolicy ?? null,
    userOverride,
  });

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

  return {
    modelEntry: effectiveModel,
    provider: check.provider,
    agent: ag,
    ...perms,
  };
}

// ---- Custom Prompts ----
export function normalizePromptSlug(raw: string, fallback = 'prompt'): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/^\/+/, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || fallback;
}

function mapCustomPrompt(r: Record<string, unknown>): CustomPrompt {
  return {
    id: String(r.id),
    ownerUserId: String(r.owner_user_id),
    isGlobal: Boolean(r.is_global),
    accessScope:
      r.access_scope === 'admin_only' || r.access_scope === 'hidden' ? r.access_scope : 'all',
    name: String(r.name),
    slug: String(r.slug),
    description: r.description ? String(r.description) : '',
    content: r.content ? String(r.content) : '',
    enabled: r.enabled === undefined ? true : Boolean(r.enabled),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    lastAccessedAt: r.last_accessed_at ? Number(r.last_accessed_at) : Number(r.updated_at),
  };
}

export function getCustomPromptById(id: string): CustomPrompt | null {
  const row = db.prepare('SELECT * FROM custom_prompts WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? mapCustomPrompt(row) : null;
}

export function listAdminPrompts(adminUserId?: string): CustomPrompt[] {
  const rows = adminUserId
    ? (db
        .prepare(
          'SELECT * FROM custom_prompts WHERE is_global = 1 OR owner_user_id = ? ORDER BY is_global DESC, updated_at DESC'
        )
        .all(adminUserId) as Array<Record<string, unknown>>)
    : (db
        .prepare('SELECT * FROM custom_prompts WHERE is_global = 1 ORDER BY updated_at DESC')
        .all() as Array<Record<string, unknown>>);
  return rows.map(mapCustomPrompt);
}

export function listUserPrompts(userId: string, userRole: UserRole): CustomPrompt[] {
  if (!getSiteSettings().customPromptsEnabled && userRole !== 'admin') {
    return [];
  }
  const rows = db
    .prepare(
      `SELECT * FROM custom_prompts
       WHERE (is_global = 0 AND owner_user_id = ?)
          OR (is_global = 1 AND enabled = 1 AND access_scope != 'hidden' AND (access_scope = 'all' OR ? = 'admin'))
       ORDER BY is_global ASC, updated_at DESC`
    )
    .all(userId, userRole) as Array<Record<string, unknown>>;
  return rows.map(mapCustomPrompt);
}

export function upsertCustomPrompt(input: {
  id?: string;
  ownerUserId: string;
  isGlobal?: boolean;
  accessScope?: ModelAccessScope;
  name: string;
  slug?: string;
  description?: string | null;
  content: string;
  enabled?: boolean;
}): CustomPrompt {
  const now = Date.now();
  const id = input.id?.trim() || `prm_${randomBytes(6).toString('hex')}`;
  const existing = getCustomPromptById(id);
  const name = input.name.trim() || existing?.name || 'Untitled Prompt';
  const slug = normalizePromptSlug(input.slug || name, id.slice(-6));
  const isGlobal = Boolean(input.isGlobal);
  const accessScope: ModelAccessScope =
    input.accessScope === 'admin_only' || input.accessScope === 'hidden'
      ? input.accessScope
      : 'all';
  const enabledInt =
    input.enabled === undefined ? (existing?.enabled === false ? 0 : 1) : input.enabled ? 1 : 0;

  db.prepare(
    `INSERT INTO custom_prompts (
      id, owner_user_id, is_global, access_scope, name, slug, description, content, enabled, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      is_global = excluded.is_global,
      access_scope = excluded.access_scope,
      name = excluded.name,
      slug = excluded.slug,
      description = excluded.description,
      content = excluded.content,
      enabled = excluded.enabled,
      updated_at = excluded.updated_at`
  ).run(
    id,
    existing?.ownerUserId ?? input.ownerUserId,
    isGlobal ? 1 : 0,
    accessScope,
    name,
    slug,
    (input.description ?? existing?.description ?? '').trim(),
    input.content ?? existing?.content ?? '',
    enabledInt,
    existing?.createdAt ?? now,
    now
  );

  return getCustomPromptById(id)!;
}

export function deleteCustomPrompt(id: string): boolean {
  const res = db.prepare('DELETE FROM custom_prompts WHERE id = ?').run(id);
  return res.changes > 0;
}

// ---- Skills ----
function mapSkill(r: Record<string, unknown>): CustomSkill {
  return {
    id: String(r.id),
    ownerUserId: String(r.owner_user_id),
    isGlobal: Boolean(r.is_global),
    accessScope:
      r.access_scope === 'admin_only' || r.access_scope === 'hidden' ? r.access_scope : 'all',
    name: String(r.name),
    slug: String(r.slug),
    description: r.description ? String(r.description) : '',
    instructions: r.instructions ? String(r.instructions) : '',
    enabled: r.enabled === undefined ? true : Boolean(r.enabled),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    lastAccessedAt: r.last_accessed_at ? Number(r.last_accessed_at) : Number(r.updated_at),
  };
}

export function getSkillById(id: string): CustomSkill | null {
  const row = db.prepare('SELECT * FROM skills WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? mapSkill(row) : null;
}

export function listAdminSkills(adminUserId?: string): CustomSkill[] {
  const rows = adminUserId
    ? (db
        .prepare(
          'SELECT * FROM skills WHERE is_global = 1 OR owner_user_id = ? ORDER BY is_global DESC, updated_at DESC'
        )
        .all(adminUserId) as Array<Record<string, unknown>>)
    : (db
        .prepare('SELECT * FROM skills WHERE is_global = 1 ORDER BY updated_at DESC')
        .all() as Array<Record<string, unknown>>);
  return rows.map(mapSkill);
}

export function listUserSkills(userId: string, userRole: UserRole): CustomSkill[] {
  if (!getSiteSettings().customSkillsEnabled && userRole !== 'admin') {
    return [];
  }
  const disabledRows = db
    .prepare('SELECT skill_id FROM user_disabled_skills WHERE user_id = ?')
    .all(userId) as Array<{ skill_id: string }>;
  const disabledSet = new Set(disabledRows.map((d) => d.skill_id));

  const rows = db
    .prepare(
      `SELECT * FROM skills
       WHERE (is_global = 0 AND owner_user_id = ?)
          OR (is_global = 1 AND enabled = 1 AND access_scope != 'hidden' AND (access_scope = 'all' OR ? = 'admin'))
       ORDER BY is_global ASC, updated_at DESC`
    )
    .all(userId, userRole) as Array<Record<string, unknown>>;

  return rows.map((row) => {
    const sk = mapSkill(row);
    return {
      ...sk,
      userDisabled: disabledSet.has(sk.id),
    };
  });
}

export function listActiveUserSkills(userId: string, userRole: UserRole): CustomSkill[] {
  return listUserSkills(userId, userRole).filter((s) => s.enabled && !s.userDisabled);
}

export function setUserSkillEnabled(userId: string, skillId: string, enabled: boolean): void {
  if (enabled) {
    db.prepare('DELETE FROM user_disabled_skills WHERE user_id = ? AND skill_id = ?').run(
      userId,
      skillId
    );
  } else {
    db.prepare(
      'INSERT OR IGNORE INTO user_disabled_skills (user_id, skill_id, created_at) VALUES (?, ?, ?)'
    ).run(userId, skillId, Date.now());
  }
}

export function upsertSkill(input: {
  id?: string;
  ownerUserId: string;
  isGlobal?: boolean;
  accessScope?: ModelAccessScope;
  name: string;
  slug?: string;
  description?: string | null;
  instructions: string;
  enabled?: boolean;
}): CustomSkill {
  const now = Date.now();
  const id = input.id?.trim() || `skl_${randomBytes(6).toString('hex')}`;
  const existing = getSkillById(id);
  const name = input.name.trim() || existing?.name || 'Untitled Skill';
  const slug = normalizePromptSlug(input.slug || name, id.slice(-6));
  const isGlobal = Boolean(input.isGlobal);
  const accessScope: ModelAccessScope =
    input.accessScope === 'admin_only' || input.accessScope === 'hidden'
      ? input.accessScope
      : 'all';
  const enabledInt =
    input.enabled === undefined ? (existing?.enabled === false ? 0 : 1) : input.enabled ? 1 : 0;

  db.prepare(
    `INSERT INTO skills (
      id, owner_user_id, is_global, access_scope, name, slug, description, instructions, enabled, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      is_global = excluded.is_global,
      access_scope = excluded.access_scope,
      name = excluded.name,
      slug = excluded.slug,
      description = excluded.description,
      instructions = excluded.instructions,
      enabled = excluded.enabled,
      updated_at = excluded.updated_at`
  ).run(
    id,
    existing?.ownerUserId ?? input.ownerUserId,
    isGlobal ? 1 : 0,
    accessScope,
    name,
    slug,
    (input.description ?? existing?.description ?? '').trim(),
    input.instructions ?? existing?.instructions ?? '',
    enabledInt,
    existing?.createdAt ?? now,
    now
  );

  return getSkillById(id)!;
}

export function deleteSkill(id: string): boolean {
  const res = db.prepare('DELETE FROM skills WHERE id = ?').run(id);
  return res.changes > 0;
}

// ---- Conversation Read State & Full-Text Message Search ----
export function markConversationRead(id: string, userId: string): Conversation | null {
  const res = db
    .prepare('UPDATE conversations SET unread_count = 0 WHERE id = ? AND user_id = ?')
    .run(id, userId);
  if (res.changes === 0) return null;
  return getUserConversation(id, userId);
}

export function incrementConversationUnread(id: string, userId: string): Conversation | null {
  const res = db
    .prepare(
      'UPDATE conversations SET unread_count = COALESCE(unread_count, 0) + 1 WHERE id = ? AND user_id = ?'
    )
    .run(id, userId);
  if (res.changes === 0) return null;
  return getUserConversation(id, userId);
}

function buildSearchSnippet(text: string, query: string, maxLen = 140): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const idx = clean.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) return clean.slice(0, maxLen) + (clean.length > maxLen ? '…' : '');
  const contextBefore = 36;
  const start = Math.max(0, idx - contextBefore);
  const end = Math.min(clean.length, start + maxLen);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < clean.length ? '…' : '';
  return `${prefix}${clean.slice(start, end)}${suffix}`;
}

export function searchUserConversations(
  userId: string,
  rawQuery: string,
  options?: { includeArchived?: boolean; limit?: number }
): ConversationSearchResult[] {
  const q = rawQuery.trim();
  if (!q) return [];
  const limit = Math.min(100, Math.max(1, options?.limit ?? 40));
  const escaped = q.replace(/[\\%_]/g, (m) => `\\${m}`);
  const pattern = `%${escaped}%`;
  const archivedSql = options?.includeArchived ? '' : 'AND COALESCE(c.archived, 0) = 0';

  const titleMatches = db
    .prepare(
      `SELECT c.*,
        (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND m.user_id = c.user_id) AS message_count
       FROM conversations c
       WHERE c.user_id = ? ${archivedSql} AND LOWER(c.title) LIKE LOWER(?) ESCAPE '\\'
       ORDER BY c.updated_at DESC
       LIMIT ?`
    )
    .all(userId, pattern, limit) as Array<Record<string, unknown>>;

  const messageMatches = db
    .prepare(
      `SELECT c.*,
        (SELECT COUNT(*) FROM messages m2 WHERE m2.conversation_id = c.id AND m2.user_id = c.user_id) AS message_count,
        COUNT(m.id) AS match_count,
        MAX(m.created_at) AS latest_match_at,
        (SELECT m3.content FROM messages m3
         WHERE m3.conversation_id = c.id AND m3.user_id = c.user_id
           AND LOWER(m3.content) LIKE LOWER(?) ESCAPE '\\'
         ORDER BY m3.created_at DESC LIMIT 1) AS sample_content
       FROM conversations c
       INNER JOIN messages m ON m.conversation_id = c.id AND m.user_id = c.user_id
       WHERE c.user_id = ? ${archivedSql} AND LOWER(m.content) LIKE LOWER(?) ESCAPE '\\'
       GROUP BY c.id
       ORDER BY latest_match_at DESC
       LIMIT ?`
    )
    .all(pattern, userId, pattern, limit) as Array<Record<string, unknown>>;

  const byId = new Map<string, ConversationSearchResult>();
  for (const row of titleMatches) {
    const conv = mapConversation(row);
    byId.set(conv.id, {
      conversation: conv,
      matchSource: 'title',
      snippet: '',
      matchCount: 1,
    });
  }
  for (const row of messageMatches) {
    const conv = mapConversation(row);
    const sample = String(row.sample_content ?? '');
    const count = Math.max(1, Number(row.match_count ?? 1));
    const existing = byId.get(conv.id);
    if (existing) {
      existing.matchSource = 'both';
      existing.snippet = buildSearchSnippet(sample, q);
      existing.matchCount = count;
    } else {
      byId.set(conv.id, {
        conversation: conv,
        matchSource: 'message',
        snippet: buildSearchSnippet(sample, q),
        matchCount: count,
      });
    }
  }

  return Array.from(byId.values())
    .sort((a, b) => {
      if (a.matchSource !== b.matchSource) {
        const rank = (s: ConversationSearchResult['matchSource']) =>
          s === 'both' ? 0 : s === 'title' ? 1 : 2;
        return rank(a.matchSource) - rank(b.matchSource);
      }
      return b.conversation.updatedAt - a.conversation.updatedAt;
    })
    .slice(0, limit);
}

// ---- Per-User Voice / STT / TTS Preferences ----
function normalizeVoiceEngineMode(v: unknown): SpeechEngineMode | 'default' {
  return v === 'web' || v === 'openai' ? v : 'default';
}

function normalizeVoicePreset(v: unknown): SpeechApiPreset {
  return v === 'openrouter' || v === 'custom' ? v : 'groqcloud';
}

export function getUserVoicePreferences(userId: string): UserVoicePreferences {
  const row = db
    .prepare('SELECT * FROM user_voice_prefs WHERE user_id = ?')
    .get(userId) as Record<string, unknown> | undefined;
  if (!row) {
    return {
      sttMode: 'default',
      sttPreset: 'groqcloud',
      sttBaseUrl: '',
      sttModel: '',
      sttHasApiKey: false,
      ttsMode: 'default',
      ttsPreset: 'groqcloud',
      ttsBaseUrl: '',
      ttsModel: '',
      ttsVoice: '',
      ttsHasApiKey: false,
      ttsAutoPlay: false,
      ttsRate: 1.0,
    };
  }
  const rate = Number(row.tts_rate);
  return {
    sttMode: normalizeVoiceEngineMode(row.stt_mode),
    sttPreset: normalizeVoicePreset(row.stt_preset),
    sttBaseUrl: String(row.stt_base_url ?? ''),
    sttModel: String(row.stt_model ?? ''),
    sttHasApiKey: Boolean(row.stt_api_key_enc),
    ttsMode: normalizeVoiceEngineMode(row.tts_mode),
    ttsPreset: normalizeVoicePreset(row.tts_preset),
    ttsBaseUrl: String(row.tts_base_url ?? ''),
    ttsModel: String(row.tts_model ?? ''),
    ttsVoice: String(row.tts_voice ?? ''),
    ttsHasApiKey: Boolean(row.tts_api_key_enc),
    ttsAutoPlay: Boolean(row.tts_auto_play),
    ttsRate: Number.isFinite(rate) ? Math.min(3, Math.max(0.5, rate)) : 1.0,
  };
}

export function getUserVoiceSecretsInternal(userId: string): {
  sttApiKey: string;
  ttsApiKey: string;
} {
  const row = db
    .prepare('SELECT stt_api_key_enc, tts_api_key_enc FROM user_voice_prefs WHERE user_id = ?')
    .get(userId) as Record<string, unknown> | undefined;
  return {
    sttApiKey: decryptSecret(row?.stt_api_key_enc ? String(row.stt_api_key_enc) : null) || '',
    ttsApiKey: decryptSecret(row?.tts_api_key_enc ? String(row.tts_api_key_enc) : null) || '',
  };
}

export function updateUserVoicePreferences(
  userId: string,
  patch: Partial<UserVoicePreferences> & {
    sttApiKey?: string | null;
    ttsApiKey?: string | null;
    clearSttApiKey?: boolean;
    clearTtsApiKey?: boolean;
  }
): UserVoicePreferences {
  const existing = getUserVoicePreferences(userId);
  const prevRow = db
    .prepare('SELECT stt_api_key_enc, tts_api_key_enc FROM user_voice_prefs WHERE user_id = ?')
    .get(userId) as Record<string, unknown> | undefined;

  let sttKeyEnc: string | null = prevRow?.stt_api_key_enc ? String(prevRow.stt_api_key_enc) : null;
  if (patch.clearSttApiKey) {
    sttKeyEnc = null;
  } else if (typeof patch.sttApiKey === 'string' && patch.sttApiKey.trim()) {
    sttKeyEnc = encryptSecret(patch.sttApiKey.trim());
  }

  let ttsKeyEnc: string | null = prevRow?.tts_api_key_enc ? String(prevRow.tts_api_key_enc) : null;
  if (patch.clearTtsApiKey) {
    ttsKeyEnc = null;
  } else if (typeof patch.ttsApiKey === 'string' && patch.ttsApiKey.trim()) {
    ttsKeyEnc = encryptSecret(patch.ttsApiKey.trim());
  }

  const nextRateRaw = patch.ttsRate ?? existing.ttsRate;
  const nextRate = Number.isFinite(Number(nextRateRaw))
    ? Math.round(Math.min(3, Math.max(0.5, Number(nextRateRaw))) * 10) / 10
    : 1.0;

  db.prepare(
    `INSERT INTO user_voice_prefs (
      user_id, stt_mode, stt_preset, stt_base_url, stt_model, stt_api_key_enc,
      tts_mode, tts_preset, tts_base_url, tts_model, tts_voice, tts_api_key_enc,
      tts_auto_play, tts_rate, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      stt_mode = excluded.stt_mode,
      stt_preset = excluded.stt_preset,
      stt_base_url = excluded.stt_base_url,
      stt_model = excluded.stt_model,
      stt_api_key_enc = excluded.stt_api_key_enc,
      tts_mode = excluded.tts_mode,
      tts_preset = excluded.tts_preset,
      tts_base_url = excluded.tts_base_url,
      tts_model = excluded.tts_model,
      tts_voice = excluded.tts_voice,
      tts_api_key_enc = excluded.tts_api_key_enc,
      tts_auto_play = excluded.tts_auto_play,
      tts_rate = excluded.tts_rate,
      updated_at = excluded.updated_at`
  ).run(
    userId,
    normalizeVoiceEngineMode(patch.sttMode ?? existing.sttMode),
    normalizeVoicePreset(patch.sttPreset ?? existing.sttPreset),
    String(patch.sttBaseUrl ?? existing.sttBaseUrl).trim(),
    String(patch.sttModel ?? existing.sttModel).trim(),
    sttKeyEnc,
    normalizeVoiceEngineMode(patch.ttsMode ?? existing.ttsMode),
    normalizeVoicePreset(patch.ttsPreset ?? existing.ttsPreset),
    String(patch.ttsBaseUrl ?? existing.ttsBaseUrl).trim(),
    String(patch.ttsModel ?? existing.ttsModel).trim(),
    String(patch.ttsVoice ?? existing.ttsVoice).trim(),
    ttsKeyEnc,
    (patch.ttsAutoPlay ?? existing.ttsAutoPlay) ? 1 : 0,
    nextRate,
    Date.now()
  );

  return getUserVoicePreferences(userId);
}
