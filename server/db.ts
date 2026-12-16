import { mkdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import type { ChatMessage, Conversation, HarnessConfig, PermissionPolicy } from '../shared/types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const oneUp = resolve(__dirname, '..');
const repoRoot = basename(oneUp) === 'dist' ? resolve(__dirname, '../..') : oneUp;
const PROJECT_ROOT = process.env.ENSEMBLE_PROJECT_ROOT || repoRoot;
const DATA_DIR = resolve(process.env.ENSEMBLE_DATA_DIR || resolve(PROJECT_ROOT, 'data'));
const DB_PATH = resolve(DATA_DIR, 'ensemble.db');
export const DEFAULT_SESSION_IMAGE = process.env.ENSEMBLE_SESSION_IMAGE || 'ensemble-acp-session:latest';

mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS harnesses (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    description TEXT NOT NULL,
    badge TEXT NOT NULL,
    accent_color TEXT NOT NULL,
    built_in INTEGER NOT NULL DEFAULT 0,
    command TEXT,
    args_json TEXT,
    env_json TEXT,
    default_cwd TEXT,
    install_hint TEXT,
    container_mode TEXT DEFAULT 'docker',
    container_image TEXT DEFAULT 'ensemble-acp-session:latest',
    container_memory TEXT DEFAULT '512m',
    container_cpus TEXT DEFAULT '1',
    base_url TEXT,
    api_key TEXT,
    models_json TEXT,
    default_model TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    harness_id TEXT NOT NULL,
    model_id TEXT,
    cwd TEXT NOT NULL,
    permission_policy TEXT NOT NULL DEFAULT 'ask',
    acp_session_id TEXT,
    system_prompt TEXT,
    pinned INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    thought TEXT,
    tool_calls_json TEXT,
    plan_json TEXT,
    permissions_json TEXT,
    trace_json TEXT,
    harness_id TEXT,
    model_id TEXT,
    stop_reason TEXT,
    error TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_conversations_updated ON conversations(updated_at DESC);
`);

// Safe additive schema migration for container columns
for (const colSql of [
  "ALTER TABLE harnesses ADD COLUMN container_mode TEXT DEFAULT 'docker'",
  "ALTER TABLE harnesses ADD COLUMN container_image TEXT DEFAULT 'ensemble-acp-session:latest'",
  "ALTER TABLE harnesses ADD COLUMN container_memory TEXT DEFAULT '512m'",
  "ALTER TABLE harnesses ADD COLUMN container_cpus TEXT DEFAULT '1'",
]) {
  try {
    db.exec(colSql);
  } catch {
    // column already exists
  }
}

function findBinary(bin: string): string | null {
  if (!bin) return null;
  if (bin.includes('/')) {
    return existsSync(bin) ? bin : null;
  }
  for (const extraDir of ['/root/.local/bin', '/root/.opencode/bin']) {
    const candidate = `${extraDir}/${bin}`;
    if (existsSync(candidate)) return candidate;
  }
  try {
    const result = execFileSync('which', [bin], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return result ? result.split('\n')[0] : null;
  } catch {
    return null;
  }
}

function getDemoAgentCommand(): { command: string; args: string[] } {
  const tsxBin = resolve(PROJECT_ROOT, 'node_modules/.bin/tsx');
  const demoTs = resolve(PROJECT_ROOT, 'server/demo-acp-agent.ts');
  const demoJs = resolve(PROJECT_ROOT, 'dist/server/demo-acp-agent.js');

  if (existsSync(demoJs) && process.env.NODE_ENV === 'production') {
    return { command: process.execPath, args: [demoJs] };
  }
  if (existsSync(tsxBin)) {
    return { command: tsxBin, args: [demoTs] };
  }
  return { command: 'npx', args: ['tsx', demoTs] };
}

function seedDefaults(): void {
  const now = Date.now();
  const demoCmd = getDemoAgentCommand();

  const defaults: Array<Omit<HarnessConfig, 'detected' | 'detectedPath'>> = [
    {
      id: 'ensemble-sandbox',
      name: 'Ensemble ACP Sandbox',
      kind: 'acp',
      description: 'Built-in spec-compliant ACP stdio agent running inside its own isolated lightweight Docker container.',
      badge: 'ACP Built-in',
      accentColor: '#ea580c',
      builtIn: true,
      command: demoCmd.command,
      args: demoCmd.args,
      defaultCwd: PROJECT_ROOT,
      installHint: 'Bundled locally & in ensemble-acp-session:latest',
      containerMode: 'docker',
      containerImage: DEFAULT_SESSION_IMAGE,
      containerMemory: '256m',
      containerCpus: '0.5',
      enabled: true,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'claude-code-acp',
      name: 'Claude Code (Official ACP)',
      kind: 'acp',
      description: 'Connects via official Claude Agent ACP adapter using your local Claude Code login — zero token scraping.',
      badge: 'Official ACP',
      accentColor: '#d97706',
      builtIn: true,
      command: 'npx',
      args: ['-y', '@agentclientprotocol/claude-agent-acp'],
      defaultCwd: PROJECT_ROOT,
      installHint: 'Requires `claude` logged in + npx @agentclientprotocol/claude-agent-acp',
      enabled: true,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'antigravity-acp',
      name: 'Antigravity (Official ACP)',
      kind: 'acp',
      description: 'Connects to Antigravity through its official ACP harness without exposing or proxying private credentials.',
      badge: 'Official ACP',
      accentColor: '#3b82f6',
      builtIn: true,
      command: 'antigravity-acp',
      args: [],
      defaultCwd: PROJECT_ROOT,
      installHint: 'Point command to your local Antigravity ACP binary if not in PATH',
      enabled: true,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'opencode-acp',
      name: 'OpenCode (Official ACP)',
      kind: 'acp',
      description: 'Native `opencode acp` subprocess supporting all configured OpenCode providers over ACP.',
      badge: 'Official ACP',
      accentColor: '#10b981',
      builtIn: true,
      command: 'opencode',
      args: ['acp'],
      defaultCwd: PROJECT_ROOT,
      installHint: 'Uses native `opencode acp` CLI',
      enabled: true,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'codex-acp',
      name: 'Codex CLI (Official ACP)',
      kind: 'acp',
      description: 'Connects to OpenAI Codex CLI via the official ACP adapter using your ChatGPT/Codex auth.',
      badge: 'Official ACP',
      accentColor: '#8b5cf6',
      builtIn: true,
      command: 'npx',
      args: ['-y', '@zed-industries/codex-acp'],
      defaultCwd: PROJECT_ROOT,
      installHint: 'Requires `codex` authenticated + npx @zed-industries/codex-acp',
      enabled: true,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'gemini-acp',
      name: 'Gemini CLI (Official ACP)',
      kind: 'acp',
      description: 'Connects to Google Gemini CLI native ACP mode (`gemini --acp`).',
      badge: 'Official ACP',
      accentColor: '#06b6d4',
      builtIn: true,
      command: 'gemini',
      args: ['--acp'],
      defaultCwd: PROJECT_ROOT,
      installHint: 'npm i -g @google/gemini-cli && gemini --acp',
      enabled: true,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'librechat-openai',
      name: 'LibreChat / OpenAI-Compatible',
      kind: 'openai-compatible',
      description: 'Bring your existing LibreChat API endpoints (OpenAI, OpenRouter, LiteLLM, Ollama, vLLM).',
      badge: 'Direct API',
      accentColor: '#64748b',
      builtIn: true,
      baseUrl: 'http://localhost:11434/v1',
      apiKey: '',
      models: ['llama3.2', 'qwen2.5-coder:14b', 'gpt-4o', 'deepseek-chat'],
      defaultModel: 'llama3.2',
      installHint: 'Configure Base URL, API key, and model IDs in Harnesses Studio',
      enabled: true,
      createdAt: now,
      updatedAt: now,
    },
  ];

  const insert = db.prepare(`
    INSERT OR IGNORE INTO harnesses (
      id, name, kind, description, badge, accent_color, built_in,
      command, args_json, env_json, default_cwd, install_hint,
      container_mode, container_image, container_memory, container_cpus,
      base_url, api_key, models_json, default_model, enabled, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const h of defaults) {
    insert.run(
      h.id,
      h.name,
      h.kind,
      h.description,
      h.badge,
      h.accentColor,
      h.builtIn ? 1 : 0,
      h.command ?? null,
      h.args ? JSON.stringify(h.args) : null,
      h.env ? JSON.stringify(h.env) : null,
      h.defaultCwd ?? null,
      h.installHint ?? null,
      h.containerMode ?? (h.kind === 'acp' ? 'docker' : 'local'),
      h.containerImage ?? (h.kind === 'acp' ? DEFAULT_SESSION_IMAGE : null),
      h.containerMemory ?? '512m',
      h.containerCpus ?? '1',
      h.baseUrl ?? null,
      h.apiKey ?? null,
      h.models ? JSON.stringify(h.models) : null,
      h.defaultModel ?? null,
      h.enabled ? 1 : 0,
      h.createdAt,
      h.updatedAt
    );
  }
}

seedDefaults();

function detectHarnessAvailability(row: Record<string, unknown>): { detected: boolean; detectedPath: string | null } {
  const kind = String(row.kind);
  const id = String(row.id);
  const command = row.command ? String(row.command) : '';

  if (kind !== 'acp') {
    const hasEndpoint = Boolean(row.base_url);
    return { detected: hasEndpoint, detectedPath: row.base_url ? String(row.base_url) : null };
  }

  if (id === 'ensemble-sandbox') {
    const path = findBinary(command);
    return { detected: Boolean(path), detectedPath: path };
  }

  if (id === 'claude-code-acp') {
    const claudePath = findBinary('claude');
    const npxPath = findBinary(command);
    return {
      detected: Boolean(claudePath && npxPath),
      detectedPath: claudePath ?? npxPath,
    };
  }

  if (id === 'codex-acp') {
    const codexPath = findBinary('codex');
    const npxPath = findBinary(command);
    return {
      detected: Boolean(codexPath && npxPath),
      detectedPath: codexPath ?? npxPath,
    };
  }

  const binPath = findBinary(command);
  return { detected: Boolean(binPath), detectedPath: binPath };
}

function mapHarnessRow(row: Record<string, unknown>): HarnessConfig {
  const availability = detectHarnessAvailability(row);
  return {
    id: String(row.id),
    name: String(row.name),
    kind: row.kind as HarnessConfig['kind'],
    description: String(row.description),
    badge: String(row.badge),
    accentColor: String(row.accent_color),
    builtIn: Boolean(row.built_in),
    command: row.command ? String(row.command) : undefined,
    args: row.args_json ? (JSON.parse(String(row.args_json)) as string[]) : undefined,
    env: row.env_json ? (JSON.parse(String(row.env_json)) as Record<string, string>) : undefined,
    defaultCwd: row.default_cwd ? String(row.default_cwd) : undefined,
    installHint: row.install_hint ? String(row.install_hint) : undefined,
    containerMode: (row.container_mode as HarnessConfig['containerMode']) || (row.kind === 'acp' ? 'docker' : 'local'),
    containerImage: row.container_image ? String(row.container_image) : DEFAULT_SESSION_IMAGE,
    containerMemory: row.container_memory ? String(row.container_memory) : '512m',
    containerCpus: row.container_cpus ? String(row.container_cpus) : '1',
    baseUrl: row.base_url ? String(row.base_url) : undefined,
    apiKey: row.api_key ? String(row.api_key) : undefined,
    models: row.models_json ? (JSON.parse(String(row.models_json)) as string[]) : undefined,
    defaultModel: row.default_model ? String(row.default_model) : undefined,
    detected: availability.detected,
    detectedPath: availability.detectedPath,
    enabled: Boolean(row.enabled),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function listHarnesses(): HarnessConfig[] {
  const rows = db.prepare('SELECT * FROM harnesses ORDER BY built_in DESC, created_at ASC').all() as Array<
    Record<string, unknown>
  >;
  return rows.map(mapHarnessRow);
}

export function getHarness(id: string): HarnessConfig | null {
  const row = db.prepare('SELECT * FROM harnesses WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? mapHarnessRow(row) : null;
}

export function upsertHarness(input: Partial<HarnessConfig> & { id: string; name: string; kind: HarnessConfig['kind'] }): HarnessConfig {
  const existing = getHarness(input.id);
  const now = Date.now();
  const merged: HarnessConfig = {
    id: input.id,
    name: input.name,
    kind: input.kind,
    description: input.description ?? existing?.description ?? '',
    badge: input.badge ?? existing?.badge ?? (input.kind === 'acp' ? 'Custom ACP' : 'Direct API'),
    accentColor: input.accentColor ?? existing?.accentColor ?? '#ea580c',
    builtIn: existing?.builtIn ?? false,
    command: input.command !== undefined ? input.command : existing?.command,
    args: input.args !== undefined ? input.args : existing?.args,
    env: input.env !== undefined ? input.env : existing?.env,
    defaultCwd: input.defaultCwd !== undefined ? input.defaultCwd : existing?.defaultCwd,
    installHint: input.installHint !== undefined ? input.installHint : existing?.installHint,
    containerMode: input.containerMode ?? existing?.containerMode ?? (input.kind === 'acp' ? 'docker' : 'local'),
    containerImage: input.containerImage !== undefined ? input.containerImage : existing?.containerImage ?? DEFAULT_SESSION_IMAGE,
    containerMemory: input.containerMemory !== undefined ? input.containerMemory : existing?.containerMemory ?? '512m',
    containerCpus: input.containerCpus !== undefined ? input.containerCpus : existing?.containerCpus ?? '1',
    baseUrl: input.baseUrl !== undefined ? input.baseUrl : existing?.baseUrl,
    apiKey: input.apiKey !== undefined ? input.apiKey : existing?.apiKey,
    models: input.models !== undefined ? input.models : existing?.models,
    defaultModel: input.defaultModel !== undefined ? input.defaultModel : existing?.defaultModel,
    enabled: input.enabled ?? existing?.enabled ?? true,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  db.prepare(`
    INSERT INTO harnesses (
      id, name, kind, description, badge, accent_color, built_in,
      command, args_json, env_json, default_cwd, install_hint,
      container_mode, container_image, container_memory, container_cpus,
      base_url, api_key, models_json, default_model, enabled, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      kind = excluded.kind,
      description = excluded.description,
      badge = excluded.badge,
      accent_color = excluded.accent_color,
      command = excluded.command,
      args_json = excluded.args_json,
      env_json = excluded.env_json,
      default_cwd = excluded.default_cwd,
      install_hint = excluded.install_hint,
      container_mode = excluded.container_mode,
      container_image = excluded.container_image,
      container_memory = excluded.container_memory,
      container_cpus = excluded.container_cpus,
      base_url = excluded.base_url,
      api_key = excluded.api_key,
      models_json = excluded.models_json,
      default_model = excluded.default_model,
      enabled = excluded.enabled,
      updated_at = excluded.updated_at
  `).run(
    merged.id,
    merged.name,
    merged.kind,
    merged.description,
    merged.badge,
    merged.accentColor,
    merged.builtIn ? 1 : 0,
    merged.command ?? null,
    merged.args ? JSON.stringify(merged.args) : null,
    merged.env ? JSON.stringify(merged.env) : null,
    merged.defaultCwd ?? null,
    merged.installHint ?? null,
    merged.containerMode ?? 'docker',
    merged.containerImage ?? DEFAULT_SESSION_IMAGE,
    merged.containerMemory ?? '512m',
    merged.containerCpus ?? '1',
    merged.baseUrl ?? null,
    merged.apiKey ?? null,
    merged.models ? JSON.stringify(merged.models) : null,
    merged.defaultModel ?? null,
    merged.enabled ? 1 : 0,
    merged.createdAt,
    merged.updatedAt
  );

  return getHarness(merged.id)!;
}

export function deleteHarness(id: string): boolean {
  const res = db.prepare('DELETE FROM harnesses WHERE id = ? AND built_in = 0').run(id);
  return res.changes > 0;
}

function mapConversationRow(row: Record<string, unknown>): Conversation {
  return {
    id: String(row.id),
    title: String(row.title),
    harnessId: String(row.harness_id),
    modelId: row.model_id ? String(row.model_id) : null,
    cwd: String(row.cwd),
    permissionPolicy: (row.permission_policy as PermissionPolicy) || 'ask',
    acpSessionId: row.acp_session_id ? String(row.acp_session_id) : null,
    systemPrompt: row.system_prompt ? String(row.system_prompt) : null,
    pinned: Boolean(row.pinned),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function listConversations(): Conversation[] {
  const rows = db.prepare('SELECT * FROM conversations ORDER BY pinned DESC, updated_at DESC').all() as Array<
    Record<string, unknown>
  >;
  return rows.map(mapConversationRow);
}

export function getConversation(id: string): Conversation | null {
  const row = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? mapConversationRow(row) : null;
}

export function createConversation(input: {
  id: string;
  title?: string;
  harnessId?: string;
  modelId?: string | null;
  cwd?: string;
  permissionPolicy?: PermissionPolicy;
  systemPrompt?: string | null;
}): Conversation {
  const now = Date.now();
  const harnessId = input.harnessId ?? 'ensemble-sandbox';
  const cwd = input.cwd ?? PROJECT_ROOT;
  db.prepare(`
    INSERT INTO conversations (id, title, harness_id, model_id, cwd, permission_policy, system_prompt, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    input.id,
    input.title ?? 'New conversation',
    harnessId,
    input.modelId ?? null,
    cwd,
    input.permissionPolicy ?? 'ask',
    input.systemPrompt ?? null,
    now,
    now
  );
  return getConversation(input.id)!;
}

export function updateConversation(
  id: string,
  patch: Partial<Pick<Conversation, 'title' | 'harnessId' | 'modelId' | 'cwd' | 'permissionPolicy' | 'acpSessionId' | 'systemPrompt' | 'pinned'>>
): Conversation | null {
  const existing = getConversation(id);
  if (!existing) return null;
  const now = Date.now();
  db.prepare(`
    UPDATE conversations SET
      title = ?,
      harness_id = ?,
      model_id = ?,
      cwd = ?,
      permission_policy = ?,
      acp_session_id = ?,
      system_prompt = ?,
      pinned = ?,
      updated_at = ?
    WHERE id = ?
  `).run(
    patch.title ?? existing.title,
    patch.harnessId ?? existing.harnessId,
    patch.modelId !== undefined ? patch.modelId : existing.modelId ?? null,
    patch.cwd ?? existing.cwd,
    patch.permissionPolicy ?? existing.permissionPolicy,
    patch.acpSessionId !== undefined ? patch.acpSessionId : existing.acpSessionId ?? null,
    patch.systemPrompt !== undefined ? patch.systemPrompt : existing.systemPrompt ?? null,
    (patch.pinned ?? existing.pinned) ? 1 : 0,
    now,
    id
  );
  return getConversation(id);
}

export function deleteConversation(id: string): boolean {
  const res = db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
  return res.changes > 0;
}

function mapMessageRow(row: Record<string, unknown>): ChatMessage {
  return {
    id: String(row.id),
    conversationId: String(row.conversation_id),
    role: row.role as ChatMessage['role'],
    content: String(row.content),
    thought: row.thought ? String(row.thought) : undefined,
    toolCalls: row.tool_calls_json ? JSON.parse(String(row.tool_calls_json)) : undefined,
    plan: row.plan_json ? JSON.parse(String(row.plan_json)) : undefined,
    permissions: row.permissions_json ? JSON.parse(String(row.permissions_json)) : undefined,
    trace: row.trace_json ? JSON.parse(String(row.trace_json)) : undefined,
    harnessId: row.harness_id ? String(row.harness_id) : undefined,
    modelId: row.model_id ? String(row.model_id) : undefined,
    stopReason: row.stop_reason ? String(row.stop_reason) : undefined,
    error: row.error ? String(row.error) : undefined,
    createdAt: Number(row.created_at),
  };
}

export function listMessages(conversationId: string): ChatMessage[] {
  const rows = db
    .prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC')
    .all(conversationId) as Array<Record<string, unknown>>;
  return rows.map(mapMessageRow);
}

export function saveMessage(msg: ChatMessage): ChatMessage {
  db.prepare(`
    INSERT INTO messages (
      id, conversation_id, role, content, thought, tool_calls_json, plan_json,
      permissions_json, trace_json, harness_id, model_id, stop_reason, error, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      content = excluded.content,
      thought = excluded.thought,
      tool_calls_json = excluded.tool_calls_json,
      plan_json = excluded.plan_json,
      permissions_json = excluded.permissions_json,
      trace_json = excluded.trace_json,
      harness_id = excluded.harness_id,
      model_id = excluded.model_id,
      stop_reason = excluded.stop_reason,
      error = excluded.error
  `).run(
    msg.id,
    msg.conversationId,
    msg.role,
    msg.content,
    msg.thought ?? null,
    msg.toolCalls ? JSON.stringify(msg.toolCalls) : null,
    msg.plan ? JSON.stringify(msg.plan) : null,
    msg.permissions ? JSON.stringify(msg.permissions) : null,
    msg.trace ? JSON.stringify(msg.trace) : null,
    msg.harnessId ?? null,
    msg.modelId ?? null,
    msg.stopReason ?? null,
    msg.error ?? null,
    msg.createdAt
  );
  return msg;
}

export function deleteMessagesFrom(conversationId: string, createdAtInclusive: number): void {
  db.prepare('DELETE FROM messages WHERE conversation_id = ? AND created_at >= ?').run(
    conversationId,
    createdAtInclusive
  );
}

export const defaultProjectRoot = PROJECT_ROOT;
