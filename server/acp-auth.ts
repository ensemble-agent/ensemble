import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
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
  respond?: (payload: { action: 'accept' | 'decline'; values?: Record<string, unknown>; input?: string }) => void;
  cleanup?: () => void;
}

const activeFlows = new Map<string, InternalFlow>();

function ensureBrowserHelper(): string {
  mkdirSync(DATA_DIR, { recursive: true });
  const helperPath = resolve(DATA_DIR, 'auth-browser-helper.sh');
  const script = `#!/bin/sh
echo "${AUTH_URL_MARKER}$1" >&2
exit 0
`;
  if (!existsSync(helperPath)) {
    writeFileSync(helperPath, script, { mode: 0o755 });
  } else {
    try {
      chmodSync(helperPath, 0o755);
    } catch {
      // ignore
    }
  }
  return helperPath;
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

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: accountHome,
    XDG_CONFIG_HOME: configHome,
    XDG_DATA_HOME: resolve(accountHome, '.local/share'),
    CLAUDE_CONFIG_DIR: claudeDir,
    CODEX_HOME: codexDir,
    GEMINI_HOME: geminiDir,
    BROWSER: ensureBrowserHelper(),
    ...(account.env ?? {}),
    ...(extraEnv ?? {}),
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
    const type =
      obj.type === 'terminal'
        ? 'terminal'
        : obj.type === 'env_var'
          ? 'env_var'
          : 'agent';
    out.push({
      id: obj.id,
      name: obj.name,
      description: typeof obj.description === 'string' ? obj.description : null,
      type,
      args: Array.isArray(obj.args) ? obj.args.filter((x): x is string => typeof x === 'string') : undefined,
      env:
        obj.env && typeof obj.env === 'object'
          ? (obj.env as Record<string, string>)
          : undefined,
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

  const { command, args } = resolveProviderCommandForHost(provider);
  const env = buildIsolatedAccountEnv(account);
  const cwd = resolveAccountHomeDir(account);

  const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  try {
    const stream = ndJsonStream(nodeWritableToWeb(child.stdin), nodeReadableToWeb(child.stdout));
    const app = client({ name: 'Ensemble Auth Probe' });

    const probeResult = await Promise.race([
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
    const discovered = await discoverAccountAuth(accountId);
    methods = discovered.authMethods;
  }

  const chosenMethod: AcpAuthMethodInfo =
    methods.find((m) => m.id === methodId) ??
    methods[0] ?? {
      id: methodId || 'default',
      name: 'Interactive Login',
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
    needsCodeInput: false,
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

  if (chosenMethod.type === 'terminal') {
    runTerminalLogin(entry, provider, account, chosenMethod);
  } else {
    runAcpAuthenticateLogin(entry, provider, account, chosenMethod);
  }

  // Give the flow 250ms to surface initial elicitation/URL before returning
  await new Promise((r) => setTimeout(r, 250));
  return entry.state;
}

function captureAuthUrls(entry: InternalFlow, text: string): void {
  const markerIdx = text.indexOf(AUTH_URL_MARKER);
  if (markerIdx >= 0) {
    const raw = text.slice(markerIdx + AUTH_URL_MARKER.length).split(/\s/)[0]?.trim();
    if (raw && raw.startsWith('http')) {
      entry.state.authorizationUrl = raw;
      entry.state.phase = 'waiting_user';
      entry.state.needsCodeInput = true;
      entry.state.message = 'Open the authorization link and complete sign-in.';
      return;
    }
  }
  const matches = text.match(URL_REGEX);
  if (matches && matches.length > 0) {
    entry.state.authorizationUrl = matches[matches.length - 1];
    entry.state.phase = 'waiting_user';
    entry.state.needsCodeInput = true;
    entry.state.message = 'Open the authorization link and paste any code/URL if prompted.';
  }
}

function runTerminalLogin(
  entry: InternalFlow,
  provider: ProviderConfig,
  account: ProviderAccount,
  method: AcpAuthMethodInfo
): void {
  const { command, args } = resolveProviderCommandForHost(provider);
  const env = buildIsolatedAccountEnv(account, method.env);
  const cwd = resolveAccountHomeDir(account);

  const child = spawn(command, [...args, ...(method.args ?? [])], {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  entry.state.phase = 'waiting_user';
  entry.state.needsCodeInput = true;
  entry.state.message = `Interactive login running for ${method.name}`;

  entry.cleanup = () => destroyProc(child);
  entry.respond = (payload) => {
    if (payload.action === 'decline') {
      entry.state.phase = 'failed';
      entry.state.error = 'Sign-in cancelled by admin.';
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

function runAcpAuthenticateLogin(
  entry: InternalFlow,
  provider: ProviderConfig,
  account: ProviderAccount,
  method: AcpAuthMethodInfo
): void {
  const { command, args } = resolveProviderCommandForHost(provider);
  const env = buildIsolatedAccountEnv(account);
  const cwd = resolveAccountHomeDir(account);

  const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  entry.cleanup = () => destroyProc(child);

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
            entry.state.phase = 'waiting_user';
            entry.state.message = req.message || 'Complete authorization in your browser, then confirm.';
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

      await app.connectWith(stream, async (ctx) => {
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
      });

      entry.state.phase = 'completed';
      entry.state.message = 'Authenticated successfully.';
    } catch (err) {
      entry.state.phase = 'failed';
      entry.state.error = err instanceof Error ? err.message : String(err);
    } finally {
      destroyProc(child);
    }
  })();
}

export function getAuthFlow(flowId: string): AcpAuthFlowState | null {
  return activeFlows.get(flowId)?.state ?? null;
}

export function respondToAuthFlow(
  flowId: string,
  payload: { action: 'accept' | 'decline'; values?: Record<string, unknown>; input?: string }
): AcpAuthFlowState | null {
  const entry = activeFlows.get(flowId);
  if (!entry) return null;
  if (payload.action === 'decline') {
    entry.state.phase = 'failed';
    entry.state.error = 'Sign-in cancelled.';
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

export function getAccountCredentialEnvForContainer(account: ProviderAccount): {
  hostDir: string;
  env: Record<string, string>;
} {
  const hostDir = resolveAccountHomeDir(account);
  const env: Record<string, string> = {
    HOME: '/root/.ensemble-account',
    XDG_CONFIG_HOME: '/root/.ensemble-account/.config',
    XDG_DATA_HOME: '/root/.ensemble-account/.local/share',
    CLAUDE_CONFIG_DIR: '/root/.ensemble-account/.claude',
    CODEX_HOME: '/root/.ensemble-account/.codex',
    GEMINI_HOME: '/root/.ensemble-account/.gemini',
    ...(account.env ?? {}),
  };
  if (account.apiKey) {
    env.ANTHROPIC_API_KEY = env.ANTHROPIC_API_KEY || account.apiKey;
    env.OPENAI_API_KEY = env.OPENAI_API_KEY || account.apiKey;
    env.GEMINI_API_KEY = env.GEMINI_API_KEY || account.apiKey;
  }
  return { hostDir, env };
}

export function resolveRegistryToolHostDir(provider: ProviderConfig): string | null {
  if (!provider.installedToolDir || !existsSync(provider.installedToolDir)) return null;
  return dirname(provider.installedToolDir);
}
