import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  }) => void;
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

export function resolveAccountHomeDir(account: ProviderAccount): string {
  const subdir = account.authSubdir || account.id;
  const dir = resolve(ACCOUNTS_DIR, subdir);
  mkdirSync(dir, { recursive: true });
  return dir;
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
  if (provider.id === 'ensemble-sandbox' || provider.installedToolDir) {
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
  const claudeDir = resolve(accountHome, '.claude');
  const codexDir = resolve(accountHome, '.codex');
  const geminiDir = resolve(accountHome, '.gemini');
  mkdirSync(configHome, { recursive: true });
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
    XDG_DATA_HOME: resolve(accountHome, '.local/share'),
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

function normalizeAuthMethods(raw: unknown): AcpAuthMethodInfo[] {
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

    const type: AcpAuthMethodInfo['type'] =
      obj.type === 'terminal' || (!obj.type && terminalMeta)
        ? 'terminal'
        : obj.type === 'env_var'
          ? 'env_var'
          : 'agent';

    const rawVars = Array.isArray(obj.vars) ? obj.vars : [];
    const envVarNames =
      type === 'env_var'
        ? rawVars
            .map((v) => (v && typeof v === 'object' ? (v as { name?: unknown }).name : undefined))
            .filter((x): x is string => typeof x === 'string' && x.length > 0)
        : undefined;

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

    out.push({
      id: obj.id,
      name: obj.name,
      description: typeof obj.description === 'string' ? obj.description : null,
      type,
      args: rawArgs.filter((x): x is string => typeof x === 'string'),
      env: rawEnv,
      envVarNames: envVarNames && envVarNames.length > 0 ? envVarNames : undefined,
      link: typeof obj.link === 'string' ? obj.link : null,
    });
  }
  return out;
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

  const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  let rejectSpawn!: (err: Error) => void;
  const spawnErrorPromise = new Promise<never>((_res, rej) => {
    rejectSpawn = rej;
  });
  child.on('error', (err) => rejectSpawn(formatSpawnError(err, command)));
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
          // Some ACP v1 servers do not implement auth/status; fall back to unknown/not_required
          authState = initRes.authMethods?.length ? 'unknown' : 'not_required';
        }

        return {
          authMethods: normalizeAuthMethods(initRes.authMethods),
          authState,
          authAccounts,
        };
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Auth probe timed out after 20s')), 20_000)
      ),
    ]);

    const updated = upsertProviderAccount({
      id: account.id,
      providerId: account.providerId,
      label: account.label,
      authState: probeResult.authState,
      authMethods: probeResult.authMethods,
      authAccounts: probeResult.authAccounts,
      lastError: null,
    });

    return {
      account: updated,
      authState: probeResult.authState,
      authMethods: probeResult.authMethods,
      authAccounts: probeResult.authAccounts,
    };
  } finally {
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

  let methods = account.authMethods ?? [];
  if (methods.length === 0) {
    try {
      const discovered = await discoverAccountAuth(accountId);
      methods = discovered.authMethods;
    } catch {
      // Probe may fail if binary needs login first or hasn't been started; proceed with default OAuth/agent flow
    }
  }

  const chosenMethod: AcpAuthMethodInfo =
    methods.find((m) => m.id === methodId) ??
    methods.find((m) => m.type === 'agent') ??
    methods[0] ?? {
      id: methodId || 'oauth',
      name: 'OAuth Sign-In',
      type: 'agent',
    };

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

  const readyProvider = await ensureProviderInstalledForAuth(provider);
  if (chosenMethod.type === 'env_var') {
    runEnvVarLogin(entry, account, chosenMethod);
  } else if (chosenMethod.type === 'terminal') {
    runTerminalLogin(entry, readyProvider, account, chosenMethod);
  } else {
    runAcpAuthenticateLogin(entry, readyProvider, account, chosenMethod, methods, true);
  }

  // Give the flow 450ms to surface initial elicitation/URL or fallback before returning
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
    for (const key of vars) {
      const val = payload.values?.[key];
      if (typeof val === 'string' && val.trim()) {
        nextEnv[key] = val.trim();
      }
    }
    entry.state.elicitationForm = null;
    entry.state.phase = 'verifying';
    entry.state.message = 'Saving credentials and verifying ACP status...';
    upsertProviderAccount({
      id: account.id,
      providerId: account.providerId,
      label: account.label,
      env: nextEnv,
      authState: 'authenticated',
      status: 'active',
      lastError: null,
    });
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

function captureAuthUrls(entry: InternalFlow, text: string): void {
  const cleanChunk = stripVTControlCharacters(text);
  const markerIdx = cleanChunk.indexOf(AUTH_URL_MARKER);
  if (markerIdx >= 0) {
    const raw = cleanChunk.slice(markerIdx + AUTH_URL_MARKER.length).split(/\s/)[0]?.trim();
    if (raw && raw.startsWith('http')) {
      entry.state.authorizationUrl = raw;
      entry.state.phase = 'waiting_user';
      entry.state.needsCallbackRelay = true;
      entry.state.needsCodeInput = true;
      entry.state.message = 'Click "Open OAuth Sign-In Page" below to authorize in your browser.';
      return;
    }
  }
  const fullClean = stripVTControlCharacters(entry.state.terminalOutput || cleanChunk);
  const matches = fullClean.match(URL_REGEX);
  if (matches && matches.length > 0) {
    entry.state.authorizationUrl = matches[matches.length - 1];
    entry.state.phase = 'waiting_user';
    entry.state.needsCallbackRelay = true;
    entry.state.needsCodeInput = true;
    entry.state.message = 'Click "Open OAuth Sign-In Page" below to authorize in your browser.';
  }
}

function runTerminalLogin(
  entry: InternalFlow,
  provider: ProviderConfig,
  account: ProviderAccount,
  method: AcpAuthMethodInfo
): void {
  const { command, args } = resolveProviderCommandForHost(provider);
  const urlWatcher = startUrlFileWatcher(entry);
  const env = buildIsolatedAccountEnv(account, {
    ...(method.env ?? {}),
    ENSEMBLE_AUTH_URL_FILE: urlWatcher.urlFile,
  });
  const cwd = resolveAccountHomeDir(account);

  const child = spawn(command, [...args, ...(method.args ?? [])], {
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
  entry.state.needsCodeInput = true;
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
    const text = buf.toString('utf8');
    entry.state.terminalOutput = ((entry.state.terminalOutput ?? '') + text).slice(-12_000);
    captureAuthUrls(entry, text);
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
        await discoverAccountAuth(account.id);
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

      entry.state.phase = 'completed';
      entry.state.message = 'Authenticated successfully.';
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (allowFallback && isNoBrowserError(msg)) {
        const terminalFallback = allMethods.find((m) => m.type === 'terminal');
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

async function relayLoopbackOAuthCallback(rawUrl: string): Promise<string | null> {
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

  entry.respond?.(payload);
  return entry.state;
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

  const anthropicApiKey =
    customEnv.ANTHROPIC_API_KEY ||
    (fmt === 'anthropic' || !fmt ? account.apiKey : undefined) ||
    undefined;
  const openaiApiKey =
    customEnv.OPENAI_API_KEY ||
    (fmt === 'openai-compatible' || !fmt ? account.apiKey : undefined) ||
    undefined;
  const geminiApiKey =
    customEnv.GEMINI_API_KEY ||
    (fmt === 'gemini' || !fmt ? account.apiKey : undefined) ||
    undefined;

  const env: Record<string, string> = {
    HOME: CONTAINER_ACP_HOME,
    XDG_CONFIG_HOME: `${CONTAINER_ACP_HOME}/.config`,
    XDG_DATA_HOME: `${CONTAINER_ACP_HOME}/.local/share`,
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
