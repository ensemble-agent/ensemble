import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { chmodSync, chownSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import {
  AGENT_METHODS,
  CLIENT_METHODS,
  PROTOCOL_VERSION,
  client,
  ndJsonStream,
} from '@agentclientprotocol/sdk';
import type {
  AcpAuthAccountInfo,
  AcpAuthFlowState,
  AcpAuthMethodInfo,
  AcpAuthState,
  ProviderAccount,
  ProviderConfig,
} from '../shared/types.js';
import { installRegistryAgent, mapProviderToRegistryAgentId } from './acp-registry.js';
import { nodeReadableToWeb, nodeWritableToWeb } from './stream-utils.js';
import {
  ACCOUNTS_DIR,
  DATA_DIR,
  defaultProjectRoot,
  getProvider,
  getProviderAccount,
  upsertProviderAccount,
} from './db.js';

const AUTH_FLOW_TTL_MS = 5 * 60_000;
const AUTH_URL_MARKER = '__ENSEMBLE_AUTH_URL__';
const URL_REGEX = /https:\/\/[^\s"'<>]+/g;

interface InternalFlow {
  state: AcpAuthFlowState;
  respond?: (payload: {
    action: 'accept' | 'decline';
    values?: Record<string, unknown>;
    input?: string;
    callbackUrl?: string;
  }) => void | Promise<void>;
  cleanup?: () => void;
}

const activeFlows = new Map<string, InternalFlow>();

const BROWSER_SHIM_NAMES = [
  'xdg-open',
  'x-www-browser',
  'sensible-browser',
  'gnome-open',
  'kde-open',
  'gio',
  'google-chrome',
  'chromium',
  'chromium-browser',
  'firefox',
  'open',
];

function ensureAuthBrowserShims(): { binDir: string; helperPath: string } {
  const binDir = resolve(DATA_DIR, 'auth-bin');
  mkdirSync(binDir, { recursive: true });
  const script = `#!/bin/sh
url=""
for arg in "$@"; do
  case "$arg" in
    http://*|https://*)
      url="$arg"
      break
      ;;
  esac
done
if [ -n "$url" ]; then
  if [ -n "$ENSEMBLE_AUTH_URL_FILE" ]; then
    printf '%s\\n' "$url" >> "$ENSEMBLE_AUTH_URL_FILE"
  fi
  printf '%s%s\\n' "${AUTH_URL_MARKER}" "$url" >&2
fi
exit 0
`;
  for (const name of BROWSER_SHIM_NAMES) {
    const p = resolve(binDir, name);
    writeFileSync(p, script, { mode: 0o755 });
    try {
      chmodSync(p, 0o755);
    } catch {
      // ignore
    }
  }
  return { binDir, helperPath: resolve(binDir, 'xdg-open') };
}

export const ACP_CONTAINER_UID = 10001;

function chownRecursiveBestEffort(targetDir: string, uid: number, gid: number, dirMode?: number): void {
  try {
    chownSync(targetDir, uid, gid);
    if (dirMode !== undefined) chmodSync(targetDir, dirMode);
    for (const entry of readdirSync(targetDir, { withFileTypes: true })) {
      const full = resolve(targetDir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        chownRecursiveBestEffort(full, uid, gid, dirMode);
      } else {
        try {
          chownSync(full, uid, gid);
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore in non-root dev environments
  }
}

export function resolveAccountHomeDir(account: ProviderAccount): string {
  const subdir = account.authSubdir || account.id;
  const dir = resolve(ACCOUNTS_DIR, subdir);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function syncAccountHomePermissions(account: ProviderAccount): string {
  const dir = resolveAccountHomeDir(account);
  chownRecursiveBestEffort(dir, ACP_CONTAINER_UID, ACP_CONTAINER_UID, 0o700);
  return dir;
}

export function isOpenCodeProvider(provider: ProviderConfig): boolean {
  const regId = (provider.registryAgentId || mapProviderToRegistryAgentId(provider) || provider.id || '').toLowerCase();
  const cmd = (provider.command || '').trim().toLowerCase();
  return regId.includes('opencode') || cmd === 'opencode' || cmd.endsWith('/opencode');
}

export function isCopilotProvider(provider: ProviderConfig): boolean {
  const regId = (provider.registryAgentId || mapProviderToRegistryAgentId(provider) || provider.id || '').toLowerCase();
  const cmd = (provider.command || '').trim().toLowerCase();
  const argsStr = (provider.args ?? []).join(' ').toLowerCase();
  return `${regId} ${cmd} ${argsStr}`.includes('copilot');
}

function stripJsonComments(raw: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === '/' && raw[i + 1] === '/') {
      while (i < raw.length && raw[i] !== '\n') i++;
      if (i < raw.length) out += '\n';
      continue;
    }
    if (ch === '/' && raw[i + 1] === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i++;
      i += 1;
      continue;
    }
    out += ch;
  }
  return out;
}

export function ensureCopilotPlaintextConfig(accountHome: string): void {
  const copilotDir = resolve(accountHome, '.copilot');
  // Copilot CLI reads user settings (including storeTokenPlaintext) from settings.json,
  // while config.json is CLI-managed state (including tokens and // comment headers) that must not be overwritten.
  const settingsPath = resolve(copilotDir, 'settings.json');
  mkdirSync(copilotDir, { recursive: true });
  let existing: Record<string, unknown> = {};
  let canWrite = true;
  if (existsSync(settingsPath)) {
    const raw = readFileSync(settingsPath, 'utf8');
    if (raw.trim().length > 0) {
      try {
        const parsed = JSON.parse(stripJsonComments(raw));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          existing = parsed as Record<string, unknown>;
        } else {
          canWrite = false;
        }
      } catch {
        // Never overwrite an unparseable non-empty settings file
        canWrite = false;
      }
    }
  }
  if (canWrite && existing.storeTokenPlaintext !== true) {
    existing.storeTokenPlaintext = true;
    writeFileSync(settingsPath, `${JSON.stringify(existing, null, 2)}\n`, { mode: 0o600 });
  }
  chownRecursiveBestEffort(copilotDir, ACP_CONTAINER_UID, ACP_CONTAINER_UID, 0o700);
}

export function resolveProviderCommandForHost(provider: ProviderConfig): {
  command: string;
  args: string[];
} {
  if (provider.id === 'ensemble-sandbox') {
    return {
      command: process.execPath,
      args: [resolve(defaultProjectRoot, 'dist/server/demo-acp-agent.js')],
    };
  }
  let command = provider.command || '';
  if (provider.installedToolDir && command.startsWith('/opt/acp-tools/')) {
    const parts = command.split('/').slice(4); // strip '', 'opt', 'acp-tools', '<agentId>'
    command = resolve(provider.installedToolDir, parts.join('/'));
  }
  if (!command) {
    throw new Error(`Provider "${provider.name}" has no command configured.`);
  }
  return { command, args: provider.args ?? [] };
}

function collectAccountBinPaths(provider: ProviderConfig | undefined, accountHome: string): string[] {
  const extra: string[] = [];
  if (provider) {
    try {
      const resolvedDir = dirname(resolveProviderCommandForHost(provider).command);
      if (resolvedDir && resolvedDir !== '.' && existsSync(resolvedDir)) {
        extra.push(resolvedDir);
      }
    } catch {
      // ignore if provider has no command
    }
  }
  if (provider?.installedToolDir && existsSync(provider.installedToolDir)) {
    extra.push(provider.installedToolDir);
    const binSub = resolve(provider.installedToolDir, 'bin');
    if (existsSync(binSub)) extra.push(binSub);
  }
  const localBin = resolve(accountHome, '.local/bin');
  if (existsSync(localBin)) extra.push(localBin);
  const npxCache = resolve(accountHome, '.npm/_npx');
  if (existsSync(npxCache)) {
    try {
      for (const entry of readdirSync(npxCache, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const binDir = resolve(npxCache, entry.name, 'node_modules/.bin');
        if (existsSync(binDir)) extra.push(binDir);
      }
    } catch {
      // ignore
    }
  }
  return extra;
}

export function resolveAuthShellEnv(
  provider: ProviderConfig,
  account: ProviderAccount,
  extraEnv?: Record<string, string>
): NodeJS.ProcessEnv {
  const accountHome = resolveAccountHomeDir(account);
  if (isCopilotProvider(provider)) {
    ensureCopilotPlaintextConfig(accountHome);
  }
  const baseEnv = buildIsolatedAccountEnv(account, extraEnv);
  const extraBins = collectAccountBinPaths(provider, accountHome);
  if (extraBins.length > 0) {
    const existing = baseEnv.PATH ? baseEnv.PATH.split(':') : [];
    baseEnv.PATH = [...extraBins.filter((p) => !existing.includes(p)), ...existing].join(':');
  }
  return baseEnv;
}

function formatSpawnError(err: unknown, command: string): Error {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'ENOENT') {
    return new Error(
      `ACP binary "${command}" is not installed. Install it from the ACP Registry tab or configure the command path.`
    );
  }
  return err instanceof Error ? err : new Error(String(err));
}

async function ensureProviderInstalledForAuth(provider: ProviderConfig): Promise<ProviderConfig> {
  if (
    provider.id === 'ensemble-sandbox' ||
    provider.installedToolDir ||
    process.env.ENSEMBLE_DISABLE_DOCKER === '1'
  ) {
    return provider;
  }
  const cmd = provider.command || '';
  const looksUninstalledBuiltin =
    (cmd === 'agy' || cmd === 'gemini' || cmd === 'opencode' || cmd === 'npx') &&
    mapProviderToRegistryAgentId(provider) !== null;
  if (looksUninstalledBuiltin) {
    const regId = mapProviderToRegistryAgentId(provider);
    if (regId && regId !== 'npx' && (cmd === 'agy' || cmd === 'opencode')) {
      try {
        return await installRegistryAgent(regId);
      } catch {
        // Fall through to spawn attempt with clean error handling
      }
    }
  }
  return provider;
}

const SAFE_HOST_ENV_KEYS = [
  'PATH',
  'LANG',
  'LC_ALL',
  'TERM',
  'TZ',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'NODE_EXTRA_CA_CERTS',
  'DISPLAY',
  'WAYLAND_DISPLAY',
  'DBUS_SESSION_BUS_ADDRESS',
  'XDG_RUNTIME_DIR',
  'TMPDIR',
  'TMP',
  'TEMP',
  'NODE_ENV',
];

export function buildSafeBaseProcessEnv(): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const key of SAFE_HOST_ENV_KEYS) {
    if (process.env[key] !== undefined) {
      out[key] = process.env[key];
    }
  }
  return out;
}

export function buildIsolatedAccountEnv(
  account: ProviderAccount,
  extraEnv?: Record<string, string>
): NodeJS.ProcessEnv {
  const accountHome = resolveAccountHomeDir(account);
  const configHome = resolve(accountHome, '.config');
  const dataHome = resolve(accountHome, '.local/share');
  const stateHome = resolve(accountHome, '.local/state');
  const cacheHome = resolve(accountHome, '.cache');
  const claudeDir = resolve(accountHome, '.claude');
  const codexDir = resolve(accountHome, '.codex');
  const geminiDir = resolve(accountHome, '.gemini');
  mkdirSync(configHome, { recursive: true });
  mkdirSync(dataHome, { recursive: true });
  mkdirSync(stateHome, { recursive: true });
  mkdirSync(cacheHome, { recursive: true });
  mkdirSync(claudeDir, { recursive: true });
  mkdirSync(codexDir, { recursive: true });
  mkdirSync(geminiDir, { recursive: true });

  const { binDir, helperPath } = ensureAuthBrowserShims();
  const basePath = extraEnv?.PATH ?? account.env?.PATH ?? process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin';
  const mergedPath = basePath.split(':').includes(binDir) ? basePath : `${binDir}:${basePath}`;

  const env: NodeJS.ProcessEnv = {
    ...buildSafeBaseProcessEnv(),
    HOME: accountHome,
    XDG_CONFIG_HOME: configHome,
    XDG_DATA_HOME: dataHome,
    XDG_STATE_HOME: stateHome,
    XDG_CACHE_HOME: cacheHome,
    CLAUDE_CONFIG_DIR: claudeDir,
    CODEX_HOME: codexDir,
    GEMINI_HOME: geminiDir,
    BROWSER: helperPath,
    ...(account.env ?? {}),
    ...(extraEnv ?? {}),
    PATH: mergedPath,
  };

  if (account.apiKey) {
    env.ANTHROPIC_API_KEY = env.ANTHROPIC_API_KEY || account.apiKey;
    env.OPENAI_API_KEY = env.OPENAI_API_KEY || account.apiKey;
    env.GEMINI_API_KEY = env.GEMINI_API_KEY || account.apiKey;
  }

  return env;
}

function inferEnvVarNamesFromAuthMethod(
  id: string,
  name: string,
  meta: Record<string, unknown> | undefined
): string[] {
  const apiKeyMeta =
    meta && meta['api-key'] && typeof meta['api-key'] === 'object'
      ? (meta['api-key'] as Record<string, unknown>)
      : undefined;
  const providerHint = String(apiKeyMeta?.provider || `${id} ${name}`).toLowerCase();
  if (providerHint.includes('opencode')) return ['OPENCODE_API_KEY'];
  if (providerHint.includes('openai') || providerHint.includes('codex')) return ['OPENAI_API_KEY'];
  if (providerHint.includes('anthropic') || providerHint.includes('claude')) return ['ANTHROPIC_API_KEY'];
  if (providerHint.includes('gemini') || providerHint.includes('google')) return ['GEMINI_API_KEY'];
  if (providerHint.includes('mistral')) return ['MISTRAL_API_KEY'];
  if (providerHint.includes('openrouter')) return ['OPENROUTER_API_KEY'];
  if (providerHint.includes('dashscope') || providerHint.includes('qwen')) return ['DASHSCOPE_API_KEY'];
  if (providerHint.includes('kiro')) return ['KIRO_API_KEY'];
  if (providerHint.includes('github') || providerHint.includes('copilot')) return ['GH_TOKEN'];
  return ['API_KEY'];
}

export function normalizeAuthMethods(raw: unknown): AcpAuthMethodInfo[] {
  if (!Array.isArray(raw)) return [];
  const out: AcpAuthMethodInfo[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.id !== 'string' || typeof obj.name !== 'string') continue;
    const meta = obj._meta && typeof obj._meta === 'object' ? (obj._meta as Record<string, unknown>) : undefined;
    const terminalMeta =
      meta && meta['terminal-auth'] && typeof meta['terminal-auth'] === 'object'
        ? (meta['terminal-auth'] as Record<string, unknown>)
        : undefined;
    const apiKeyMeta =
      meta && meta['api-key'] && typeof meta['api-key'] === 'object'
        ? (meta['api-key'] as Record<string, unknown>)
        : undefined;
    const isApiKeyMethod = Boolean(apiKeyMeta) || /(^|[-_])api[-_]?key$/i.test(obj.id);
    const descText = typeof obj.description === 'string' ? obj.description : '';
    const isTerminalHint =
      obj.id === 'opencode-login' ||
      /run\s+`?opencode auth login`?/i.test(descText);

    const type: AcpAuthMethodInfo['type'] =
      obj.type === 'terminal' || (!obj.type && (terminalMeta || isTerminalHint))
        ? 'terminal'
        : obj.type === 'env_var' || isApiKeyMethod
          ? 'env_var'
          : 'agent';

    const rawVars = Array.isArray(obj.vars) ? obj.vars : [];
    let envVarNames =
      type === 'env_var'
        ? rawVars
            .map((v) =>
              typeof v === 'string'
                ? v
                : v && typeof v === 'object'
                  ? (v as { name?: unknown }).name
                  : undefined
            )
            .filter((x): x is string => typeof x === 'string' && x.length > 0)
        : undefined;
    if (type === 'env_var' && (!envVarNames || envVarNames.length === 0)) {
      envVarNames = inferEnvVarNamesFromAuthMethod(obj.id, obj.name, meta);
    }

    const rawArgs = Array.isArray(obj.args)
      ? obj.args
      : Array.isArray(terminalMeta?.args)
        ? terminalMeta.args
        : [];
    const rawEnv =
      obj.env && typeof obj.env === 'object'
        ? (obj.env as Record<string, string>)
        : terminalMeta?.env && typeof terminalMeta.env === 'object'
          ? (terminalMeta.env as Record<string, string>)
          : undefined;

    const termCmd = typeof terminalMeta?.command === 'string' ? terminalMeta.command : null;
    const termArgs = rawArgs.filter((x): x is string => typeof x === 'string');
    const shellCommand = termCmd
      ? [termCmd, ...termArgs].join(' ').trim()
      : isTerminalHint
        ? 'opencode auth login'
        : null;

    out.push({
      id: obj.id,
      name: obj.name,
      description: typeof obj.description === 'string' ? obj.description : null,
      type,
      command: termCmd,
      args: termArgs,
      env: rawEnv,
      envVarNames: envVarNames && envVarNames.length > 0 ? envVarNames : undefined,
      link: typeof obj.link === 'string' ? obj.link : null,
      shellCommand,
      isShellFallback: isTerminalHint ? true : undefined,
    });
  }
  return out;
}

export function deriveDefaultShellCommand(provider: ProviderConfig): string {
  const regId = (provider.registryAgentId || mapProviderToRegistryAgentId(provider) || provider.id || '').toLowerCase();
  let cmd = (provider.command || '').trim();
  try {
    cmd = resolveProviderCommandForHost(provider).command.trim();
  } catch {
    // keep raw command if provider has none
  }
  const args = provider.args ?? [];

  if (regId.includes('antigravity') || cmd === 'agy' || cmd.endsWith('/antigravity')) {
    return `${cmd || 'agy'} login`;
  }
  if (regId.includes('codex') || args.some((a) => a.includes('codex'))) {
    return 'npx -y @openai/codex login --device-auth';
  }
  if (regId.includes('claude') || args.some((a) => a.includes('claude'))) {
    return 'npx -y @anthropic-ai/claude-code auth login';
  }
  if (regId.includes('opencode') || cmd === 'opencode' || cmd.endsWith('/opencode')) {
    return `${cmd || 'opencode'} auth login`;
  }
  if (regId.includes('gemini') || cmd === 'gemini' || cmd.endsWith('/gemini')) {
    return `${cmd || 'gemini'}`;
  }
  if (regId.includes('qwen') || args.some((a) => a.includes('qwen'))) {
    return 'npx -y @qwen-code/qwen-code';
  }
  if (regId.includes('copilot') || cmd.includes('copilot') || args.some((a) => a.includes('copilot'))) {
    return 'npx -y @github/copilot login --device-code';
  }
  if (regId.includes('goose') || cmd.includes('goose')) {
    return `${cmd || 'goose'} configure`;
  }
  if (regId.includes('vibe') || regId.includes('mistral')) {
    return 'vibe --setup || vibe';
  }
  if (regId.includes('cline')) {
    return 'npx -y cline auth';
  }
  if (regId.includes('auggie')) {
    return 'npx -y @augmentcode/auggie login';
  }
  if (regId.includes('kiro')) {
    return 'kiro-cli login --use-device-flow || kiro login --use-device-flow';
  }
  if (regId.includes('cursor')) {
    return 'cursor-agent login || agent login';
  }
  if (cmd && cmd !== 'npx' && cmd !== 'uvx') {
    return `${cmd} login`;
  }
  return cmd ? [cmd, ...args].join(' ').trim() : 'bash';
}

export function getServerAuthPresetMethods(provider: ProviderConfig): AcpAuthMethodInfo[] {
  const regId = (provider.registryAgentId || mapProviderToRegistryAgentId(provider) || provider.id || '').toLowerCase();
  const cmd = (provider.command || '').toLowerCase();
  const argsStr = (provider.args ?? []).join(' ').toLowerCase();
  const key = `${regId} ${cmd} ${argsStr}`;
  const presets: AcpAuthMethodInfo[] = [];

  if (key.includes('antigravity') || cmd === 'agy') {
    presets.push(
      {
        id: 'oauth-personal',
        name: 'Continue with Google (OAuth)',
        description: 'Sign in using your Google account via Antigravity ACP.',
        type: 'agent',
      },
      {
        id: 'terminal-login',
        name: 'Google OAuth (Headless CLI)',
        description: 'Interactive terminal sign-in flow with copyable Google OAuth URL.',
        type: 'terminal',
        shellCommand: deriveDefaultShellCommand(provider),
      },
      {
        id: 'gemini-api-key',
        name: 'Gemini API Key',
        description: 'Authenticate using a Gemini Developer API key.',
        type: 'env_var',
        envVarNames: ['GEMINI_API_KEY'],
      }
    );
  } else if (key.includes('codex')) {
    presets.push(
      {
        id: 'chat-gpt',
        name: 'ChatGPT OAuth',
        description: 'Use your ChatGPT Plus/Pro/Team subscription via ACP.',
        type: 'agent',
      },
      {
        id: 'codex-device-auth',
        name: 'ChatGPT Device Code (CLI)',
        description: 'Headless-friendly device-code login (`codex login --device-auth`) inside an isolated terminal.',
        type: 'terminal',
        isShellFallback: true,
        shellCommand: 'npx -y @openai/codex login --device-auth',
      },
      {
        id: 'api-key',
        name: 'OpenAI API Key',
        description: 'Authenticate using an OpenAI API key.',
        type: 'env_var',
        envVarNames: ['OPENAI_API_KEY'],
      }
    );
  } else if (key.includes('claude')) {
    presets.push(
      {
        id: 'claude-cli-login',
        name: 'Claude Account (CLI Login)',
        description: 'Sign in to your Claude Pro/Max/Console account via the interactive Claude CLI.',
        type: 'terminal',
        isShellFallback: true,
        shellCommand: 'npx -y @anthropic-ai/claude-code auth login',
      },
      {
        id: 'anthropic-api-key',
        name: 'Anthropic API Key',
        description: 'Authenticate using an Anthropic API key.',
        type: 'env_var',
        envVarNames: ['ANTHROPIC_API_KEY'],
      }
    );
  } else if (key.includes('opencode')) {
    presets.push(
      {
        id: 'opencode-api-key',
        name: 'OpenCode Go / Zen API Key',
        description:
          'Connect OpenCode Go ($10/mo subscription) or OpenCode Zen using your OPENCODE_API_KEY.',
        type: 'env_var',
        envVarNames: ['OPENCODE_API_KEY'],
        link: 'https://opencode.ai/auth',
      },
      {
        id: 'opencode-cli-login',
        name: 'OpenCode Auth Login (CLI)',
        description:
          'Run `opencode auth login` interactively to connect OpenCode Go, OpenCode Zen, or other providers.',
        type: 'terminal',
        isShellFallback: true,
        shellCommand: deriveDefaultShellCommand(provider),
      },
      {
        id: 'opencode-api-keys',
        name: 'External Provider API Keys',
        description: 'Set OpenAI, Anthropic, OpenRouter, or Gemini API keys for OpenCode.',
        type: 'env_var',
        envVarNames: ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'GEMINI_API_KEY'],
      }
    );
  } else if (key.includes('gemini')) {
    presets.push(
      {
        id: 'oauth-personal',
        name: 'Google Account OAuth',
        description: 'Sign in with your Google account via Gemini CLI ACP.',
        type: 'agent',
      },
      {
        id: 'gemini-api-key',
        name: 'Gemini API Key',
        description: 'Authenticate using GEMINI_API_KEY.',
        type: 'env_var',
        envVarNames: ['GEMINI_API_KEY'],
      }
    );
  } else if (key.includes('qwen')) {
    presets.push(
      {
        id: 'qwen-cli-login',
        name: 'Qwen OAuth (CLI)',
        description: 'Launch interactive Qwen Code CLI to authenticate via Qwen OAuth.',
        type: 'terminal',
        isShellFallback: true,
        shellCommand: 'npx -y @qwen-code/qwen-code',
      },
      {
        id: 'qwen-api-key',
        name: 'DashScope / OpenAI API Key',
        description: 'Authenticate Qwen Code using OPENAI_API_KEY or DASHSCOPE_API_KEY.',
        type: 'env_var',
        envVarNames: ['OPENAI_API_KEY', 'DASHSCOPE_API_KEY'],
      }
    );
  } else if (key.includes('copilot') || key.includes('github')) {
    presets.push(
      {
        id: 'copilot-cli-login',
        name: 'GitHub Device Auth (CLI)',
        description: 'Authenticate GitHub Copilot CLI via OAuth device flow in the interactive shell.',
        type: 'terminal',
        isShellFallback: true,
        shellCommand: 'npx -y @github/copilot login --device-code',
      },
      {
        id: 'github-token',
        name: 'GitHub Token (GH_TOKEN)',
        description:
          'Authenticate using a Fine-Grained GitHub PAT with "Copilot Requests" permission (classic ghp_ tokens are unsupported).',
        type: 'env_var',
        envVarNames: ['GH_TOKEN'],
      }
    );
  } else if (key.includes('goose')) {
    presets.push({
      id: 'goose-configure',
      name: 'Goose Configure (CLI)',
      description: 'Run `goose configure` in an interactive shell to connect your provider account.',
      type: 'terminal',
      isShellFallback: true,
      shellCommand: 'goose configure',
    });
  } else if (key.includes('vibe') || key.includes('mistral')) {
    presets.push(
      {
        id: 'vibe-cli-login',
        name: 'Mistral Vibe Setup (CLI)',
        description: 'Run Mistral Vibe setup in the interactive shell.',
        type: 'terminal',
        isShellFallback: true,
        shellCommand: 'vibe --setup || vibe',
      },
      {
        id: 'mistral-api-key',
        name: 'Mistral API Key',
        description: 'Authenticate using MISTRAL_API_KEY.',
        type: 'env_var',
        envVarNames: ['MISTRAL_API_KEY'],
      }
    );
  } else if (key.includes('cline')) {
    presets.push(
      {
        id: 'cline-cli-auth',
        name: 'Cline Auth (CLI)',
        description: 'Run `cline auth` interactively inside the isolated account home.',
        type: 'terminal',
        isShellFallback: true,
        shellCommand: 'npx -y cline auth',
      },
      {
        id: 'cline-api-key',
        name: 'API Key (OpenAI / Anthropic)',
        description: 'Supply OPENAI_API_KEY or ANTHROPIC_API_KEY.',
        type: 'env_var',
        envVarNames: ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY'],
      }
    );
  } else if (key.includes('auggie')) {
    presets.push({
      id: 'auggie-cli-login',
      name: 'Auggie Login (CLI)',
      description: 'Authenticate Augment Code (`auggie login`) inside the interactive terminal.',
      type: 'terminal',
      isShellFallback: true,
      shellCommand: 'npx -y @augmentcode/auggie login',
    });
  } else if (key.includes('kiro')) {
    presets.push(
      {
        id: 'kiro-cli-login',
        name: 'Kiro Login (CLI)',
        description: 'Authenticate Kiro CLI via device flow inside the interactive terminal.',
        type: 'terminal',
        isShellFallback: true,
        shellCommand: 'kiro-cli login --use-device-flow || kiro login --use-device-flow',
      },
      {
        id: 'kiro-api-key',
        name: 'Kiro API Key',
        description: 'Authenticate Kiro CLI using KIRO_API_KEY.',
        type: 'env_var',
        envVarNames: ['KIRO_API_KEY'],
      }
    );
  } else if (key.includes('cursor')) {
    presets.push({
      id: 'cursor-cli-login',
      name: 'Cursor Agent Login (CLI)',
      description: 'Authenticate Cursor Agent CLI inside the interactive terminal.',
      type: 'terminal',
      isShellFallback: true,
      shellCommand: 'cursor-agent login || agent login',
    });
  }

  presets.push({
    id: 'custom-cli-shell',
    name: 'Interactive CLI Shell',
    description:
      'Open an in-browser terminal inside this account’s isolated home directory to run CLI login commands manually and save credentials.',
    type: 'terminal',
    isShellFallback: true,
    shellCommand: deriveDefaultShellCommand(provider),
  });

  return presets;
}

export function mergeAuthMethods(
  discovered: AcpAuthMethodInfo[],
  provider: ProviderConfig
): AcpAuthMethodInfo[] {
  const presets = getServerAuthPresetMethods(provider);
  const presetById = new Map(presets.map((p) => [p.id, p]));
  const seen = new Set<string>();
  const out: AcpAuthMethodInfo[] = [];
  const defaultShell = deriveDefaultShellCommand(provider);

  for (const rawMethod of discovered) {
    if (seen.has(rawMethod.id)) continue;
    seen.add(rawMethod.id);
    const matchingPreset = presetById.get(rawMethod.id);
    const isOpenCodeTerminal =
      rawMethod.id === 'opencode-login' ||
      /run\s+`?opencode auth login`?/i.test(rawMethod.description || '');
    const rawShell = rawMethod.shellCommand ?? matchingPreset?.shellCommand ?? null;
    const resolvedShell = isOpenCodeTerminal
      ? defaultShell
      : rawShell && rawShell.includes('/opt/acp-tools/')
        ? defaultShell
        : rawShell;

    out.push({
      ...matchingPreset,
      ...rawMethod,
      type: isOpenCodeTerminal ? 'terminal' : rawMethod.type,
      isShellFallback: isOpenCodeTerminal ? true : rawMethod.isShellFallback,
      shellCommand: resolvedShell,
      envVarNames:
        rawMethod.envVarNames && rawMethod.envVarNames.length > 0
          ? rawMethod.envVarNames
          : matchingPreset?.envVarNames,
    });
  }

  for (const preset of presets) {
    if (seen.has(preset.id)) continue;
    // Do not duplicate generic OAuth/agent preset if discovered methods already include an agent flow
    if (preset.type === 'agent' && out.some((m) => m.type === 'agent')) continue;
    // Do not duplicate OpenCode CLI login if ACP discovery already returned opencode-login
    if (preset.id === 'opencode-cli-login' && seen.has('opencode-login')) continue;
    seen.add(preset.id);
    out.push(preset);
  }

  // Surface OpenCode Go / Zen API key option first for OpenCode
  if (isOpenCodeProvider(provider)) {
    out.sort((a, b) => {
      const rank = (id: string) =>
        id === 'opencode-api-key' ? 0 : id === 'opencode-login' || id === 'opencode-cli-login' ? 1 : id === 'custom-cli-shell' ? 9 : 5;
      return rank(a.id) - rank(b.id);
    });
  }

  return out;
}

async function inspectOpenCodeAuth(
  provider: ProviderConfig,
  account: ProviderAccount
): Promise<{ authState: AcpAuthState; authAccounts: AcpAuthAccountInfo[] }> {
  const accounts: AcpAuthAccountInfo[] = [];
  const seen = new Set<string>();
  const addAcc = (label: string, description: string) => {
    const key = label.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    accounts.push({ label, description, active: true });
  };

  const env = account.env ?? {};
  if (env.OPENCODE_API_KEY) {
    addAcc('OpenCode Go / Zen', 'Connected via OPENCODE_API_KEY');
  }
  for (const key of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'GEMINI_API_KEY'] as const) {
    if (env[key]) {
      addAcc(key.replace(/_API_KEY$/, ''), `Connected via ${key}`);
    }
  }

  const accountHome = resolveAccountHomeDir(account);
  const authJsonPath = resolve(accountHome, '.local/share/opencode/auth.json');
  if (existsSync(authJsonPath)) {
    try {
      const parsed = JSON.parse(readFileSync(authJsonPath, 'utf8')) as Record<string, unknown>;
      for (const provId of Object.keys(parsed)) {
        const pretty =
          provId === 'opencode-go'
            ? 'OpenCode Go'
            : provId === 'opencode'
              ? 'OpenCode Zen'
              : provId;
        addAcc(pretty, 'Saved in opencode auth.json');
      }
    } catch {
      // ignore malformed auth.json
    }
  }

  try {
    const { command } = resolveProviderCommandForHost(provider);
    const isoEnv = buildIsolatedAccountEnv(account);
    const stdout = await new Promise<string>((resolveOut) => {
      execFile(command, ['auth', 'list'], { env: isoEnv, cwd: accountHome, timeout: 4000 }, (err, out) => {
        resolveOut(err ? '' : out || '');
      });
    });
    const clean = stripVTControlCharacters(stdout);
    if (clean && !/no authenticated integrations/i.test(clean)) {
      for (const line of clean.split('\n').map((l) => l.trim()).filter(Boolean)) {
        if (/^(provider|integrations?|─+|=+)$/i.test(line)) continue;
        const firstToken = line.split(/\s{2,}|\t|\|/)[0]?.trim();
        if (firstToken && firstToken.length <= 48) {
          const pretty =
            firstToken.toLowerCase() === 'opencode-go'
              ? 'OpenCode Go'
              : firstToken.toLowerCase() === 'opencode'
                ? 'OpenCode Zen'
                : firstToken;
          addAcc(pretty, 'Connected via opencode auth');
        }
      }
    }
  } catch {
    // ignore CLI check failures
  }

  return {
    authState: accounts.length > 0 ? 'authenticated' : 'unauthenticated',
    authAccounts: accounts,
  };
}

function destroyProc(child: ChildProcessWithoutNullStreams): void {
  try {
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
  } catch {
    // ignore
  }
  try {
    if (!child.killed && child.exitCode === null) {
      child.kill('SIGTERM');
    }
  } catch {
    // ignore
  }
}

export async function discoverAccountAuth(accountId: string): Promise<{
  account: ProviderAccount;
  authState: AcpAuthState;
  authMethods: AcpAuthMethodInfo[];
  authAccounts: AcpAuthAccountInfo[];
}> {
  const account = getProviderAccount(accountId, true);
  if (!account) throw new Error('Account not found');
  const provider = getProvider(account.providerId);
  if (!provider) throw new Error('Provider not found');

  if (provider.kind !== 'acp') {
    const state: AcpAuthState = account.apiKey ? 'authenticated' : 'unauthenticated';
    const updated = upsertProviderAccount({
      id: account.id,
      providerId: account.providerId,
      label: account.label,
      authState: state,
      authMethods: [],
      authAccounts: account.apiKey ? [{ label: account.label, description: 'API key', active: true }] : [],
    });
    return {
      account: updated,
      authState: state,
      authMethods: [],
      authAccounts: updated.authAccounts ?? [],
    };
  }

  const readyProvider = await ensureProviderInstalledForAuth(provider);
  const { command, args } = resolveProviderCommandForHost(readyProvider);
  const env = buildIsolatedAccountEnv(account);
  const cwd = resolveAccountHomeDir(account);
  if (isCopilotProvider(readyProvider)) {
    ensureCopilotPlaintextConfig(cwd);
  }

  const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  let stderrTail = '';
  let probeSettled = false;
  child.stderr.on('data', (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-1500);
  });
  let rejectSpawn!: (err: Error) => void;
  const spawnErrorPromise = new Promise<never>((_res, rej) => {
    rejectSpawn = rej;
  });
  child.on('error', (err) => {
    if (!probeSettled) {
      rejectSpawn(formatSpawnError(err, command));
    }
  });
  child.on('exit', (code, signal) => {
    if (!probeSettled) {
      const cleanErr = stripVTControlCharacters(stderrTail).trim();
      rejectSpawn(
        new Error(
          cleanErr ||
            `ACP server exited before completing auth probe (${signal || `code ${code}`}).`
        )
      );
    }
  });
  child.stdin.on('error', () => {
    // Ignore EPIPE when child fails to spawn
  });
  try {
    const stream = ndJsonStream(nodeWritableToWeb(child.stdin), nodeReadableToWeb(child.stdout));
    const app = client({ name: 'Ensemble Auth Probe' });

    const probeResult = await Promise.race([
      spawnErrorPromise,
      app.connectWith(stream, async (ctx) => {
        const initRes = await ctx.request(AGENT_METHODS.initialize, {
          protocolVersion: PROTOCOL_VERSION,
          clientInfo: { name: 'ensemble', title: 'Ensemble Auth', version: '0.3.0' },
          clientCapabilities: {
            auth: { terminal: true },
            elicitation: { form: {}, url: {} },
          } as never,
        });

        let authState: AcpAuthState = 'unknown';
        let authAccounts: AcpAuthAccountInfo[] = [];

        try {
          const st = await ctx.request(AGENT_METHODS.auth_status, {});
          if (st && typeof st.state === 'string') {
            authState = st.state as AcpAuthState;
          }
          if (Array.isArray(st?.accounts)) {
            authAccounts = st.accounts.map((a) => ({
              label: a.label,
              description: a.description ?? null,
              active: Boolean(a.active),
            }));
          }
        } catch {
          // Some ACP v1 servers do not implement auth/status; probe via provider-specific check or session/new
          if (isOpenCodeProvider(readyProvider)) {
            const oc = await inspectOpenCodeAuth(readyProvider, account);
            authState = oc.authState;
            authAccounts = oc.authAccounts;
          } else if (!initRes.authMethods?.length) {
            authState = 'not_required';
          } else {
            try {
              await Promise.race([
                ctx.request(AGENT_METHODS.session_new, {
                  cwd,
                  mcpServers: [] as never,
                }),
                new Promise<never>((_res, rej) =>
                  setTimeout(() => rej(new Error('session_probe_timeout')), 8000)
                ),
              ]);
              authState = 'authenticated';
            } catch (probeErr) {
              const msg = probeErr instanceof Error ? probeErr.message : String(probeErr);
              if (
                /auth|unauthenticated|unauthorized|login|sign[\s_-]?in|credential|api[\s_-]?key|token|401|403/i.test(
                  msg
                )
              ) {
                authState = 'unauthenticated';
              } else {
                authState = account.authState === 'authenticated' ? 'authenticated' : 'unknown';
              }
            }
          }
        }

        return {
          authMethods: normalizeAuthMethods(initRes.authMethods),
          authState,
          authAccounts,
        };
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => {
          const cleanErr = stripVTControlCharacters(stderrTail).trim();
          reject(
            new Error(
              cleanErr
                ? `Auth probe timed out after 45s (${cleanErr.slice(-300)})`
                : 'Auth probe timed out after 45s'
            )
          );
        }, 45_000)
      ),
    ]);
    probeSettled = true;

    const mergedMethods = mergeAuthMethods(probeResult.authMethods, readyProvider);
    const updated = upsertProviderAccount({
      id: account.id,
      providerId: account.providerId,
      label: account.label,
      authState: probeResult.authState,
      authMethods: mergedMethods,
      authAccounts: probeResult.authAccounts,
      lastError: null,
    });

    return {
      account: updated,
      authState: probeResult.authState,
      authMethods: mergedMethods,
      authAccounts: probeResult.authAccounts,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const cleanErr = stripVTControlCharacters(stderrTail).trim();
    if (cleanErr && /connection closed/i.test(msg)) {
      throw new Error(cleanErr);
    }
    throw err;
  } finally {
    probeSettled = true;
    destroyProc(child);
  }
}

export async function startAccountLoginFlow(
  accountId: string,
  methodId?: string
): Promise<AcpAuthFlowState> {
  const account = getProviderAccount(accountId, true);
  if (!account) throw new Error('Account not found');
  const provider = getProvider(account.providerId);
  if (!provider || provider.kind !== 'acp') {
    throw new Error('ACP login flow is only supported for ACP providers');
  }

  const readyProvider = await ensureProviderInstalledForAuth(provider);
  let discoveredMethods = account.authMethods ?? [];
  if (discoveredMethods.length === 0) {
    try {
      const discovered = await discoverAccountAuth(accountId);
      discoveredMethods = discovered.authMethods;
    } catch {
      // Custom or login-gated binaries may fail headless init before interactive login; fall back to presets/CLI shell
    }
  }

  const methods = mergeAuthMethods(discoveredMethods, readyProvider);
  const preferCustomShell =
    !readyProvider.builtIn &&
    !methods.some((m) => !m.isShellFallback && m.id !== 'custom-cli-shell');

  const chosenMethod: AcpAuthMethodInfo =
    (methodId ? methods.find((m) => m.id === methodId) : undefined) ??
    (preferCustomShell ? methods.find((m) => m.id === 'custom-cli-shell') : undefined) ??
    methods.find((m) => m.type === 'agent') ??
    methods[0] ?? {
      id: 'custom-cli-shell',
      name: 'Interactive CLI Shell',
      type: 'terminal',
      isShellFallback: true,
      shellCommand: deriveDefaultShellCommand(readyProvider),
    };

  const defaultShellCommand = chosenMethod.shellCommand || deriveDefaultShellCommand(readyProvider);
  const flowId = `flow_${Math.random().toString(36).slice(2, 10)}`;
  const flowState: AcpAuthFlowState = {
    flowId,
    accountId: account.id,
    providerId: provider.id,
    methodId: chosenMethod.id,
    phase: 'starting',
    message: `Starting ${chosenMethod.name}...`,
    authorizationUrl: null,
    requiresBrowserConsent: false,
    needsCallbackRelay: false,
    needsCodeInput: false,
    supportsShell: true,
    defaultShellCommand,
    availableMethods: methods,
    terminalOutput: '',
    elicitationForm: null,
    error: null,
    expiresAt: Date.now() + AUTH_FLOW_TTL_MS,
  };

  const entry: InternalFlow = { state: flowState };
  activeFlows.set(flowId, entry);

  // Clean up expired flows
  setTimeout(() => {
    const f = activeFlows.get(flowId);
    if (f) {
      f.cleanup?.();
      activeFlows.delete(flowId);
    }
  }, AUTH_FLOW_TTL_MS).unref();

  if (chosenMethod.type === 'env_var') {
    runEnvVarLogin(entry, account, chosenMethod);
    return entry.state;
  } else if (chosenMethod.isShellFallback || chosenMethod.id === 'custom-cli-shell') {
    entry.state.phase = 'waiting_user';
    entry.state.message =
      chosenMethod.description ||
      'Launch the CLI in the interactive shell below to authenticate, then save connection.';
    return entry.state;
  } else if (chosenMethod.type === 'terminal') {
    runTerminalLogin(entry, readyProvider, account, chosenMethod);
  } else {
    runAcpAuthenticateLogin(entry, readyProvider, account, chosenMethod, methods, true);
  }

  // Give ACP / headless terminal flows 450ms to surface initial elicitation/URL or fallback before returning
  await new Promise((r) => setTimeout(r, 450));
  return entry.state;
}

function runEnvVarLogin(
  entry: InternalFlow,
  account: ProviderAccount,
  method: AcpAuthMethodInfo
): void {
  const vars = method.envVarNames && method.envVarNames.length > 0 ? method.envVarNames : ['API_KEY'];
  entry.state.phase = 'waiting_user';
  entry.state.authorizationUrl = method.link ?? null;
  entry.state.message = method.description || `Enter credentials required by ${method.name}.`;
  entry.state.elicitationForm = {
    elicitationId: `env_${Date.now()}`,
    message: `${method.name} Environment Credentials`,
    fields: vars.map((name) => ({
      name,
      title: name,
      type: 'string',
      required: true,
      secret: true,
    })),
  };

  entry.respond = async (payload) => {
    if (payload.action === 'decline') {
      entry.state.phase = 'failed';
      entry.state.error = 'Sign-in cancelled.';
      return;
    }
    const nextEnv: Record<string, string> = { ...(account.env ?? {}) };
    const genericApiKeyVars = new Set(['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'API_KEY']);
    let primaryApiKey: string | undefined;
    for (const key of vars) {
      const val = payload.values?.[key];
      if (typeof val === 'string' && val.trim()) {
        nextEnv[key] = val.trim();
        if (!primaryApiKey && genericApiKeyVars.has(key)) {
          primaryApiKey = val.trim();
        }
      }
    }
    entry.state.elicitationForm = null;
    entry.state.phase = 'verifying';
    entry.state.message = 'Saving credentials and verifying ACP status...';
    const updated = upsertProviderAccount({
      id: account.id,
      providerId: account.providerId,
      label: account.label,
      apiKey: primaryApiKey ?? account.apiKey,
      env: nextEnv,
      authState: 'authenticated',
      status: 'active',
      lastError: null,
    });
    syncAccountHomePermissions(updated);
    try {
      await discoverAccountAuth(account.id);
    } catch {
      // keep authenticated state if agent has no auth/status endpoint
    }
    entry.state.phase = 'completed';
    entry.state.message = 'Credentials saved and authenticated.';
  };
}

function startUrlFileWatcher(entry: InternalFlow): {
  urlFile: string;
  stop: () => void;
} {
  const dir = resolve(DATA_DIR, 'auth-flows');
  mkdirSync(dir, { recursive: true });
  const urlFile = resolve(dir, `${entry.state.flowId}-${Date.now()}.urls`);
  writeFileSync(urlFile, '');

  const checkFile = () => {
    try {
      const content = readFileSync(urlFile, 'utf8');
      const lines = content
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.startsWith('http://') || l.startsWith('https://'));
      const latest = lines[lines.length - 1];
      if (latest && latest !== entry.state.authorizationUrl) {
        entry.state.authorizationUrl = latest;
        entry.state.phase = 'waiting_user';
        entry.state.needsCallbackRelay = true;
        entry.state.needsCodeInput = true;
        entry.state.message = 'Click "Open OAuth Sign-In Page" below to authorize in your browser.';
      }
    } catch {
      // ignore if removed
    }
  };

  const timer = setInterval(checkFile, 150);
  timer.unref();

  return {
    urlFile,
    stop: () => {
      clearInterval(timer);
      checkFile();
      rmSync(urlFile, { force: true });
    },
  };
}

function isDeviceFlowAuthUrl(url: string): boolean {
  const lower = url.toLowerCase();
  return (
    lower.includes('github.com/login/device') ||
    lower.includes('view.awsapps.com/start/#/device') ||
    lower.includes('user_code=') ||
    lower.includes('/device')
  );
}

function captureAuthUrls(entry: InternalFlow, text: string): void {
  const cleanChunk = stripVTControlCharacters(text);
  const markerIdx = cleanChunk.indexOf(AUTH_URL_MARKER);
  if (markerIdx >= 0) {
    const raw = cleanChunk.slice(markerIdx + AUTH_URL_MARKER.length).split(/\s/)[0]?.trim();
    if (raw && raw.startsWith('http')) {
      const isDevice = isDeviceFlowAuthUrl(raw);
      entry.state.authorizationUrl = raw;
      entry.state.phase = 'waiting_user';
      entry.state.needsCallbackRelay = !isDevice;
      entry.state.needsCodeInput = !isDevice;
      entry.state.message = isDevice
        ? 'Open the OAuth link and enter the device code shown in the output; sign-in will complete automatically.'
        : 'Click "Open OAuth Sign-In Page" below to authorize in your browser.';
      return;
    }
  }
  const fullClean = stripVTControlCharacters(entry.state.terminalOutput || cleanChunk);
  const matches = fullClean.match(URL_REGEX);
  if (matches && matches.length > 0) {
    const url = matches[matches.length - 1];
    const isDevice = isDeviceFlowAuthUrl(url);
    entry.state.authorizationUrl = url;
    entry.state.phase = 'waiting_user';
    entry.state.needsCallbackRelay = !isDevice;
    entry.state.needsCodeInput = !isDevice;
    entry.state.message = isDevice
      ? 'Open the OAuth link and enter the device code shown in the output; sign-in will complete automatically.'
      : 'Click "Open OAuth Sign-In Page" below to authorize in your browser.';
  }
}

export function resolveTerminalLoginSpawn(
  provider: ProviderConfig,
  method: AcpAuthMethodInfo
): { command: string; args: string[] } {
  const methodArgs = [...(method.args ?? [])];
  const hostSpec = resolveProviderCommandForHost(provider);
  const copilot = isCopilotProvider(provider);

  let command = hostSpec.command;
  let args: string[];

  if (method.command && (!method.command.includes('/') || existsSync(method.command))) {
    command = method.command;
    args = methodArgs;
  } else if (
    hostSpec.command === 'npx' &&
    methodArgs.length > 0 &&
    (method.id === 'copilot-login' || !methodArgs.every((a) => a.startsWith('--')))
  ) {
    const pkgIdx = hostSpec.args.findIndex((a) => !a.startsWith('-'));
    const npxPrefix = pkgIdx >= 0 ? hostSpec.args.slice(0, pkgIdx + 1) : hostSpec.args.filter((a) => a !== '--acp');
    args = [...npxPrefix, ...methodArgs];
  } else {
    args = [...hostSpec.args, ...methodArgs];
  }

  if (copilot && args.includes('login') && !args.includes('--device-code') && !args.includes('--web-flow')) {
    args = [...args, '--device-code'];
  }

  return { command, args };
}

function runTerminalLogin(
  entry: InternalFlow,
  provider: ProviderConfig,
  account: ProviderAccount,
  method: AcpAuthMethodInfo
): void {
  const { command, args } = resolveTerminalLoginSpawn(provider, method);
  const urlWatcher = startUrlFileWatcher(entry);
  const env = resolveAuthShellEnv(provider, account, {
    ...(method.env ?? {}),
    ENSEMBLE_AUTH_URL_FILE: urlWatcher.urlFile,
  });
  const cwd = resolveAccountHomeDir(account);

  const child = spawn(command, args, {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.on('error', (err) => {
    urlWatcher.stop();
    entry.state.phase = 'failed';
    entry.state.error = formatSpawnError(err, command).message;
  });
  child.stdin.on('error', () => {
    // ignore broken pipe on failed spawn
  });

  entry.state.methodId = method.id;
  entry.state.phase = 'waiting_user';
  entry.state.needsCodeInput = !isCopilotProvider(provider);
  entry.state.message = `Interactive login running for ${method.name}`;

  entry.cleanup = () => {
    urlWatcher.stop();
    destroyProc(child);
  };
  entry.respond = (payload) => {
    if (payload.action === 'decline') {
      entry.state.phase = 'failed';
      entry.state.error = 'Sign-in cancelled by admin.';
      urlWatcher.stop();
      destroyProc(child);
      return;
    }
    if (payload.input !== undefined && child.stdin.writable) {
      child.stdin.write(`${payload.input}\n`);
    }
  };

  const onChunk = (buf: Buffer) => {
    const cleanText = stripVTControlCharacters(buf.toString('utf8')).replace(/\r+/g, '\n');
    entry.state.terminalOutput = ((entry.state.terminalOutput ?? '') + cleanText).slice(-12_000);
    captureAuthUrls(entry, cleanText);
  };

  child.stdout.on('data', onChunk);
  child.stderr.on('data', onChunk);

  child.on('exit', async (code) => {
    urlWatcher.stop();
    if (entry.state.phase === 'failed') return;
    if (code === 0) {
      entry.state.phase = 'verifying';
      entry.state.message = 'Verifying account authentication status...';
      try {
        syncAccountHomePermissions(account);
        const probed = await discoverAccountAuth(account.id);
        if (probed.authState === 'unauthenticated') {
          entry.state.phase = 'failed';
          entry.state.error =
            'Login exited, but the ACP agent still reports unauthenticated. Try Interactive CLI Shell or a token env var.';
          return;
        }
        upsertProviderAccount({
          id: account.id,
          providerId: account.providerId,
          label: account.label,
          authState: 'authenticated',
          status: 'active',
        });
        entry.state.phase = 'completed';
        entry.state.message = 'Account signed in successfully.';
      } catch (err) {
        entry.state.phase = 'failed';
        entry.state.error = err instanceof Error ? err.message : String(err);
      }
    } else {
      entry.state.phase = 'failed';
      entry.state.error = `Login process exited with code ${code}`;
    }
  });
}

function isNoBrowserError(msg: string): boolean {
  return /no browser|no graphical display|display.*not.*available|failed to (open|launch) browser|unable to (open|launch) browser/i.test(
    msg
  );
}

function runAcpAuthenticateLogin(
  entry: InternalFlow,
  provider: ProviderConfig,
  account: ProviderAccount,
  method: AcpAuthMethodInfo,
  allMethods: AcpAuthMethodInfo[] = [],
  allowFallback = true,
  extraEnv?: Record<string, string>
): void {
  const { command, args } = resolveProviderCommandForHost(provider);
  const urlWatcher = startUrlFileWatcher(entry);
  const env = buildIsolatedAccountEnv(account, {
    ...(extraEnv ?? {}),
    ENSEMBLE_AUTH_URL_FILE: urlWatcher.urlFile,
  });
  const cwd = resolveAccountHomeDir(account);
  if (isCopilotProvider(provider)) {
    ensureCopilotPlaintextConfig(cwd);
  }

  const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  entry.cleanup = () => {
    urlWatcher.stop();
    destroyProc(child);
  };

  let rejectSpawn: ((err: Error) => void) | null = null;
  const spawnFailed = new Promise<never>((_res, rej) => {
    rejectSpawn = rej;
  });
  child.on('error', (err) => {
    const formatted = formatSpawnError(err, command);
    entry.state.phase = 'failed';
    entry.state.error = formatted.message;
    rejectSpawn?.(formatted);
  });
  child.stdin.on('error', () => {
    // ignore broken pipe on failed spawn
  });

  child.stderr.on('data', (buf: Buffer) => {
    const text = buf.toString('utf8');
    entry.state.terminalOutput = ((entry.state.terminalOutput ?? '') + text).slice(-8_000);
    captureAuthUrls(entry, text);
  });

  (async () => {
    try {
      const stream = ndJsonStream(nodeWritableToWeb(child.stdin), nodeReadableToWeb(child.stdout));
      const app = client({ name: 'Ensemble Auth Login' })
        .onNotification(CLIENT_METHODS.auth_status_update, async ({ params }) => {
          upsertProviderAccount({
            id: account.id,
            providerId: account.providerId,
            label: account.label,
            authState: params.state as AcpAuthState,
            authAccounts: params.accounts?.map((a) => ({
              label: a.label,
              description: a.description ?? null,
              active: Boolean(a.active),
            })),
          });
        })
        .onRequest(CLIENT_METHODS.elicitation_create, async ({ params }) => {
          const req = params as unknown as {
            elicitationId?: string;
            mode?: 'url' | 'form';
            url?: string;
            message?: string;
            requestedSchema?: {
              properties?: Record<string, { title?: string; type?: string; format?: string }>;
              required?: string[];
            };
          };

          if (req.mode === 'url' && req.url) {
            entry.state.authorizationUrl = req.url;
            entry.state.requiresBrowserConsent = true;
            entry.state.needsCallbackRelay = true;
            entry.state.phase = 'waiting_user';
            entry.state.message = req.message || 'Open the OAuth link in your browser to authorize this account.';
          } else {
            const props = req.requestedSchema?.properties ?? {};
            const requiredSet = new Set(req.requestedSchema?.required ?? []);
            const fields = Object.entries(props).map(([name, schema]) => ({
              name,
              title: schema.title || name,
              type: schema.type || 'string',
              required: requiredSet.has(name),
              secret: schema.format === 'password',
            }));
            entry.state.elicitationForm = {
              elicitationId: req.elicitationId || `elic_${Date.now()}`,
              message: req.message || `Sign in (${method.name})`,
              fields,
            };
            entry.state.phase = 'waiting_user';
            entry.state.message = req.message || 'Fill in the requested sign-in details.';
          }

          return await new Promise((resolveElicit) => {
            entry.respond = (payload) => {
              entry.state.elicitationForm = null;
              entry.state.requiresBrowserConsent = false;
              if (payload.action === 'decline') {
                resolveElicit({ action: 'decline' } as never);
              } else {
                resolveElicit({
                  action: 'accept',
                  content: payload.values ?? {},
                } as never);
              }
            };
          });
        });

      await Promise.race([
        spawnFailed,
        app.connectWith(stream, async (ctx) => {
        await ctx.request(AGENT_METHODS.initialize, {
          protocolVersion: PROTOCOL_VERSION,
          clientInfo: { name: 'ensemble', title: 'Ensemble Auth', version: '0.3.0' },
          clientCapabilities: {
            auth: { terminal: true },
            elicitation: { form: {}, url: {} },
          } as never,
        });

        await ctx.request(AGENT_METHODS.authenticate, {
          methodId: method.id,
        });

        entry.state.phase = 'verifying';
        entry.state.message = 'Confirming authenticated state...';
        try {
          const st = await ctx.request(AGENT_METHODS.auth_status, {});
          upsertProviderAccount({
            id: account.id,
            providerId: account.providerId,
            label: account.label,
            authState: (st.state as AcpAuthState) || 'authenticated',
            authAccounts: st.accounts?.map((a) => ({
              label: a.label,
              description: a.description ?? null,
              active: Boolean(a.active),
            })),
            status: 'active',
            lastError: null,
          });
        } catch {
          upsertProviderAccount({
            id: account.id,
            providerId: account.providerId,
            label: account.label,
            authState: 'authenticated',
            status: 'active',
            lastError: null,
          });
        }
      }),
      ]);

      syncAccountHomePermissions(account);
      entry.state.phase = 'completed';
      entry.state.message = 'Authenticated successfully.';
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (allowFallback && isNoBrowserError(msg)) {
        const terminalFallback = allMethods.find((m) => m.type === 'terminal' && !m.isShellFallback);
        if (terminalFallback) {
          urlWatcher.stop();
          destroyProc(child);
          entry.state.terminalOutput = '';
          entry.state.error = null;
          entry.state.message = `Switched to headless OAuth login (${terminalFallback.name})...`;
          runTerminalLogin(entry, provider, account, terminalFallback);
          return;
        }
        if (!extraEnv?.DISPLAY && !process.env.DISPLAY) {
          urlWatcher.stop();
          destroyProc(child);
          entry.state.error = null;
          entry.state.message = `Retrying OAuth with browser URL interceptor...`;
          runAcpAuthenticateLogin(entry, provider, account, method, allMethods, false, {
            DISPLAY: ':0',
          });
          return;
        }
      }
      entry.state.phase = 'failed';
      entry.state.error = msg;
    } finally {
      urlWatcher.stop();
      destroyProc(child);
    }
  })();
}

export function getAuthFlow(flowId: string): AcpAuthFlowState | null {
  return activeFlows.get(flowId)?.state ?? null;
}

export async function relayLoopbackOAuthCallback(rawUrl: string): Promise<string | null> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:') return null;
  const host = parsed.hostname.toLowerCase();
  if (host !== 'localhost' && host !== '127.0.0.1') return null;

  const target = new URL(parsed.pathname + parsed.search, `http://127.0.0.1:${parsed.port || '80'}`);
  const res = await fetch(target, {
    method: 'GET',
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
  });
  return `Relayed OAuth callback to loopback listener (HTTP ${res.status}).`;
}

export async function respondToAuthFlow(
  flowId: string,
  payload: {
    action: 'accept' | 'decline';
    values?: Record<string, unknown>;
    input?: string;
    callbackUrl?: string;
  }
): Promise<AcpAuthFlowState | null> {
  const entry = activeFlows.get(flowId);
  if (!entry) return null;
  if (payload.action === 'decline') {
    entry.state.phase = 'failed';
    entry.state.error = 'Sign-in cancelled.';
    entry.respond?.(payload);
    return entry.state;
  }

  const possibleCallback = payload.callbackUrl?.trim() || payload.input?.trim();
  if (possibleCallback && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(possibleCallback)) {
    try {
      const msg = await relayLoopbackOAuthCallback(possibleCallback);
      if (msg) {
        entry.state.message = msg;
        entry.state.phase = 'verifying';
        entry.respond?.({ action: 'accept' });
        return entry.state;
      }
    } catch (err) {
      entry.state.error = err instanceof Error ? err.message : 'Failed to relay OAuth callback URL.';
      return entry.state;
    }
  }

  await entry.respond?.(payload);
  return entry.state;
}

export async function completeManualAccountAuth(accountId: string): Promise<ProviderAccount> {
  const account = getProviderAccount(accountId, true);
  if (!account) throw new Error('Account not found');
  const provider = getProvider(account.providerId);
  if (!provider) throw new Error('Provider not found');

  syncAccountHomePermissions(account);

  let discoveredMethods: AcpAuthMethodInfo[] | undefined;
  let discoveredAccounts: AcpAuthAccountInfo[] | undefined;
  let probedUnauthenticated = false;
  try {
    const probed = await discoverAccountAuth(account.id);
    discoveredMethods = probed.authMethods;
    discoveredAccounts = probed.authAccounts;
    probedUnauthenticated = probed.authState === 'unauthenticated';
  } catch {
    // Custom or terminal-only binaries may not implement auth/status or headless probe
  }

  if (probedUnauthenticated) {
    throw new Error('ACP agent still reports unauthenticated. Complete sign-in in the shell before saving.');
  }

  return upsertProviderAccount({
    id: account.id,
    providerId: account.providerId,
    label: account.label,
    authState: 'authenticated',
    authMethods: discoveredMethods ?? mergeAuthMethods(account.authMethods ?? [], provider),
    authAccounts: discoveredAccounts ?? account.authAccounts,
    status: 'active',
    lastError: null,
  });
}

export async function logoutAccountAuth(accountId: string): Promise<ProviderAccount> {
  const account = getProviderAccount(accountId, true);
  if (!account) throw new Error('Account not found');
  const provider = getProvider(account.providerId);

  if (provider && provider.kind === 'acp') {
    try {
      const { command, args } = resolveProviderCommandForHost(provider);
      const env = buildIsolatedAccountEnv(account);
      const cwd = resolveAccountHomeDir(account);
      const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
      child.on('error', () => {
        // ignore missing binary on logout
      });
      child.stdin.on('error', () => {
        // ignore broken pipe
      });
      try {
        const stream = ndJsonStream(nodeWritableToWeb(child.stdin), nodeReadableToWeb(child.stdout));
        const app = client({ name: 'Ensemble Logout' });
        await Promise.race([
          app.connectWith(stream, async (ctx) => {
            await ctx.request(AGENT_METHODS.initialize, {
              protocolVersion: PROTOCOL_VERSION,
              clientInfo: { name: 'ensemble', title: 'Ensemble', version: '0.3.0' },
            });
            await ctx.request(AGENT_METHODS.logout, {});
          }),
          new Promise<void>((res) => setTimeout(res, 8000)),
        ]);
      } finally {
        destroyProc(child);
      }
    } catch {
      // ignore if server doesn't implement logout
    }
  }

  if (provider && isOpenCodeProvider(provider)) {
    const accountHome = resolveAccountHomeDir(account);
    const authJsonPath = resolve(accountHome, '.local/share/opencode/auth.json');
    if (existsSync(authJsonPath)) {
      rmSync(authJsonPath, { force: true });
    }
    const cleanedEnv = { ...(account.env ?? {}) };
    for (const key of ['OPENCODE_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'GEMINI_API_KEY']) {
      delete cleanedEnv[key];
    }
    return upsertProviderAccount({
      id: account.id,
      providerId: account.providerId,
      label: account.label,
      authState: 'unauthenticated',
      authAccounts: [],
      apiKey: '',
      env: cleanedEnv,
    });
  }

  return upsertProviderAccount({
    id: account.id,
    providerId: account.providerId,
    label: account.label,
    authState: 'unauthenticated',
    authAccounts: [],
    apiKey: '',
  });
}

export const CONTAINER_ACP_HOME = '/var/lib/ensemble-acp';

export interface ContainerAccountCreds {
  hostDir: string;
  env: Record<string, string>;
  secretKeys: string[];
  gatewayCreds: {
    anthropicApiKey?: string;
    openaiApiKey?: string;
    geminiApiKey?: string;
    anthropicBaseUrl?: string;
    openaiBaseUrl?: string;
    geminiBaseUrl?: string;
  };
}

const GATEWAY_HANDLED_ENV_KEYS = new Set([
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'ANTHROPIC_BASE_URL',
  'OPENAI_BASE_URL',
  'GOOGLE_GEMINI_BASE_URL',
  'GEMINI_API_BASE',
]);

export function getAccountCredentialEnvForContainer(account: ProviderAccount): ContainerAccountCreds {
  const hostDir = resolveAccountHomeDir(account);
  const customEnv = account.env ?? {};
  const fmt = account.apiFormat;
  const cleanBase = account.baseUrl?.trim() || undefined;

  const hasHarnessOnlyEnvKey = Boolean(
    customEnv.OPENCODE_API_KEY ||
      customEnv.OPENROUTER_API_KEY ||
      customEnv.DASHSCOPE_API_KEY ||
      customEnv.MISTRAL_API_KEY ||
      customEnv.KIRO_API_KEY ||
      customEnv.GH_TOKEN ||
      customEnv.COPILOT_GITHUB_TOKEN
  );

  const anthropicApiKey =
    customEnv.ANTHROPIC_API_KEY ||
    (fmt === 'anthropic' || (!fmt && !hasHarnessOnlyEnvKey) ? account.apiKey : undefined) ||
    undefined;
  const openaiApiKey =
    customEnv.OPENAI_API_KEY ||
    (fmt === 'openai-compatible' || (!fmt && !hasHarnessOnlyEnvKey) ? account.apiKey : undefined) ||
    undefined;
  const geminiApiKey =
    customEnv.GEMINI_API_KEY ||
    (fmt === 'gemini' || (!fmt && !hasHarnessOnlyEnvKey) ? account.apiKey : undefined) ||
    undefined;

  const env: Record<string, string> = {
    HOME: CONTAINER_ACP_HOME,
    XDG_CONFIG_HOME: `${CONTAINER_ACP_HOME}/.config`,
    XDG_DATA_HOME: `${CONTAINER_ACP_HOME}/.local/share`,
    XDG_STATE_HOME: `${CONTAINER_ACP_HOME}/.local/state`,
    XDG_CACHE_HOME: `${CONTAINER_ACP_HOME}/.cache`,
    CLAUDE_CONFIG_DIR: `${CONTAINER_ACP_HOME}/.claude`,
    CODEX_HOME: `${CONTAINER_ACP_HOME}/.codex`,
    GEMINI_HOME: `${CONTAINER_ACP_HOME}/.gemini`,
  };

  const secretKeys: string[] = [];
  for (const [k, v] of Object.entries(customEnv)) {
    if (GATEWAY_HANDLED_ENV_KEYS.has(k)) continue;
    env[k] = v;
    if (k !== 'PATH' && k !== 'LANG' && k !== 'LC_ALL' && k !== 'TERM' && k !== 'TZ') {
      secretKeys.push(k);
    }
  }

  return {
    hostDir,
    env,
    secretKeys,
    gatewayCreds: {
      anthropicApiKey,
      openaiApiKey,
      geminiApiKey,
      anthropicBaseUrl: (fmt === 'anthropic' ? cleanBase : undefined) || customEnv.ANTHROPIC_BASE_URL || undefined,
      openaiBaseUrl:
        (fmt === 'openai-compatible' || (!fmt && cleanBase) ? cleanBase : undefined) ||
        customEnv.OPENAI_BASE_URL ||
        undefined,
      geminiBaseUrl:
        (fmt === 'gemini' ? cleanBase : undefined) ||
        customEnv.GOOGLE_GEMINI_BASE_URL ||
        customEnv.GEMINI_API_BASE ||
        undefined,
    },
  };
}

export function resolveRegistryToolHostDir(provider: ProviderConfig): string | null {
  if (!provider.installedToolDir || !existsSync(provider.installedToolDir)) return null;
  return dirname(provider.installedToolDir);
}
