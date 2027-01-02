import { execFile, execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import {
  chmodSync,
  chownSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import {
  AGENT_METHODS,
  CLIENT_METHODS,
  PROTOCOL_VERSION,
  client,
  ndJsonStream,
  type ClientConnection,
  type RequestPermissionResponse,
  type SessionConfigOption,
  type SessionUpdate,
} from '@agentclientprotocol/sdk';
import type {
  AcpCommandInfo,
  AcpModeState,
  AcpTraceEntry,
  AntigravityAppArmorEnforcementResult,
  AgentConfig,
  AgentToolsConfig,
  ChatAttachment,
  ChatMessage,
  ContainerLifecycleStatus,
  ContainerProgress,
  ManagedContainerInfo,
  MessageBlock,
  ModelEntry,
  PermissionPolicy,
  PermissionRequestItem,
  PlanEntryItem,
  PlanEntryStatus,
  ProviderAccount,
  ProviderConfig,
  SessionRuntimeState,
  ThinkingLevel,
  ToolCallContentPart,
  ToolCallItem,
  UserRole,
  WsServerMessage,
} from '../shared/types.js';
import {
  derivePermissionPolicyForMode,
  isAgentPermissionModeList,
  resolveModeIdForPermissionPolicy,
} from '../shared/acp-modes.js';
import { sortThinkingLevels } from '../shared/model-providers.js';
import { log } from './logger.js';
import { createMcpSessionToken } from './auth.js';
import { cancelDeviceCallsForConversation, getDeviceControlSettings } from './device-bridge.js';
import { MCP_BRIDGE_CONTAINER_DIR, MCP_BRIDGE_HOST_DIR, ensureMcpBridgeScript } from './ensemble-mcp.js';
import { clearConversationMcpToolHistory, consumeMcpToolExecution } from './mcp-tool-history.js';
import {
  buildAgentContextAddon,
  buildDeviceContextAddon,
  buildDeviceDetachedNote,
  buildProjectContextAddon,
  buildSkillsContextAddon,
  syncAgentFilesToWorkspace,
  syncUserSkillsToWorkspace,
} from './agent-runtime.js';
import { prepareAttachmentContextForPrompt } from './attachments.js';
import { closeConversationMcpTransports, resolveActiveCustomMcpServerIds } from './custom-mcp.js';
import {
  clearRuntimeContextUsage,
  computeConversationContextUsage,
  recordRuntimeContextUsage,
} from './context-manager.js';
import {
  CONTAINER_GATEWAY_PORT,
  CONTAINER_IPC_DIR,
  PROXY_PLACEHOLDER_KEY,
  closeConversationSocketServer,
  ensureConversationSocketServer,
  registerSessionGateway,
  removeConversationSocketDir,
  revokeConversationGateways,
} from './secret-gateway.js';
import { nodeReadableToWeb, nodeWritableToWeb } from './stream-utils.js';
import {
  ACCOUNTS_DIR,
  DEFAULT_SESSION_IMAGE,
  defaultProjectRoot,
  deleteUserConversation,
  getConversationByContainerName,
  getConversationInternal,
  getProjectWorkspaceDir,
  getProvider,
  getProviderAccount,
  getSiteSettings,
  getUserProject,
  getUserWorkspaceDir,
  listActiveContainerConversations,
  listAllPortForwards,
  listInactiveConversations,
  listProviderAccounts,
  listStoppedContainersDueForRemoval,
  listUserMessages,
  pruneExpiredPortForwards,
  saveMessage,
  updateConversation,
  updatePortForward,
  updateProviderCachedCommands,
  upsertScannedModel,
} from './db.js';
import {
  handleRateLimitAndRotate,
  isRateLimitError,
  isRateLimitResponseText,
  markAccountUsed,
  selectActiveAccount,
  selectActiveAccountForModel,
} from './account-rotator.js';
import {
  CONTAINER_ACP_HOME,
  buildIsolatedAccountEnv,
  buildSafeBaseProcessEnv,
  ensureCopilotPlaintextConfig,
  getAccountCredentialEnvForContainer,
  isCopilotProvider,
  resolveProviderCommandForHost,
} from './acp-auth.js';

type BroadcastFn = (conversationId: string, msg: WsServerMessage) => void;
type InternalIpcHandler = (req: IncomingMessage, res: ServerResponse) => void;

const ACP_UID = 10001;
export const SANDBOX_UID = 10002;
export const SANDBOX_GID = 10002;

export function providerRequiresUsernsSandbox(
  provider: Pick<ProviderConfig, 'id' | 'registryAgentId' | 'command'>
): boolean {
  const regId = (provider.registryAgentId || '').trim().toLowerCase();
  const id = (provider.id || '').trim().toLowerCase();
  const cmd = (provider.command || '').trim().toLowerCase();
  return (
    regId === 'antigravity-acp' ||
    id === 'antigravity-acp' ||
    id === 'reg-antigravity-acp' ||
    cmd === 'agy' ||
    cmd.endsWith('/agy') ||
    cmd === 'antigravity' ||
    cmd.endsWith('/antigravity')
  );
}

export function getUsernsSeccompProfilePath(): string | null {
  const candidate = resolve(defaultProjectRoot, 'docker/seccomp-acp-sandbox.json');
  return existsSync(candidate) ? candidate : null;
}

export function getContainerSecurityLabel(usernsSandbox: boolean, appArmorUnconfined = false): string {
  if (!usernsSandbox) return 'v3';
  return appArmorUnconfined ? 'v3-userns-aa-unconfined' : 'v3-userns';
}

const PODMAN_PROC_UNMASK_OPT =
  'unmask=/proc/acpi:/proc/asound:/proc/interrupts:/proc/kcore:/proc/keys:/proc/latency_stats:/proc/scsi:/proc/timer_list:/proc/sysrq-trigger:/proc/bus:/proc/fs:/proc/irq:/proc/sys';

export type ContainerRuntime = 'docker' | 'podman' | 'unknown';

let cachedContainerRuntime: 'docker' | 'podman' | null = null;
let cachedHostAppArmorEnabled: boolean | null = null;

export function resetDetectedContainerRuntimeCacheForTest(): void {
  cachedContainerRuntime = null;
  cachedHostAppArmorEnabled = null;
}

export function parseContainerRuntimeInspection(input: {
  versionJson?: string | null;
  infoJson?: string | null;
  versionText?: string | null;
}): { runtime: ContainerRuntime; reason?: string } {
  let versionObj: Record<string, unknown> | null = null;
  let infoObj: Record<string, unknown> | null = null;

  const vRaw = (input.versionJson || '').trim();
  if (vRaw) {
    try {
      const parsed = JSON.parse(vRaw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { runtime: 'unknown', reason: 'docker version --format json did not return an object' };
      }
      versionObj = parsed as Record<string, unknown>;
    } catch {
      return { runtime: 'unknown', reason: 'Invalid JSON from docker version --format' };
    }
  }

  const iRaw = (input.infoJson || '').trim();
  if (iRaw) {
    try {
      const parsed = JSON.parse(iRaw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { runtime: 'unknown', reason: 'docker info --format json did not return an object' };
      }
      infoObj = parsed as Record<string, unknown>;
    } catch {
      return { runtime: 'unknown', reason: 'Invalid JSON from docker info --format' };
    }
  }

  let serverRuntime: 'docker' | 'podman' | 'unrecognized' | null = null;
  const server = versionObj?.Server;
  if (server && typeof server === 'object' && !Array.isArray(server)) {
    const srv = server as Record<string, unknown>;
    const platform = srv.Platform as Record<string, unknown> | undefined;
    const platformName = typeof platform?.Name === 'string' ? platform.Name : '';
    const components = Array.isArray(srv.Components) ? srv.Components : [];
    const compStrings = components.flatMap((c) => {
      if (!c || typeof c !== 'object') return [];
      const rec = c as Record<string, unknown>;
      const details = rec.Details as Record<string, unknown> | undefined;
      return [
        typeof rec.Name === 'string' ? rec.Name : '',
        typeof details?.Module === 'string' ? details.Module : '',
      ];
    });
    const combinedServer = [platformName, ...compStrings].join(' ');
    if (/podman/i.test(combinedServer)) {
      serverRuntime = 'podman';
    } else if (
      /docker/i.test(platformName) ||
      components.some(
        (c) =>
          c &&
          typeof c === 'object' &&
          ((c as Record<string, unknown>).Name === 'Engine' ||
            /moby|docker/i.test(
              String(((c as Record<string, unknown>).Details as Record<string, unknown> | undefined)?.Module || '')
            ))
      )
    ) {
      serverRuntime = 'docker';
    } else {
      serverRuntime = 'unrecognized';
    }
  }

  let infoRuntime: 'docker' | 'podman' | 'unrecognized' | null = null;
  if (infoObj) {
    const host = infoObj.host as Record<string, unknown> | undefined;
    const store = infoObj.store as Record<string, unknown> | undefined;
    const plugins = infoObj.Plugins as Record<string, unknown> | undefined;
    const logPlugins = Array.isArray(plugins?.Log) ? plugins.Log : [];
    const driverStatus = Array.isArray(infoObj.DriverStatus) ? infoObj.DriverStatus : [];
    const dockerRootDir = typeof infoObj.DockerRootDir === 'string' ? infoObj.DockerRootDir : '';
    const infoName = typeof infoObj.Name === 'string' ? infoObj.Name : '';
    const hasPodmanCompatInfo = Boolean(
      /\/containers\/storage\/?$/.test(dockerRootDir) ||
        (logPlugins.includes('k8s-file') && logPlugins.includes('passthrough')) ||
        driverStatus.some(
          (entry) =>
            Array.isArray(entry) &&
            (entry[0] === 'Supports shifting' || entry[0] === 'Supports volatile')
        )
    );
    const hasPodmanInfo = Boolean(
      (host &&
        typeof host === 'object' &&
        (typeof host.buildahVersion === 'string' ||
          (host.conmon && typeof host.conmon === 'object') ||
          typeof host.ociRuntime === 'string' ||
          (host.ociRuntime && typeof host.ociRuntime === 'object'))) ||
        (store &&
          typeof store === 'object' &&
          (store.containerStore || typeof store.graphDriverName === 'string')) ||
        hasPodmanCompatInfo ||
        /^podman$/i.test(infoName)
    );
    const hasDockerInfo = Boolean(
      !hasPodmanInfo &&
        typeof infoObj.Driver === 'string' &&
        typeof infoObj.ID === 'string' &&
        infoObj.Plugins &&
        typeof infoObj.Plugins === 'object'
    );
    if (hasPodmanInfo) {
      infoRuntime = 'podman';
    } else if (hasDockerInfo) {
      infoRuntime = 'docker';
    } else {
      infoRuntime = 'unrecognized';
    }
  }

  if (serverRuntime === 'unrecognized' || infoRuntime === 'unrecognized') {
    return { runtime: 'unknown', reason: 'Unrecognized container engine version/info payload' };
  }
  if (serverRuntime && infoRuntime && serverRuntime !== infoRuntime) {
    return {
      runtime: 'unknown',
      reason: `Conflicting runtime signals between version (${serverRuntime}) and info (${infoRuntime})`,
    };
  }
  if (serverRuntime || infoRuntime) {
    return { runtime: (serverRuntime ?? infoRuntime)! };
  }

  // Note: plain `docker version` text alone without JSON daemon/info is insufficient to confirm
  // daemon connectivity or remote DOCKER_HOST engine, so fail closed if JSON info is missing.
  const vText = (input.versionText || '').trim();
  if (/podman engine/i.test(vText)) {
    return {
      runtime: 'unknown',
      reason: 'Podman CLI detected without structured info JSON; cannot verify engine configuration',
    };
  }
  return { runtime: 'unknown', reason: 'No Docker or Podman engine metadata available' };
}

export function detectContainerRuntimeFromCli(
  runDockerSync: (args: string[]) => string | null
): ContainerRuntime {
  const versionJson = runDockerSync(['version', '--format', '{{json .}}']);
  const infoJson = runDockerSync(['info', '--format', '{{json .}}']);
  const versionText = !versionJson && !infoJson ? runDockerSync(['version']) : null;
  return parseContainerRuntimeInspection({ versionJson, infoJson, versionText }).runtime;
}

export function detectContainerRuntime(): ContainerRuntime {
  if (process.env.ENSEMBLE_DISABLE_DOCKER === '1') return 'docker';
  if (cachedContainerRuntime) return cachedContainerRuntime;
  const runtime = detectContainerRuntimeFromCli((args) => {
    try {
      return execFileSync('docker', args, {
        encoding: 'utf8',
        timeout: 3000,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      return null;
    }
  });
  if (runtime === 'docker' || runtime === 'podman') {
    cachedContainerRuntime = runtime;
  }
  return runtime;
}

/** Detects Docker's AppArmor profile from `docker info --format '{{json .}}'` SecurityOptions. */
export function parseContainerAppArmorEnabled(infoJson?: string | null): boolean {
  const raw = (infoJson || '').trim();
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const options = Array.isArray(parsed.SecurityOptions) ? parsed.SecurityOptions : [];
    return options.some(
      (opt) => typeof opt === 'string' && /^name=apparmor(?:,|$)/.test(opt.trim())
    );
  } catch {
    return false;
  }
}

export function detectContainerAppArmorEnabledFromCli(
  runDockerSync: (args: string[]) => string | null
): boolean {
  const infoJson = runDockerSync(['info', '--format', '{{json .}}']);
  return parseContainerAppArmorEnabled(infoJson);
}

function isParsableDockerInfo(infoJson: string | null): boolean {
  const raw = (infoJson || '').trim();
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

/**
 * Only caches a definitive answer from a successful `docker info`; a transient Docker
 * failure returns false for this call but is retried on the next call.
 */
export function detectContainerAppArmorEnabled(
  runDockerSync: (args: string[]) => string | null = (args) => {
    try {
      return execFileSync('docker', args, {
        encoding: 'utf8',
        timeout: 3000,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      return null;
    }
  }
): boolean {
  if (process.env.ENSEMBLE_DISABLE_DOCKER === '1') return false;
  if (cachedHostAppArmorEnabled !== null) return cachedHostAppArmorEnabled;
  let infoJson: string | null = null;
  const enabled = detectContainerAppArmorEnabledFromCli((args) => {
    infoJson = runDockerSync(args);
    return infoJson;
  });
  if (isParsableDockerInfo(infoJson)) {
    cachedHostAppArmorEnabled = enabled;
  }
  return enabled;
}

export function createUsernsSandboxAppArmorDisabledError(): Error {
  return new Error(
    'Antigravity sandbox cannot start on this AppArmor-enabled Docker host because the admin setting "Allow AppArmor relaxation for Antigravity sandbox" (allowAntigravityAppArmorUnconfined) is disabled. Enable it in Admin Panel → Containers, or disable AppArmor/configure a custom profile on the Docker host. Refusing to start Antigravity without a working sbox user-namespace sandbox.'
  );
}

export function evaluateUsernsSandboxAppArmor(options: {
  usernsSandbox: boolean;
  containerRuntime: ContainerRuntime;
  hostAppArmorEnabled?: boolean;
  allowAppArmorUnconfined?: boolean;
}): { appArmorEnabled: boolean; relaxAppArmor: boolean; blockedBySetting: boolean } {
  if (!options.usernsSandbox || options.containerRuntime !== 'docker') {
    return { appArmorEnabled: false, relaxAppArmor: false, blockedBySetting: false };
  }
  const appArmorEnabled = options.hostAppArmorEnabled ?? detectContainerAppArmorEnabled();
  if (!appArmorEnabled) {
    return { appArmorEnabled: false, relaxAppArmor: false, blockedBySetting: false };
  }
  const allowed = options.allowAppArmorUnconfined ?? getSiteSettings().allowAntigravityAppArmorUnconfined;
  return {
    appArmorEnabled: true,
    relaxAppArmor: allowed,
    blockedBySetting: !allowed,
  };
}

export function resolveUsernsSandboxAppArmor(options: {
  usernsSandbox: boolean;
  containerRuntime: ContainerRuntime;
  hostAppArmorEnabled?: boolean;
  allowAppArmorUnconfined?: boolean;
}): { appArmorEnabled: boolean; relaxAppArmor: boolean } {
  const state = evaluateUsernsSandboxAppArmor(options);
  if (state.blockedBySetting) {
    throw createUsernsSandboxAppArmorDisabledError();
  }
  return { appArmorEnabled: state.appArmorEnabled, relaxAppArmor: state.relaxAppArmor };
}

export function buildContainerSecurityArgs(options: {
  usernsSandbox: boolean;
  pidsLimit: number;
  seccompProfilePath?: string | null;
  containerRuntime?: ContainerRuntime;
  hostAppArmorEnabled?: boolean;
  allowAppArmorUnconfined?: boolean;
}): string[] {
  const args = [
    '--init',
    '--security-opt',
    'label=disable',
    '--security-opt',
    'no-new-privileges:true',
  ];
  if (options.usernsSandbox) {
    const seccompPath = options.seccompProfilePath ?? getUsernsSeccompProfilePath();
    if (!seccompPath) {
      throw new Error(
        'Missing user-namespace seccomp profile at docker/seccomp-acp-sandbox.json required for Antigravity sandbox.'
      );
    }
    args.push('--security-opt', `seccomp=${seccompPath}`);
    const runtime = options.containerRuntime ?? detectContainerRuntime();
    if (runtime !== 'docker' && runtime !== 'podman') {
      throw new Error(
        'Unable to verify container engine runtime (Docker vs Podman) for Antigravity user-namespace sandbox. Refusing to apply systempaths=unconfined without verified engine runtime.'
      );
    }
    // Linux mnt_already_visible() denies mount("proc", ...) in a child userns with EPERM
    // whenever any /proc/* submount is masked/read-only in the parent mount namespace.
    // Docker CLI rejects per-path unmask= flags, so Docker requires systempaths=unconfined
    // (Podman hosts use the narrower colon-separated unmask=/proc/... option below).
    //
    // What systempaths=unconfined unmasks on Docker:
    //   - /sys/firmware (re-masked immediately below via --tmpfs /sys/firmware:ro,nosuid,nodev,noexec
    //     so memmap ranges and EFI pointers are hidden as an empty read-only directory)
    //   - /sys/devices/virtual/powercap (when present on host; cannot be blindly tmpfs-mounted on
    //     hosts lacking powercap because /sys is read-only)
    //   - /proc/scsi, /proc/acpi (accepted read-only host-hardware-inventory exposure: remasking
    //     /proc/* re-triggers mnt_already_visible() EPERM on sbox's procfs mount)
    //   - /proc/asound, /proc/interrupts, /proc/keys (own empty keyring only), /proc/latency_stats
    //   - /proc/kcore, /proc/timer_list, /proc/sysrq-trigger, /proc/bus, /proc/fs, /proc/irq, /proc/sys
    // What remains denied for uid 10001:10002 (--cap-drop=ALL, no-new-privileges:true, --read-only):
    //   - /proc/kcore, /proc/timer_list, /proc/sysrq-trigger (EACCES)
    //   - All host /proc/sys/* writes (core_pattern, drop_caches -> EACCES; ns_last_pid -> EPERM
    //     outside sbox and only affects the child's own PID namespace inside sbox)
    //   - /sys/firmware (empty read-only tmpfs)
    // See docs/container-hardening.md for full details.
    args.push(
      '--security-opt',
      runtime === 'podman' ? PODMAN_PROC_UNMASK_OPT : 'systempaths=unconfined'
    );
    const appArmor = resolveUsernsSandboxAppArmor({
      usernsSandbox: options.usernsSandbox,
      containerRuntime: runtime,
      hostAppArmorEnabled: options.hostAppArmorEnabled,
      allowAppArmorUnconfined: options.allowAppArmorUnconfined,
    });
    if (appArmor.relaxAppArmor) {
      // Docker's default AppArmor profile (docker-default) denies mount() inside the
      // sbox child user namespace with EACCES. On Ubuntu/Debian AppArmor hosts, relax
      // AppArmor only for Antigravity containers; seccomp/cap-drop/read-only/userns remain.
      args.push('--security-opt', 'apparmor=unconfined');
    }
    args.push('--tmpfs', '/sys/firmware:ro,nosuid,nodev,noexec');
  }
  args.push('--cap-drop=ALL', '--pids-limit', String(options.pidsLimit), '--read-only');
  return args;
}

export function buildAcpHardenedEnvArgs(options: {
  usernsSandbox: boolean;
  targetCmd: string;
  secretKeys?: string[];
}): string[] {
  const args = ['--user', `${ACP_UID}:${SANDBOX_GID}`, '-e', 'ENSEMBLE_SCRUB_MARKER=1'];
  if (['npx', 'uvx', 'sh', 'bash', 'env'].includes(options.targetCmd)) {
    args.push('-e', 'ENSEMBLE_ACP_LAUNCH=1');
  }
  // Antigravity's built-in exebox/sbox invokes Go raw SYS_clone(CLONE_NEWUSER) directly from
  // the ACP process and writes /proc/<child>/setgroups and uid_map; PR_SET_DUMPABLE=0 on the
  // spawning Go process makes those procfs files root-owned (EACCES). Never enable
  // AGY_CLI_ALLOW_AUTO_AGENT_MODE_WITHOUT_SANDBOX: fail loudly if sbox is unavailable instead.
  if (!options.usernsSandbox) {
    args.push('-e', 'LD_PRELOAD=/usr/local/lib/libensemble_nodump.so');
  }
  if (options.secretKeys && options.secretKeys.length > 0) {
    args.push('-e', `ENSEMBLE_SECRET_KEYS=${options.secretKeys.join(',')}`);
  }
  return args;
}

export function buildAcpSpawnArgs(options: {
  usernsSandbox: boolean;
  dockerMode: boolean;
  useHardenedSessionImage: boolean;
  baseArgs: string[];
}): string[] {
  const args = [...options.baseArgs];
  if (
    options.usernsSandbox &&
    options.dockerMode &&
    options.useHardenedSessionImage &&
    args.includes('acp') &&
    !args.includes('--sandbox')
  ) {
    args.push('--sandbox');
  }
  return args;
}

export function buildProbeTmpfsArgs(usernsSandbox: boolean): string[] {
  return [
    '--tmpfs',
    usernsSandbox ? '/tmp:rw,exec,nosuid,nodev,size=512m' : '/tmp:rw,nosuid,nodev,size=512m',
  ];
}

const FIRMWARE_MASKED_GUARD_SH =
  'if [ -d /sys/firmware ] && [ -r /sys/firmware ] && [ -n "$(ls -A /sys/firmware 2>/dev/null)" ]; then echo "/sys/firmware is not masked/empty: $(ls -A /sys/firmware)" >&2; exit 7; fi';

export function buildDisposableProbeTargetArgs(options: {
  usernsSandbox: boolean;
  useHardenedSessionImage: boolean;
  cmd: string;
  args: string[];
}): { envTargetCmd: string; containerTargetArgs: string[] } {
  const effectiveArgs = buildAcpSpawnArgs({
    usernsSandbox: options.usernsSandbox,
    dockerMode: true,
    useHardenedSessionImage: options.useHardenedSessionImage,
    baseArgs: options.args,
  });
  if (options.usernsSandbox) {
    const guarded = ['/bin/sh', '-c', `${FIRMWARE_MASKED_GUARD_SH}; exec "$@"`, '_', options.cmd, ...effectiveArgs];
    return {
      envTargetCmd: 'sh',
      containerTargetArgs: options.useHardenedSessionImage
        ? ['/usr/local/bin/acp-exec', ...guarded]
        : guarded,
    };
  }
  return {
    envTargetCmd: options.cmd,
    containerTargetArgs: options.useHardenedSessionImage
      ? ['/usr/local/bin/acp-exec', options.cmd, ...effectiveArgs]
      : [options.cmd, ...effectiveArgs],
  };
}

export async function verifyFirmwareMaskedInContainer(
  containerName: string,
  execDockerFn: (args: string[], timeout?: number, signal?: AbortSignal) => Promise<string> = execDocker,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) throw new SetupCancelledError();
  try {
    await execDockerFn(['exec', containerName, '/bin/sh', '-c', FIRMWARE_MASKED_GUARD_SH], 6000, signal);
  } catch (err) {
    if (signal?.aborted || err instanceof SetupCancelledError) {
      throw new SetupCancelledError();
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Antigravity container /sys/firmware masking check failed (${detail}). Refusing to start Antigravity with exposed host firmware metadata.`
    );
  }
}

const USERNS_SANDBOX_PREFLIGHT_SCRIPT = `
import ctypes, os, shutil, sys
libc = ctypes.CDLL("libc.so.6", use_errno=True)
parent_pid = os.getpid()
try:
    fw_entries = os.listdir("/sys/firmware")
    if fw_entries:
        sys.stderr.write(f"/sys/firmware is not masked/empty: {fw_entries}\\n")
        sys.exit(7)
except (PermissionError, FileNotFoundError):
    pass
probe_dir = f"/tmp/.ensemble-userns-probe-{parent_pid}"
proc_dir = os.path.join(probe_dir, "proc")
os.makedirs(proc_dir, exist_ok=True)
p2c_r, p2c_w = os.pipe()
c2p_r, c2p_w = os.pipe()
pid = os.fork()
if pid == 0:
    os.close(p2c_w); os.close(c2p_r)
    if libc.unshare(0x10000000 | 0x00020000 | 0x20000000 | 0x40000000 | 0x04000000) != 0:
        err = ctypes.get_errno()
        sys.stderr.write(f"unshare(CLONE_NEWUSER) failed: {os.strerror(err)} (errno={err})\\n")
        os._exit(2)
    os.write(c2p_w, b"1")
    os.read(p2c_r, 1)
    pid2 = os.fork()
    if pid2 == 0:
        if libc.mount(b"proc", proc_dir.encode(), b"proc", 0xe, b"") != 0:
            err = ctypes.get_errno()
            sys.stderr.write(f"mount(proc) in userns failed: {os.strerror(err)} (errno={err})\\n")
            os._exit(3)
        libc.umount2(proc_dir.encode(), 2)
        if libc.sethostname(b"sbox-probe", 10) != 0:
            err = ctypes.get_errno()
            sys.stderr.write(f"sethostname in userns failed: {os.strerror(err)} (errno={err})\\n")
            os._exit(6)
        for target in ("/proc/1/environ", f"/proc/{parent_pid}/environ"):
            try:
                open(target, "rb").read()
                sys.stderr.write(f"child userns unexpectedly read {target}\\n")
                os._exit(4)
            except PermissionError:
                pass
        try:
            fw_child = os.listdir("/sys/firmware")
            if fw_child:
                sys.stderr.write(f"child userns unexpectedly saw /sys/firmware entries: {fw_child}\\n")
                os._exit(7)
        except (PermissionError, FileNotFoundError):
            pass
        os._exit(0)
    _, st2 = os.waitpid(pid2, 0)
    os._exit(os.waitstatus_to_exitcode(st2))
os.close(p2c_r); os.close(c2p_w)
ready = os.read(c2p_r, 1)
if ready != b"1":
    _, st = os.waitpid(pid, 0)
    shutil.rmtree(probe_dir, ignore_errors=True)
    sys.exit(os.waitstatus_to_exitcode(st) or 2)
uid, gid = os.getuid(), os.getgid()
try:
    with open(f"/proc/{pid}/setgroups", "wb") as f: f.write(b"deny")
    with open(f"/proc/{pid}/uid_map", "wb") as f: f.write(f"0 {uid} 1\\n".encode())
    with open(f"/proc/{pid}/gid_map", "wb") as f: f.write(f"0 {gid} 1\\n".encode())
except OSError as e:
    sys.stderr.write(f"uid_map setup failed: {e}\\n")
    os.write(p2c_w, b"0")
    os.waitpid(pid, 0)
    shutil.rmtree(probe_dir, ignore_errors=True)
    sys.exit(5)
os.write(p2c_w, b"1")
_, st = os.waitpid(pid, 0)
shutil.rmtree(probe_dir, ignore_errors=True)
sys.exit(os.waitstatus_to_exitcode(st))
`.trim();

export function describeUsernsSandboxFailure(rawDetail: string): string {
  const detail = rawDetail.trim();
  const isMountProcFailure = /mount\(proc\) in userns failed/i.test(detail);
  if (isMountProcFailure && /errno=13|Permission denied|EACCES/i.test(detail)) {
    return (
      `AppArmor denied mount("proc") inside the sbox user namespace with EACCES/errno 13 (${detail}). ` +
      'Docker\'s default AppArmor profile blocks mount() in nested unprivileged user namespaces on Ubuntu/Debian hosts. ' +
      'Enable the Admin Panel setting "Allow AppArmor relaxation for Antigravity sandbox" ' +
      '(allowAntigravityAppArmorUnconfined) so Antigravity containers receive --security-opt apparmor=unconfined, ' +
      'or switch the Docker host to a compatible AppArmor/custom profile. Existing Antigravity containers are recreated when the security profile changes.'
    );
  }
  if (isMountProcFailure && /errno=1|Operation not permitted|EPERM/i.test(detail)) {
    return (
      `mount("proc") inside the sbox user namespace was rejected with EPERM/errno 1, typically because masked/read-only /proc paths in the parent namespace trigger Linux mnt_already_visible() (${detail}). ` +
      'Ensure Antigravity containers use Docker --security-opt systempaths=unconfined or Podman unmask=/proc/... and --tmpfs /sys/firmware:ro,nosuid,nodev,noexec.'
    );
  }
  if (/unshare\(CLONE_NEWUSER\) failed/i.test(detail) && /errno=1|Operation not permitted|EPERM/i.test(detail)) {
    return (
      `Unprivileged user namespaces are disabled or restricted by host policy (${detail}). ` +
      'Enable unprivileged user namespaces (e.g. kernel.unprivileged_userns_clone=1 / kernel.apparmor_restrict_unprivileged_userns=0 on Ubuntu) or adjust the container runtime/sysctl policy.'
    );
  }
  return detail || 'sbox user-namespace probe failed without diagnostic output';
}

/**
 * Verifies inside a running Antigravity session container that /sys/firmware is empty/unreadable,
 * unprivileged user namespaces and private procfs mounting work as uid 10001:10002, and parent
 * /proc/1/environ and /proc/<parent>/environ are unreadable from the child userns.
 * Fails loudly rather than permitting unsandboxed execution.
 */
export async function verifyUsernsSandboxInContainer(
  containerName: string,
  execDockerFn: (args: string[], timeout?: number, signal?: AbortSignal) => Promise<string> = execDocker,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) throw new SetupCancelledError();
  try {
    await execDockerFn(
      [
        'exec',
        '--user',
        `${ACP_UID}:${SANDBOX_GID}`,
        containerName,
        'python3',
        '-c',
        USERNS_SANDBOX_PREFLIGHT_SCRIPT,
      ],
      6000,
      signal
    );
  } catch (err) {
    if (signal?.aborted || err instanceof SetupCancelledError) {
      throw new SetupCancelledError();
    }
    const detail = err instanceof Error ? err.message : String(err);
    const explanation = describeUsernsSandboxFailure(detail);
    throw new Error(
      `Antigravity terminal sandbox (unprivileged user namespaces / sbox) is unavailable in this container environment: ${explanation}. Refusing to start Antigravity unsandboxed without nodump isolation.`
    );
  }
}

export function isHardenedEnsembleSessionImage(image: string): boolean {
  const normalized = image.trim().toLowerCase();
  const baseRef = normalized.split('@')[0];
  const lastColon = baseRef.lastIndexOf(':');
  const lastSlash = baseRef.lastIndexOf('/');
  const repoOnly = lastColon > lastSlash ? baseRef.slice(0, lastColon) : baseRef;
  return (
    image === DEFAULT_SESSION_IMAGE ||
    repoOnly === 'ensemble-acp-session' ||
    repoOnly.endsWith('/ensemble-acp-session')
  );
}

interface ManagedTerminal {
  id: string;
  proc: ChildProcessWithoutNullStreams;
  output: string;
  truncated: boolean;
  outputByteLimit: number;
  exitCode: number | null;
  signal: string | null;
  exited: boolean;
  exitWaiters: Array<() => void>;
}

interface PendingPermission {
  requestId: string;
  messageId: string;
  resolve: (res: RequestPermissionResponse) => void;
}

interface ActiveTurn {
  messageId: string;
  message: ChatMessage;
  cancelled: boolean;
  saveTimer?: NodeJS.Timeout | null;
}

interface LiveAcpSession {
  conversationId: string;
  userId: string;
  userRole: UserRole;
  providerId: string;
  modelEntryId: string;
  rawModelId: string;
  agentId: string | null;
  agentTools: AgentToolsConfig | null;
  accountId: string | null;
  workspaceHostDir: string;
  projectMount: { containerPath: string; hostDir: string } | null;
  containerCwd: string;
  containerName: string | null;
  dockerMode: boolean;
  permissionPolicy: PermissionPolicy;
  thinkingLevel: ThinkingLevel | null;
  thoughtConfigOptionId: string | null;
  thoughtOptionValues: string[];
  child: ChildProcessWithoutNullStreams;
  connection: ClientConnection;
  acpSessionId: string;
  historyNeedsReplay: boolean;
  workspaceGuidanceSent: boolean;
  hadAttachedDevices: boolean;
  mcpServerKey: string;
  state: SessionRuntimeState;
  activeTurn: ActiveTurn | null;
  pendingPermissions: Map<string, PendingPermission>;
  terminals: Map<string, ManagedTerminal>;
  releasedTerminalOutputs: Map<string, string>;
  promptCapabilities?: {
    image?: boolean;
    video?: boolean;
    audio?: boolean;
    embeddedContext?: boolean;
  };
  stderrBuffer: string;
}

export function buildAcpPromptBlocks(params: {
  finalPrompt: string;
  binaries: Array<{
    category: string;
    mimeType: string;
    containerPath: string;
    base64Data?: string;
  }>;
  isSandbox: boolean;
  promptCapabilities?: {
    image?: boolean;
    video?: boolean;
    audio?: boolean;
    embeddedContext?: boolean;
  };
}): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [{ type: 'text', text: params.finalPrompt }];
  const caps = params.promptCapabilities;
  for (const b of params.binaries) {
    if (!b.base64Data) continue;
    if (b.category === 'image' && caps?.image) {
      blocks.push({
        type: 'image',
        mimeType: b.mimeType,
        data: b.base64Data,
      });
    } else if (
      !params.isSandbox &&
      b.category === 'video' &&
      (caps?.video || caps?.embeddedContext)
    ) {
      blocks.push({
        type: 'resource',
        resource: {
          uri: `file://${b.containerPath}`,
          mimeType: b.mimeType || 'video/mp4',
          blob: b.base64Data,
        },
      });
    } else if (
      !params.isSandbox &&
      b.category === 'doc' &&
      b.mimeType === 'application/pdf' &&
      caps?.embeddedContext
    ) {
      blocks.push({
        type: 'resource',
        resource: {
          uri: `file://${b.containerPath}`,
          mimeType: b.mimeType,
          blob: b.base64Data,
        },
      });
    }
  }
  return blocks;
}

export function isDockerAvailable(): boolean {
  if (process.env.ENSEMBLE_DISABLE_DOCKER === '1') return false;
  if (!existsSync('/var/run/docker.sock')) return false;
  try {
    execFileSync('docker', ['version', '--format', '{{.Server.Version}}'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    });
    return true;
  } catch {
    return false;
  }
}

function toHostWorkspacePath(appWorkspacePath: string): string {
  const hostDataDir = process.env.ENSEMBLE_HOST_DATA_DIR;
  const appDataDir = process.env.ENSEMBLE_DATA_DIR;
  if (hostDataDir && appDataDir && appWorkspacePath.startsWith(appDataDir)) {
    return `${hostDataDir}${appWorkspacePath.slice(appDataDir.length)}`;
  }
  const hostHome = process.env.ENSEMBLE_HOST_HOME;
  if (hostHome && appWorkspacePath.startsWith('/root/')) {
    return `${hostHome}/${appWorkspacePath.slice('/root/'.length)}`;
  }
  return appWorkspacePath;
}

function isPathInsideRoot(rootDir: string, targetPath: string): boolean {
  const absRoot = resolve(rootDir);
  const absTarget = isAbsolute(targetPath) ? resolve(targetPath) : resolve(absRoot, targetPath);
  const rel = relative(absRoot, absTarget);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export function mapContainerPathToHost(
  containerCwd: string,
  hostWorkspaceDir: string,
  requestedPath: string,
  projectMount?: { containerPath: string; hostDir: string } | null
): string {
  const cleanReq = requestedPath.trim();
  if (projectMount) {
    const pCwd = projectMount.containerPath.replace(/\/+$/, '');
    const pRel = pCwd.startsWith(`${containerCwd}/`) ? pCwd.slice(containerCwd.length + 1) : '';
    if (
      cleanReq === pCwd ||
      cleanReq.startsWith(`${pCwd}/`) ||
      (pRel && (cleanReq === pRel || cleanReq.startsWith(`${pRel}/`)))
    ) {
      const subReq =
        cleanReq === pCwd || cleanReq === pRel
          ? ''
          : cleanReq.startsWith(`${pCwd}/`)
            ? cleanReq.slice(pCwd.length + 1)
            : cleanReq.slice(pRel.length + 1);
      return mapContainerPathToHost(pCwd, projectMount.hostDir, subReq ? `${pCwd}/${subReq}` : pCwd, null);
    }
  }
  const realRoot = realpathSync(hostWorkspaceDir);
  const normalized = cleanReq.startsWith(containerCwd)
    ? cleanReq.slice(containerCwd.length).replace(/^\/+/, '')
    : cleanReq.replace(/^\/+/, '');
  if (!normalized) return realRoot;

  // Reject any path component that escapes via '..' or symlinks outside realRoot
  const segments = normalized.split(/[\\/]+/).filter(Boolean);
  let cur = realRoot;
  for (const seg of segments) {
    if (seg === '.') continue;
    if (seg === '..') {
      throw new Error(`Path escapes isolated workspace: ${requestedPath}`);
    }
    cur = resolve(cur, seg);
    if (!isPathInsideRoot(realRoot, cur)) {
      throw new Error(`Path escapes isolated workspace: ${requestedPath}`);
    }
    if (existsSync(cur)) {
      const st = lstatSync(cur);
      if (st.isSymbolicLink()) {
        const realCur = realpathSync(cur);
        if (!isPathInsideRoot(realRoot, realCur)) {
          throw new Error(`Symlink escapes isolated workspace: ${requestedPath}`);
        }
        cur = realCur;
      }
    }
  }

  return cur;
}

export function normalizeTaskStatus(raw: unknown): PlanEntryStatus {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'completed' || s === 'done' || s === 'complete' || s === 'finished') return 'completed';
  if (s === 'in_progress' || s === 'in-progress' || s === 'running' || s === 'active' || s === 'working') {
    return 'in_progress';
  }
  if (s === 'cancelled' || s === 'canceled' || s === 'skipped') return 'cancelled';
  if (s === 'failed' || s === 'error') return 'failed';
  return 'pending';
}

function normalizeTaskPriority(raw: unknown): PlanEntryItem['priority'] {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'high' || s === 'p0' || s === 'p1') return 'high';
  if (s === 'low' || s === 'p3') return 'low';
  return 'medium';
}

export function parseMarkdownPlanEntries(markdown: string, planId?: string): PlanEntryItem[] {
  const entries: PlanEntryItem[] = [];
  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    const checkMatch = line.match(/^(?:[-*]|\d+\.)\s+\[([ xX/~!-])\]\s+(.+)$/);
    if (!checkMatch) continue;
    const mark = checkMatch[1];
    const text = checkMatch[2].trim();
    if (!text) continue;
    let status: PlanEntryStatus = 'pending';
    if (mark === 'x' || mark === 'X') status = 'completed';
    else if (mark === '/' || mark === '~') status = 'in_progress';
    else if (mark === '-') status = 'cancelled';
    else if (mark === '!') status = 'failed';
    entries.push({
      content: text,
      priority: 'medium',
      status,
      ...(planId ? { planId } : {}),
    });
  }
  return entries;
}

export function extractTasksFromToolCall(
  nameOrTitle: string | null | undefined,
  rawInput: unknown,
  currentPlan: PlanEntryItem[] = []
): PlanEntryItem[] | null {
  if (!rawInput || typeof rawInput !== 'object') return null;
  const input = rawInput as Record<string, unknown>;
  const rawName = (nameOrTitle || '').trim().toLowerCase();
  const shortName = rawName.split('/').pop()?.split(':').pop() || rawName;

  // agy update_steps: { steps: [{ title, status }] }
  if (
    (shortName === 'update_steps' || shortName.includes('update_steps')) &&
    Array.isArray(input.steps)
  ) {
    const entries = input.steps
      .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
      .map((s, idx) => ({
        id: typeof s.id === 'string' ? s.id : `step-${idx + 1}`,
        content: String(s.title ?? s.content ?? s.name ?? '').trim(),
        priority: normalizeTaskPriority(s.priority),
        status: normalizeTaskStatus(s.status),
      }))
      .filter((e) => e.content.length > 0);
    return entries.length > 0 ? entries : null;
  }

  // Claude / OpenCode / Gemini TodoWrite / write_todos / manage_todo_list
  const todoArr = Array.isArray(input.todos)
    ? input.todos
    : Array.isArray(input.todoList)
      ? input.todoList
      : Array.isArray(input.items) &&
          (shortName.includes('todo') || shortName.includes('task') || shortName.includes('plan'))
        ? input.items
        : null;
  if (
    todoArr &&
    (shortName.includes('todo') || shortName === 'write_todos' || shortName === 'manage_todo_list')
  ) {
    const entries = todoArr
      .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
      .map((t, idx) => ({
        id: typeof t.id === 'string' ? t.id : `todo-${idx + 1}`,
        content: String(t.content ?? t.title ?? t.task ?? t.subject ?? '').trim(),
        priority: normalizeTaskPriority(t.priority),
        status: normalizeTaskStatus(t.status),
        ...(typeof t.activeForm === 'string' && t.activeForm.trim()
          ? { activeForm: t.activeForm.trim() }
          : {}),
      }))
      .filter((e) => e.content.length > 0);
    return entries.length > 0 ? entries : null;
  }

  // Codex / generic update_plan: { plan: [{ step, status }] }
  if (
    (shortName === 'update_plan' || shortName.includes('update_plan')) &&
    Array.isArray(input.plan)
  ) {
    const entries = input.plan
      .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
      .map((p, idx) => ({
        id: typeof p.id === 'string' ? p.id : `plan-${idx + 1}`,
        content: String(p.step ?? p.content ?? p.title ?? '').trim(),
        priority: normalizeTaskPriority(p.priority),
        status: normalizeTaskStatus(p.status),
      }))
      .filter((e) => e.content.length > 0);
    return entries.length > 0 ? entries : null;
  }

  // Antigravity task_boundary: { TaskName, Mode, TaskStatus, TaskSummary }
  if (
    (shortName === 'task_boundary' || shortName.includes('task_boundary')) &&
    typeof input.TaskName === 'string' &&
    input.TaskName.trim()
  ) {
    const taskName = input.TaskName.trim();
    const taskStatusText = typeof input.TaskStatus === 'string' ? input.TaskStatus.trim() : '';
    const nextPlan: PlanEntryItem[] = currentPlan.map((item) =>
      item.status === 'in_progress' && item.content !== taskName
        ? { ...item, status: 'completed' }
        : { ...item }
    );
    const existingIdx = nextPlan.findIndex((item) => item.content === taskName);
    const updatedItem: PlanEntryItem = {
      id: `tb-${taskName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}`,
      content: taskName,
      priority: 'high',
      status: 'in_progress',
      ...(taskStatusText ? { activeForm: taskStatusText } : {}),
    };
    if (existingIdx >= 0) {
      nextPlan[existingIdx] = { ...nextPlan[existingIdx], ...updatedItem };
    } else {
      nextPlan.push(updatedItem);
    }
    return nextPlan;
  }

  return null;
}

function extractTasksFromMeta(meta: unknown): PlanEntryItem[] | null {
  if (!meta || typeof meta !== 'object') return null;
  const m = meta as Record<string, unknown>;
  const agy = m.antigravity && typeof m.antigravity === 'object'
    ? (m.antigravity as Record<string, unknown>)
    : null;
  const rawList = Array.isArray(m.tasks)
    ? m.tasks
    : Array.isArray(m.plan)
      ? m.plan
      : Array.isArray(agy?.tasks)
        ? agy.tasks
        : null;
  if (!rawList) return null;
  const entries = rawList
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item, idx) => ({
      id: typeof item.id === 'string' ? item.id : `meta-${idx + 1}`,
      content: String(item.content ?? item.title ?? item.name ?? '').trim(),
      priority: normalizeTaskPriority(item.priority),
      status: normalizeTaskStatus(item.status),
      ...(typeof item.activeForm === 'string' && item.activeForm.trim()
        ? { activeForm: item.activeForm.trim() }
        : {}),
    }))
    .filter((e) => e.content.length > 0);
  return entries.length > 0 ? entries : null;
}

function validateContainerSubpath(containerCwd: string, requestedCwd?: string | null): string {
  if (!requestedCwd || !requestedCwd.trim()) return containerCwd;
  const trimmed = requestedCwd.trim();
  const resolved = trimmed.startsWith('/') ? resolve(trimmed) : resolve(containerCwd, trimmed);
  if (resolved === containerCwd || resolved.startsWith(`${containerCwd}${sep}`)) {
    return resolved;
  }
  throw new Error(`Working directory escapes isolated workspace: ${requestedCwd}`);
}

export function chownRecursiveBestEffort(targetDir: string, uid: number, gid: number, dirMode?: number): void {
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

let sandboxNetworkReady = false;
async function ensureSandboxNetwork(
  signal?: AbortSignal,
  execDockerFn: (args: string[], timeout?: number, signal?: AbortSignal) => Promise<string> = execDocker
): Promise<string> {
  if (signal?.aborted) throw new SetupCancelledError();
  const netName = process.env.ENSEMBLE_SANDBOX_NETWORK || 'ensemble_sandbox';
  if (sandboxNetworkReady) return netName;
  try {
    await execDockerFn(['network', 'inspect', netName], 4000, signal);
    sandboxNetworkReady = true;
    return netName;
  } catch (err) {
    if (signal?.aborted || err instanceof SetupCancelledError) {
      throw new SetupCancelledError();
    }
    try {
      await execDockerFn(
        [
          'network',
          'create',
          '--driver',
          'bridge',
          '-o',
          'com.docker.network.bridge.enable_icc=false',
          netName,
        ],
        8000,
        signal
      );
      sandboxNetworkReady = true;
      return netName;
    } catch (createErr) {
      if (signal?.aborted || createErr instanceof SetupCancelledError) {
        throw new SetupCancelledError();
      }
      // Fallback if another worker created it concurrently
      try {
        await execDockerFn(['network', 'inspect', netName], 4000, signal);
        sandboxNetworkReady = true;
        return netName;
      } catch (inspectErr) {
        if (signal?.aborted || inspectErr instanceof SetupCancelledError) {
          throw new SetupCancelledError();
        }
        return process.env.ENSEMBLE_DOCKER_NETWORK || 'ensemble_default';
      }
    }
  }
}

class SetupCancelledError extends Error {
  constructor(message = 'Setup cancelled by user.') {
    super(message);
    this.name = 'SetupCancelledError';
  }
}

interface ActiveSetupContext {
  signal: AbortSignal;
  isCancelled: () => boolean;
  onContainerCreated?: (containerName: string) => void;
  onContainerStarted?: (containerName: string) => void;
  onContainerRemoved?: (containerName: string) => void;
}

interface ActivePromptRun {
  id: symbol;
  controller: AbortController;
  cancelled: boolean;
  inSetup: boolean;
  prevContainerStatus: ContainerLifecycleStatus;
  prevContainerName: string | null;
  containerCreatedByRun: string | null;
  containerStartedByRun: string | null;
}

function execDocker(args: string[], timeout = 15_000, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) {
    return Promise.reject(new SetupCancelledError());
  }
  return new Promise((resolvePromise, reject) => {
    execFile('docker', args, { encoding: 'utf8', timeout, signal }, (err, stdout, stderr) => {
      if (err) {
        const errObj = err as NodeJS.ErrnoException;
        if (signal?.aborted || errObj.name === 'AbortError' || errObj.code === 'ABORT_ERR') {
          reject(new SetupCancelledError());
          return;
        }
        reject(new Error(stderr?.trim() || err.message));
        return;
      }
      resolvePromise(stdout.trim());
    });
  });
}

function destroyChild(child: ChildProcessWithoutNullStreams): void {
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
      setTimeout(() => {
        try {
          if (child.exitCode === null) child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 400).unref();
    }
  } catch {
    // ignore
  }
}

const conversationContainerActivityMap = new Map<string, number>();
const conversationTerminalCountMap = new Map<string, number>();

export function recordConversationContainerActivity(conversationId: string, at = Date.now()): void {
  if (!conversationId) return;
  const prev = conversationContainerActivityMap.get(conversationId) ?? 0;
  if (at > prev) {
    conversationContainerActivityMap.set(conversationId, at);
  }
}

export function markConversationTerminalActive(conversationId: string, delta: 1 | -1): void {
  if (!conversationId) return;
  const next = Math.max(0, (conversationTerminalCountMap.get(conversationId) ?? 0) + delta);
  if (next === 0) {
    conversationTerminalCountMap.delete(conversationId);
  } else {
    conversationTerminalCountMap.set(conversationId, next);
  }
  recordConversationContainerActivity(conversationId);
}

type UserBroadcastFn = (userId: string, msg: WsServerMessage) => void;

type ScanOptions = { overwriteEdited?: boolean };

function resolveSessionMcpSelection(params: {
  conversationId: string;
  userId: string;
  userRole: UserRole;
  agent?: AgentConfig | null;
}) {
  const settings = getSiteSettings();
  const prevConv = getConversationInternal(params.conversationId);
  const allowBuiltInEnsembleMcp =
    !params.agent ||
    params.agent.enabledTools.ports ||
    params.agent.enabledTools.artifacts ||
    params.agent.enabledTools.web ||
    params.agent.enabledTools.browser ||
    settings.chatCollaborationEnabled;
  const includeEnsembleMcp = Boolean(settings.ensembleMcpEnabled && allowBuiltInEnsembleMcp);
  const includeDeviceMcp = Boolean(getDeviceControlSettings().enabled);
  const customMcpIds = resolveActiveCustomMcpServerIds({
    userId: params.userId,
    userRole: params.userRole,
    explicitAgentServerIds: params.agent?.enabledTools.mcpServerIds ?? null,
    explicitConversationServerIds: prevConv?.mcpServerIds ?? null,
  });
  const keyParts: string[] = [];
  if (includeEnsembleMcp) keyParts.push('__ensemble__');
  if (includeDeviceMcp) keyParts.push('__device__');
  keyParts.push(...[...customMcpIds].sort());
  return {
    prevConv,
    includeEnsembleMcp,
    includeDeviceMcp,
    customMcpIds,
    mcpServerKey: JSON.stringify(keyParts),
  };
}

export class AcpManager {
  private sessions = new Map<string, LiveAcpSession>();
  private broadcast: BroadcastFn;
  private userBroadcast: UserBroadcastFn | null;
  private ipcHandler: InternalIpcHandler | null;
  private reaperTimer: NodeJS.Timeout | null = null;
  private startupReaperTimer: NodeJS.Timeout | null = null;
  private reapInFlight: Promise<number> | null = null;
  private externalBusyChecker: ((conversationId: string) => boolean) | null = null;
  private activeProgress = new Map<string, ContainerProgress>();
  private activePromptRuns = new Set<string>();
  private activeRuns = new Map<string, ActivePromptRun>();
  private pendingContainerReconciliations = new Map<string, NodeJS.Timeout[]>();
  private containerLocks = new Map<string, { locked: boolean; waiters: Array<() => void> }>();
  private lastRunningState = new Map<string, boolean>();
  private commandProbesInFlight = new Map<string, Promise<AcpCommandInfo[]>>();
  private emptyCommandProbeTimestamps = new Map<string, number>();
  private verifiedUsernsContainers = new Set<string>();

  constructor(
    broadcast: BroadcastFn,
    ipcHandler: InternalIpcHandler | null = null,
    userBroadcast: UserBroadcastFn | null = null
  ) {
    this.broadcast = broadcast;
    this.ipcHandler = ipcHandler;
    this.userBroadcast = userBroadcast;
  }

  registerBusyChecker(fn: (conversationId: string) => boolean): void {
    this.externalBusyChecker = fn;
  }

  touchConversationActivity(conversationId: string, at = Date.now()): void {
    recordConversationContainerActivity(conversationId, at);
  }

  private isConversationBusy(conversationId: string): boolean {
    if (this.activePromptRuns.has(conversationId)) return true;
    const session = this.sessions.get(conversationId);
    if (session?.activeTurn) return true;
    if (session && session.pendingPermissions.size > 0) return true;
    if ((conversationTerminalCountMap.get(conversationId) ?? 0) > 0) return true;
    if (this.externalBusyChecker?.(conversationId)) return true;
    return false;
  }

  startReaper(): void {
    if (!this.startupReaperTimer) {
      this.startupReaperTimer = setTimeout(() => {
        this.startupReaperTimer = null;
        this.reapExpiredContainers().catch(() => {});
      }, 5_000);
      this.startupReaperTimer.unref();
    }
    if (this.reaperTimer) return;
    this.reaperTimer = setInterval(() => {
      this.reapExpiredContainers().catch(() => {});
    }, 60_000);
    this.reaperTimer.unref();
  }

  stopReaper(): void {
    if (this.startupReaperTimer) {
      clearTimeout(this.startupReaperTimer);
      this.startupReaperTimer = null;
    }
    if (this.reaperTimer) {
      clearInterval(this.reaperTimer);
      this.reaperTimer = null;
    }
    for (const timers of this.pendingContainerReconciliations.values()) {
      for (const timer of timers) clearTimeout(timer);
    }
    this.pendingContainerReconciliations.clear();
  }

  private createContainerLockRelease(
    conversationId: string,
    lock: { locked: boolean; waiters: Array<() => void> }
  ): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = lock.waiters.shift();
      if (next) {
        // Transfer ownership directly to the next waiter; lock stays held.
        next();
        return;
      }
      lock.locked = false;
      if (this.containerLocks.get(conversationId) === lock) {
        this.containerLocks.delete(conversationId);
      }
    };
  }

  /**
   * Non-blocking per-conversation container lifecycle lock. Used by destructive paths
   * (reconcile/reaper) so they skip rather than wait when setup/adoption is in flight.
   */
  private tryAcquireContainerLock(conversationId: string): (() => void) | null {
    if (!conversationId) return null;
    let lock = this.containerLocks.get(conversationId);
    if (!lock) {
      lock = { locked: false, waiters: [] };
      this.containerLocks.set(conversationId, lock);
    }
    if (lock.locked) return null;
    lock.locked = true;
    return this.createContainerLockRelease(conversationId, lock);
  }

  /**
   * Blocking per-conversation container lifecycle lock with AbortSignal support so a
   * cancelled setup never waits indefinitely behind an in-flight container operation.
   */
  private acquireContainerLock(
    conversationId: string,
    signal?: AbortSignal
  ): Promise<() => void> {
    if (signal?.aborted) return Promise.reject(new SetupCancelledError());
    const immediate = this.tryAcquireContainerLock(conversationId);
    if (immediate) return Promise.resolve(immediate);
    const lock = this.containerLocks.get(conversationId);
    if (!lock) {
      const retry = this.tryAcquireContainerLock(conversationId);
      return retry
        ? Promise.resolve(retry)
        : Promise.reject(new Error('Container lock unavailable'));
    }
    return new Promise<() => void>((resolvePromise, rejectPromise) => {
      const onAbort = () => {
        const idx = lock.waiters.indexOf(grant);
        if (idx >= 0) lock.waiters.splice(idx, 1);
        rejectPromise(new SetupCancelledError());
      };
      const grant = () => {
        signal?.removeEventListener('abort', onAbort);
        resolvePromise(this.createContainerLockRelease(conversationId, lock));
      };
      lock.waiters.push(grant);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  private clearContainerReconciliations(conversationId: string): void {
    const timers = this.pendingContainerReconciliations.get(conversationId);
    if (!timers) return;
    for (const timer of timers) clearTimeout(timer);
    this.pendingContainerReconciliations.delete(conversationId);
  }

  private shouldSkipReconcile(params: {
    conversationId: string;
    containerName: string;
    action: 'remove' | 'stop';
  }): boolean {
    if (this.activeRuns.has(params.conversationId) || this.sessions.has(params.conversationId)) {
      return true;
    }
    const conv = getConversationInternal(params.conversationId);
    if (params.action === 'remove' && conv?.containerName) {
      return true;
    }
    if (
      params.action === 'stop' &&
      (!conv ||
        conv.containerName !== params.containerName ||
        conv.containerStatus === 'provisioning' ||
        conv.containerStatus === 'starting' ||
        conv.containerStatus === 'initializing' ||
        conv.containerStatus === 'ready')
    ) {
      return true;
    }
    return false;
  }

  async reconcileAbortedContainer(params: {
    conversationId: string;
    userId: string;
    containerName: string;
    action: 'remove' | 'stop';
    execDockerFn?: (args: string[], timeout?: number, signal?: AbortSignal) => Promise<string>;
  }): Promise<'removed' | 'stopped' | 'missing' | 'skipped'> {
    if (!params.containerName.startsWith('ensemble-chat-')) return 'skipped';
    // Skip (never wait) if setup/reaper owns this conversation's container lifecycle lock.
    const release = this.tryAcquireContainerLock(params.conversationId);
    if (!release) return 'skipped';
    try {
      if (this.shouldSkipReconcile(params)) {
        return 'skipped';
      }
      const dockerFn = params.execDockerFn ?? execDocker;
      let running = '';
      let labelConvId = '';
      let labelUserId = '';
      try {
        const inspectOut = await dockerFn(
          [
            'inspect',
            '-f',
            '{{.State.Running}}\t{{index .Config.Labels "ensemble.conversation"}}\t{{index .Config.Labels "ensemble.user"}}',
            params.containerName,
          ],
          4000
        );
        [running = '', labelConvId = '', labelUserId = ''] = inspectOut.split('\t');
      } catch {
        return 'missing';
      }
      if (labelConvId !== params.conversationId || labelUserId !== params.userId) {
        return 'skipped';
      }
      // Re-check run/session AND DB state after async inspect so we never clobber a container
      // adopted by a concurrent prompt run or standalone ensureChatContainer() call.
      if (this.shouldSkipReconcile(params)) {
        return 'skipped';
      }
      if (params.action === 'remove') {
        this.verifiedUsernsContainers.delete(params.containerName);
        try {
          await dockerFn(['rm', '-f', params.containerName], 10_000);
          return 'removed';
        } catch {
          return 'missing';
        }
      }
      if (running !== 'true') return 'missing';
      try {
        await dockerFn(['stop', '-t', '3', params.containerName], 10_000);
        return 'stopped';
      } catch {
        return 'missing';
      }
    } finally {
      release();
    }
  }

  private scheduleAbortedContainerReconciliation(params: {
    conversationId: string;
    userId: string;
    containerName: string;
    action: 'remove' | 'stop';
    delaysMs?: number[];
  }): void {
    this.clearContainerReconciliations(params.conversationId);
    const delays = params.delaysMs ?? [750, 2500];
    const timers: NodeJS.Timeout[] = [];
    for (const delay of delays) {
      const timer = setTimeout(() => {
        const list = this.pendingContainerReconciliations.get(params.conversationId);
        if (list) {
          const next = list.filter((t) => t !== timer);
          if (next.length > 0) this.pendingContainerReconciliations.set(params.conversationId, next);
          else this.pendingContainerReconciliations.delete(params.conversationId);
        }
        if (this.activeRuns.has(params.conversationId) || this.sessions.has(params.conversationId)) {
          this.clearContainerReconciliations(params.conversationId);
          return;
        }
        if (!isDockerAvailable()) return;
        void this.reconcileAbortedContainer({
          conversationId: params.conversationId,
          userId: params.userId,
          containerName: params.containerName,
          action: params.action,
        }).then((outcome) => {
          if (outcome === 'removed' || outcome === 'skipped') {
            this.clearContainerReconciliations(params.conversationId);
          }
        }).catch(() => {});
      }, delay);
      timer.unref?.();
      timers.push(timer);
    }
    this.pendingContainerReconciliations.set(params.conversationId, timers);
  }

  getRuntimeState(conversationId: string): SessionRuntimeState | null {
    const progress = this.activeProgress.get(conversationId) ?? null;
    const session = this.sessions.get(conversationId);
    if (session) {
      return { ...session.state, progress };
    }
    if (progress) {
      return {
        conversationId,
        status: 'connecting',
        containerStatus: 'starting',
        progress,
      };
    }
    return null;
  }

  isConversationRunning(conversationId: string): boolean {
    if (this.activePromptRuns.has(conversationId)) return true;
    const session = this.sessions.get(conversationId);
    if (!session) return false;
    if (session.activeTurn) return true;
    return session.state.status === 'connecting' || session.state.status === 'streaming';
  }

  listRunningConversationIdsForUser(userId: string): string[] {
    const ids = new Set<string>();
    for (const [convId, session] of this.sessions.entries()) {
      if (session.userId === userId && this.isConversationRunning(convId)) {
        ids.add(convId);
      }
    }
    for (const convId of this.activePromptRuns) {
      const conv = getConversationInternal(convId);
      if (conv?.userId === userId && this.isConversationRunning(convId)) {
        ids.add(convId);
      }
    }
    return Array.from(ids);
  }

  getActiveTurnMessage(conversationId: string): ChatMessage | null {
    const turn = this.sessions.get(conversationId)?.activeTurn;
    if (!turn) return null;
    return {
      ...(JSON.parse(JSON.stringify(turn.message)) as ChatMessage),
      isStreaming: true,
    };
  }

  private syncRunningStatus(conversationId: string, userId?: string): void {
    const running = this.isConversationRunning(conversationId);
    if (this.lastRunningState.get(conversationId) === running) return;
    this.lastRunningState.set(conversationId, running);
    const uid =
      userId ??
      this.sessions.get(conversationId)?.userId ??
      getConversationInternal(conversationId)?.userId;
    if (uid && this.userBroadcast) {
      this.userBroadcast(uid, {
        type: 'conversation_running',
        conversationId,
        running,
      });
    }
  }

  private scheduleTurnSave(turn: ActiveTurn, immediate = false): void {
    if (immediate) {
      if (turn.saveTimer) {
        clearTimeout(turn.saveTimer);
        turn.saveTimer = null;
      }
      saveMessage(turn.message);
      return;
    }
    if (turn.saveTimer) return;
    turn.saveTimer = setTimeout(() => {
      turn.saveTimer = null;
      saveMessage(turn.message);
    }, 300);
    turn.saveTimer.unref();
  }

  private emitProgress(conversationId: string, progress: ContainerProgress): void {
    if (progress.step === 'ready' || progress.step === 'stopped' || progress.step === 'error') {
      this.activeProgress.delete(conversationId);
    } else {
      this.activeProgress.set(conversationId, progress);
    }
    const session = this.sessions.get(conversationId);
    if (session) {
      session.state = {
        ...session.state,
        progress:
          progress.step === 'ready' || progress.step === 'stopped' || progress.step === 'error'
            ? null
            : progress,
      };
    }
    this.broadcast(conversationId, {
      type: 'container_progress',
      conversationId,
      progress,
    });
  }

  private emitState(session: LiveAcpSession): void {
    this.broadcast(session.conversationId, {
      type: 'session_state',
      state: session.state,
    });
    this.syncRunningStatus(session.conversationId, session.userId);
  }

  private addTrace(
    session: LiveAcpSession,
    direction: AcpTraceEntry['direction'],
    method: string,
    summary: string,
    payload?: unknown
  ): void {
    if (!session.activeTurn) return;
    const entry: AcpTraceEntry = {
      timestamp: Date.now(),
      direction,
      method,
      summary,
      payload,
    };
    const list = session.activeTurn.message.trace ?? [];
    if (list.length < 150) {
      list.push(entry);
      session.activeTurn.message.trace = list;
      this.broadcast(session.conversationId, {
        type: 'acp_trace',
        conversationId: session.conversationId,
        messageId: session.activeTurn.messageId,
        entry,
      });
    }
  }

  listManagedContainers(): ManagedContainerInfo[] {
    if (!isDockerAvailable()) return [];
    try {
      const out = execFileSync(
        'docker',
        [
          'ps',
          '-a',
          '--filter',
          'label=ensemble.managed=true',
          '--format',
          '{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Label "ensemble.conversation"}}\t{{.Label "ensemble.user"}}\t{{.Label "ensemble.provider"}}\t{{.CreatedAt}}',
        ],
        { encoding: 'utf8', timeout: 5000 }
      ).trim();
      if (!out) return [];
      return out.split('\n').map((line) => {
        const [
          name = '',
          image = '',
          status = '',
          conversationId = '',
          userId = '',
          providerId = '',
          createdAt = '',
        ] = line.split('\t');
        const conv = conversationId ? getConversationInternal(conversationId) : null;
        return {
          name,
          image,
          status,
          conversationId,
          userId,
          providerId,
          removeAfterAt: conv?.removeAfterAt ?? null,
          createdAt,
        };
      });
    } catch {
      return [];
    }
  }

  async stopContainerByName(containerName: string): Promise<boolean> {
    if (!containerName.startsWith('ensemble-chat-')) return false;
    try {
      await execDocker(['stop', '-t', '3', containerName], 10_000);
      return true;
    } catch {
      return false;
    }
  }

  private async ensureVerifiedUsernsSandbox(
    containerName: string,
    useHardenedSessionImage: boolean,
    forceRecheck = false,
    signal?: AbortSignal,
    execDockerFn: (args: string[], timeout?: number, signal?: AbortSignal) => Promise<string> = execDocker
  ): Promise<void> {
    if (signal?.aborted) throw new SetupCancelledError();
    if (!forceRecheck && this.verifiedUsernsContainers.has(containerName)) return;
    try {
      if (useHardenedSessionImage) {
        await verifyUsernsSandboxInContainer(containerName, execDockerFn, signal);
      } else {
        await verifyFirmwareMaskedInContainer(containerName, execDockerFn, signal);
      }
      this.verifiedUsernsContainers.add(containerName);
    } catch (err) {
      if (signal?.aborted || err instanceof SetupCancelledError) {
        throw new SetupCancelledError();
      }
      await this.removeContainerByName(containerName, execDockerFn).catch(() => {});
      throw err;
    }
  }

  async removeContainerByName(
    containerName: string,
    execDockerFn: (args: string[], timeout?: number, signal?: AbortSignal) => Promise<string> = execDocker
  ): Promise<boolean> {
    if (!containerName.startsWith('ensemble-chat-')) return false;
    this.verifiedUsernsContainers.delete(containerName);
    try {
      await execDockerFn(['rm', '-f', containerName], 10_000);
      log('info', 'container', 'Container removed', { containerName });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Stops and removes an existing relaxed (AppArmor-unconfined) Antigravity container and ends
   * its live session. Caller must hold the per-conversation container lifecycle lock.
   */
  private async removeRelaxedAntigravityContainerLocked(params: {
    conversationId: string;
    userId?: string;
    containerName: string;
    dockerFn: (args: string[], timeout?: number, signal?: AbortSignal) => Promise<string>;
    signal?: AbortSignal;
    setupCtx?: ActiveSetupContext;
    closeSessionOnInspectError?: boolean;
  }): Promise<{ removed: boolean; failure?: string }> {
    if (!params.containerName.startsWith('ensemble-chat-')) return { removed: false };
    const errorMessage = (err: unknown): string =>
      err instanceof Error ? err.message : String(err);
    let stateStr = '';
    let secLabel = '';
    try {
      const inspectOut = await params.dockerFn(
        [
          'inspect',
          '-f',
          '{{.State.Running}}\t{{index .Config.Labels "ensemble.sec_v2"}}\t{{index .Config.Labels "ensemble.account"}}',
          params.containerName,
        ],
        4000,
        params.signal
      );
      const [running = '', sec = ''] = inspectOut.split('\t');
      stateStr = running;
      secLabel = sec;
    } catch (err) {
      if (params.signal?.aborted || err instanceof SetupCancelledError) {
        throw new SetupCancelledError();
      }
      const msg = errorMessage(err);
      if (/no such container|no such object|not found/i.test(msg)) {
        return { removed: false };
      }
      if (params.closeSessionOnInspectError) {
        await this.closeActiveAcpProcess(params.conversationId);
        await closeConversationSocketServer(params.conversationId);
      }
      return { removed: false, failure: `inspect failed: ${msg}` };
    }
    if (!stateStr) return { removed: false };
    if (secLabel !== 'v3-userns-aa-unconfined') return { removed: false };

    this.clearContainerReconciliations(params.conversationId);
    await this.closeActiveAcpProcess(params.conversationId);
    await closeConversationSocketServer(params.conversationId);
    let stopError: string | null = null;
    if (stateStr === 'true') {
      try {
        await params.dockerFn(['stop', '-t', '3', params.containerName], 10_000, params.signal);
      } catch (err) {
        if (params.signal?.aborted || err instanceof SetupCancelledError) {
          throw new SetupCancelledError();
        }
        stopError = errorMessage(err);
      }
    }
    try {
      await params.dockerFn(['rm', '-f', params.containerName], 10_000);
    } catch (err) {
      if (params.signal?.aborted || err instanceof SetupCancelledError) {
        throw new SetupCancelledError();
      }
      const removeMessage = errorMessage(err);
      return {
        removed: false,
        failure: stopError
          ? `stop failed: ${stopError}; remove failed: ${removeMessage}`
          : `remove failed: ${removeMessage}`,
      };
    }
    this.verifiedUsernsContainers.delete(params.containerName);

    const conv = getConversationInternal(params.conversationId);
    const ownerId = conv?.userId ?? params.userId;
    if (ownerId) {
      const updated = updateConversation(params.conversationId, ownerId, {
        containerName: null,
        containerStatus: 'none',
        endedAt: Date.now(),
        removeAfterAt: null,
      });
      if (updated) {
        this.broadcast(params.conversationId, { type: 'conversation_updated', conversation: updated });
      }
    }
    this.broadcast(params.conversationId, {
      type: 'session_state',
      state: {
        conversationId: params.conversationId,
        status: 'stopped',
        containerStatus: 'none',
        containerName: null,
      },
    });
    params.setupCtx?.onContainerRemoved?.(params.containerName);
    return { removed: true };
  }

  /**
   * Immediately stops/removes running Antigravity containers created with AppArmor relaxation
   * when an admin disables allowAntigravityAppArmorUnconfined. Uses the per-conversation
   * container lifecycle lock so it never races an in-flight setup/reaper operation.
   * Docker/enforcement errors are reported in `failed` rather than silently ignored.
   */
  async enforceAntigravityAppArmorContainers(options?: {
    execDockerFn?: (args: string[], timeout?: number, signal?: AbortSignal) => Promise<string>;
    hostAppArmorEnabled?: boolean;
  }): Promise<AntigravityAppArmorEnforcementResult> {
    const result: AntigravityAppArmorEnforcementResult = { removed: [], failed: [] };
    if (getSiteSettings().allowAntigravityAppArmorUnconfined) return result;
    if (!options?.execDockerFn && process.env.ENSEMBLE_DISABLE_DOCKER === '1') return result;
    const dockerFn = options?.execDockerFn ?? execDocker;
    const appArmorHost = options?.hostAppArmorEnabled ?? detectContainerAppArmorEnabled();
    const errorMessage = (err: unknown): string =>
      err instanceof Error ? err.message : String(err);
    const candidates = new Map<
      string,
      {
        containerName: string;
        conversationId: string;
        userId: string;
        closeSessionOnInspectError: boolean;
      }
    >();

    const dockerAvailable = Boolean(options?.execDockerFn) || isDockerAvailable();
    if (!dockerAvailable) {
      result.failed.push({
        target: 'docker',
        error: 'Docker is unavailable; relaxed Antigravity containers could not be inspected or removed.',
      });
    } else {
      try {
        const out = await dockerFn(
          [
            'ps',
            '-a',
            '--filter',
            'label=ensemble.managed=true',
            '--filter',
            'label=ensemble.sec_v2=v3-userns-aa-unconfined',
            '--format',
            '{{.Names}}\t{{.Label "ensemble.conversation"}}\t{{.Label "ensemble.user"}}',
          ],
          5000
        );
        for (const line of out.split('\n')) {
          if (!line.trim()) continue;
          const [containerName = '', labelConvId = '', labelUserId = ''] = line.split('\t');
          if (!containerName.startsWith('ensemble-chat-')) continue;
          let conversationId = labelConvId;
          let userId = labelUserId;
          if (!conversationId) {
            const conv = getConversationByContainerName(containerName);
            if (conv) {
              conversationId = conv.id;
              userId = conv.userId;
            }
          }
          if (!conversationId) continue;
          candidates.set(containerName, {
            containerName,
            conversationId,
            userId,
            closeSessionOnInspectError: true,
          });
        }
      } catch (err) {
        // Docker ps failure is reported, but still tear down known live Antigravity sessions below.
        result.failed.push({ target: 'docker ps', error: errorMessage(err) });
      }
    }

    for (const [conversationId, session] of this.sessions) {
      if (!session.dockerMode) continue;
      const provider = getProvider(session.providerId);
      if (!provider || !providerRequiresUsernsSandbox(provider)) continue;
      const conv = getConversationInternal(conversationId);
      const containerName = conv?.containerName;
      if (!containerName || !containerName.startsWith('ensemble-chat-')) continue;
      if (!candidates.has(containerName)) {
        candidates.set(containerName, {
          containerName,
          conversationId,
          userId: session.userId,
          closeSessionOnInspectError: appArmorHost,
        });
      }
    }

    for (const candidate of candidates.values()) {
      let release: (() => void) | null = null;
      try {
        release = await this.acquireContainerLock(candidate.conversationId);
        if (getSiteSettings().allowAntigravityAppArmorUnconfined) continue;
        const removal = await this.removeRelaxedAntigravityContainerLocked({
          conversationId: candidate.conversationId,
          userId: candidate.userId,
          containerName: candidate.containerName,
          dockerFn,
          closeSessionOnInspectError: candidate.closeSessionOnInspectError,
        });
        if (removal.removed) {
          result.removed.push(candidate.containerName);
        } else if (removal.failure) {
          result.failed.push({ target: candidate.containerName, error: removal.failure });
        }
      } catch (err) {
        result.failed.push({ target: candidate.containerName, error: errorMessage(err) });
      } finally {
        release?.();
      }
    }
    return result;
  }

  async reapExpiredContainers(
    nowOverride?: number,
    execDockerFn?: (args: string[], timeout?: number, signal?: AbortSignal) => Promise<string>
  ): Promise<number> {
    if (this.reapInFlight) return this.reapInFlight;
    const run = this.performReapExpiredContainers(nowOverride, execDockerFn).finally(() => {
      if (this.reapInFlight === run) {
        this.reapInFlight = null;
      }
    });
    this.reapInFlight = run;
    return run;
  }

  private async reapStragglerContainerIfUnownedLocked(params: {
    containerName: string;
    labelConvId: string;
    labelUserId: string;
    execDockerFn?: (args: string[], timeout?: number, signal?: AbortSignal) => Promise<string>;
  }): Promise<boolean> {
    if (!params.containerName.startsWith('ensemble-chat-') || !params.labelConvId) return false;
    const conv = getConversationInternal(params.labelConvId);
    if (!conv) return false;
    if (params.labelUserId !== conv.userId) return false;
    if (conv.containerStatus !== 'none' || conv.containerName) return false;
    if (
      this.isConversationBusy(conv.id) ||
      this.activeRuns.has(conv.id) ||
      this.sessions.has(conv.id)
    ) {
      return false;
    }
    const dockerFn = params.execDockerFn ?? execDocker;
    this.verifiedUsernsContainers.delete(params.containerName);
    try {
      await dockerFn(['rm', '-f', params.containerName], 10_000);
      return true;
    } catch {
      return false;
    }
  }

  async reapStragglerContainerIfUnowned(params: {
    containerName: string;
    labelConvId: string;
    labelUserId: string;
    execDockerFn?: (args: string[], timeout?: number, signal?: AbortSignal) => Promise<string>;
  }): Promise<boolean> {
    if (!params.containerName.startsWith('ensemble-chat-') || !params.labelConvId) return false;
    const conv = getConversationInternal(params.labelConvId);
    if (!conv) return false;
    if (params.labelUserId !== conv.userId) return false;
    // Skip (never wait) if setup/adoption holds the container lifecycle lock for this chat.
    const release = this.tryAcquireContainerLock(conv.id);
    if (!release) return false;
    try {
      return await this.reapStragglerContainerIfUnownedLocked(params);
    } finally {
      release();
    }
  }

  private async performReapExpiredContainers(
    nowOverride?: number,
    execDockerFn?: (args: string[], timeout?: number, signal?: AbortSignal) => Promise<string>
  ): Promise<number> {
    pruneExpiredPortForwards();
    const now = nowOverride ?? Date.now();
    const settings = getSiteSettings();
    const idleTimeoutMinutes = Math.max(0, Number(settings.containerIdleTimeoutMinutes ?? 30));
    const idleCutoffMs = idleTimeoutMinutes * 60_000;
    const retentionMs = Math.max(0, Number(settings.containerRetentionHours ?? 6)) * 3_600_000;
    const inactiveDataDays = Math.max(0, Number(settings.inactiveChatDataRetentionDays ?? 0));
    const inactiveDeleteDays = Math.max(0, Number(settings.inactiveChatDeleteAfterDays ?? 0));
    const dockerOk = Boolean(execDockerFn) || isDockerAvailable();
    const dockerFn = execDockerFn ?? execDocker;

    let affected = 0;
    if (!settings.allowAntigravityAppArmorUnconfined) {
      try {
        const enforcement = await this.enforceAntigravityAppArmorContainers({ execDockerFn });
        affected += enforcement.removed.length;
        if (enforcement.failed.length > 0) {
          console.warn(
            '[reaper] Antigravity AppArmor enforcement partial failure:',
            JSON.stringify(enforcement.failed)
          );
        }
      } catch (err) {
        console.warn(
          '[reaper] Antigravity AppArmor enforcement failed:',
          err instanceof Error ? err.message : String(err)
        );
      }
    }
    const seenConvIds = new Set<string>();

    if (dockerOk) {
      try {
        const psOut = await dockerFn(
          [
            'ps',
            '-a',
            '--filter',
            'label=ensemble.managed=true',
            '--format',
            '{{.Names}}\t{{.State}}\t{{.Label "ensemble.conversation"}}\t{{.Label "ensemble.user"}}',
          ],
          8_000
        );
        const lines = psOut
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean);

        for (const line of lines) {
          const [name = '', state = '', labelConvId = '', labelUserId = ''] = line.split('\t');
          if (!name.startsWith('ensemble-chat-')) continue;
          const conv =
            (labelConvId ? getConversationInternal(labelConvId) : null) ||
            getConversationByContainerName(name);

          if (!conv) {
            // Orphan container whose conversation no longer exists in SQLite
            await this.removeContainerByName(name, dockerFn);
            if (labelConvId) {
              await closeConversationSocketServer(labelConvId).catch(() => {});
              removeConversationSocketDir(labelConvId);
            }
            affected++;
            continue;
          }

          seenConvIds.add(conv.id);
          // Never interleave reaper cleanup with an in-flight setup/adoption for this chat;
          // skip it and retry on the next reap pass.
          const release = this.tryAcquireContainerLock(conv.id);
          if (!release) continue;
          try {
            const currentConv = getConversationInternal(conv.id) ?? conv;
            if (state === 'running') {
              if (currentConv.containerStatus === 'none') {
                // Remove straggler containers created asynchronously after an aborted setup instead
                // of re-adopting them as 'ready', while preserving strict label/owner/activity checks.
                if (
                  await this.reapStragglerContainerIfUnownedLocked({
                    containerName: name,
                    labelConvId,
                    labelUserId,
                    execDockerFn: dockerFn,
                  })
                ) {
                  affected++;
                }
                continue;
              }
              if (this.isConversationBusy(currentConv.id)) {
                this.touchConversationActivity(currentConv.id, now);
                continue;
              }
              if (idleTimeoutMinutes > 0) {
                const lastActive = Math.max(
                  conversationContainerActivityMap.get(currentConv.id) ?? 0,
                  currentConv.updatedAt ?? 0
                );
                if (now - lastActive >= idleCutoffMs) {
                  await this.endChatSession(currentConv.id, currentConv.userId);
                  affected++;
                  continue;
                }
              }
              if (
                currentConv.containerStatus !== 'ready' &&
                currentConv.containerStatus !== 'starting' &&
                currentConv.containerStatus !== 'provisioning'
              ) {
                updateConversation(currentConv.id, currentConv.userId, {
                  containerName: name,
                  containerStatus: 'ready',
                  endedAt: null,
                  removeAfterAt: null,
                });
              }
            } else {
              // Container is already exited/created/stopped in Docker
              if (currentConv.containerStatus === 'none') {
                await this.removeContainerByName(name, dockerFn);
                affected++;
              } else {
                const stoppedAt =
                  currentConv.endedAt ??
                  (currentConv.removeAfterAt && retentionMs > 0
                    ? currentConv.removeAfterAt - retentionMs
                    : null) ??
                  currentConv.updatedAt ??
                  now;
                const dueAt =
                  currentConv.removeAfterAt !== null && currentConv.removeAfterAt !== undefined
                    ? currentConv.removeAfterAt
                    : stoppedAt + retentionMs;
                if (now >= dueAt || now - stoppedAt >= retentionMs) {
                  await this.removeContainerByName(name, dockerFn);
                  updateConversation(currentConv.id, currentConv.userId, {
                    containerName: null,
                    containerStatus: 'none',
                    removeAfterAt: null,
                  });
                  affected++;
                } else if (
                  currentConv.containerStatus !== 'stopped' ||
                  currentConv.removeAfterAt === null ||
                  currentConv.removeAfterAt === undefined
                ) {
                  updateConversation(currentConv.id, currentConv.userId, {
                    containerName: name,
                    containerStatus: 'stopped',
                    endedAt: stoppedAt,
                    removeAfterAt: dueAt,
                  });
                }
              }
            }
          } finally {
            release();
          }
        }
      } catch {
        // Ignore transient Docker ps failures and continue with DB sweep below
      }
    }

    for (const conv of listActiveContainerConversations()) {
      if (seenConvIds.has(conv.id)) continue;
      const release = this.tryAcquireContainerLock(conv.id);
      if (!release) continue;
      try {
        const currentConv = getConversationInternal(conv.id);
        if (!currentConv) continue;
        if (!dockerOk) {
          if (this.isConversationBusy(currentConv.id)) continue;
          if (idleTimeoutMinutes > 0) {
            const lastActive = Math.max(
              conversationContainerActivityMap.get(currentConv.id) ?? 0,
              currentConv.updatedAt ?? 0
            );
            if (now - lastActive >= idleCutoffMs) {
              await this.endChatSession(currentConv.id, currentConv.userId);
              affected++;
            }
          }
        } else {
          // Docker is available yet the container no longer exists on the daemon
          updateConversation(currentConv.id, currentConv.userId, {
            containerName: null,
            containerStatus: 'none',
            removeAfterAt: null,
          });
        }
      } finally {
        release();
      }
    }

    // Check DB-tracked stopped containers whose retention TTL has expired
    const due = listStoppedContainersDueForRemoval(now);
    for (const conv of due) {
      if (!conv.containerName) continue;
      const release = this.tryAcquireContainerLock(conv.id);
      if (!release) continue;
      try {
        const currentConv = getConversationInternal(conv.id);
        if (!currentConv?.containerName) continue;
        if (dockerOk) {
          await this.removeContainerByName(currentConv.containerName, dockerFn);
        }
        updateConversation(currentConv.id, currentConv.userId, {
          containerName: null,
          containerStatus: 'none',
          removeAfterAt: null,
        });
        affected++;
      } finally {
        release();
      }
    }

    // Remove inactive chat containers & workspace data when configured (keeps chat messages intact)
    if (inactiveDataDays > 0) {
      const dataCutoffMs = now - inactiveDataDays * 86_400_000;
      for (const conv of listInactiveConversations(dataCutoffMs)) {
        if (this.isConversationBusy(conv.id)) continue;
        const release = this.tryAcquireContainerLock(conv.id);
        if (!release) continue;
        try {
          const currentConv = getConversationInternal(conv.id);
          if (!currentConv) continue;
          const lastAccessed = currentConv.lastAccessedAt ?? currentConv.updatedAt;
          if (lastAccessed > dataCutoffMs) continue;
          let cleaned = false;
          if (currentConv.containerName) {
            if (dockerOk) {
              await this.removeContainerByName(currentConv.containerName, dockerFn);
            }
            updateConversation(currentConv.id, currentConv.userId, {
              containerName: null,
              containerStatus: 'none',
              removeAfterAt: null,
            });
            cleaned = true;
          }
          const wsDir = getUserWorkspaceDir(currentConv.userId, currentConv.id);
          if (existsSync(wsDir)) {
            rmSync(wsDir, { recursive: true, force: true });
            cleaned = true;
          }
          if (cleaned) affected++;
        } finally {
          release();
        }
      }
    }

    // Permanently delete inactive unpinned chats (containers, workspaces, messages, artifacts)
    if (inactiveDeleteDays > 0) {
      const deleteCutoffMs = now - inactiveDeleteDays * 86_400_000;
      for (const conv of listInactiveConversations(deleteCutoffMs, { skipPinned: true })) {
        if (this.isConversationBusy(conv.id)) continue;
        const release = this.tryAcquireContainerLock(conv.id);
        if (!release) continue;
        try {
          const currentConv = getConversationInternal(conv.id);
          if (!currentConv || currentConv.pinned) continue;
          const lastAccessed = currentConv.lastAccessedAt ?? currentConv.updatedAt;
          if (lastAccessed > deleteCutoffMs) continue;
          await this.closeActiveAcpProcess(currentConv.id);
          await closeConversationSocketServer(currentConv.id).catch(() => {});
          if (currentConv.containerName && dockerOk) {
            await this.removeContainerByName(currentConv.containerName, dockerFn);
          }
          removeConversationSocketDir(currentConv.id);
          const wsDir = getUserWorkspaceDir(currentConv.userId, currentConv.id);
          if (existsSync(wsDir)) {
            rmSync(wsDir, { recursive: true, force: true });
          }
          deleteUserConversation(currentConv.id, currentConv.userId);
          affected++;
        } finally {
          release();
        }
      }
    }
    return affected;
  }

  /**
   * Ensures a per-chat isolated Docker container exists and is running, with ZERO host access.
   * Workspace persists across sessions under data/workspaces/<userId>/<conversationId>.
   */
  async ensureChatContainer(params: {
    conversationId: string;
    userId: string;
    provider: ProviderConfig;
    account: ProviderAccount | null;
    standalone?: boolean;
    setupContext?: ActiveSetupContext;
    execDockerFn?: (args: string[], timeout?: number, signal?: AbortSignal) => Promise<string>;
    containerRuntime?: ContainerRuntime;
    hostAppArmorEnabled?: boolean;
  }): Promise<{ containerName: string | null; workspaceHostDir: string; containerCwd: string; dockerMode: boolean }> {
    const setupCtx = params.setupContext;
    const signal = setupCtx?.signal;
    this.clearContainerReconciliations(params.conversationId);
    if (setupCtx?.isCancelled() || signal?.aborted) throw new SetupCancelledError();
    // Serialize setup/adoption per conversation so reaper/reconciliation never interleaves.
    const release = await this.acquireContainerLock(params.conversationId, signal);
    try {
      if (setupCtx?.isCancelled() || signal?.aborted) throw new SetupCancelledError();
      return await this.ensureChatContainerLocked(params);
    } finally {
      release();
    }
  }

  private async ensureChatContainerLocked(params: {
    conversationId: string;
    userId: string;
    provider: ProviderConfig;
    account: ProviderAccount | null;
    standalone?: boolean;
    setupContext?: ActiveSetupContext;
    execDockerFn?: (args: string[], timeout?: number, signal?: AbortSignal) => Promise<string>;
    containerRuntime?: ContainerRuntime;
    hostAppArmorEnabled?: boolean;
  }): Promise<{ containerName: string | null; workspaceHostDir: string; containerCwd: string; dockerMode: boolean }> {
    const setupCtx = params.setupContext;
    const signal = setupCtx?.signal;
    const dockerFn = params.execDockerFn ?? execDocker;
    const isCancelled = () => Boolean(setupCtx?.isCancelled() || signal?.aborted);
    const assertNotCancelled = () => {
      if (isCancelled()) throw new SetupCancelledError();
    };

    assertNotCancelled();
    const workspaceHostDir = getUserWorkspaceDir(params.userId, params.conversationId);
    this.touchConversationActivity(params.conversationId);
    const dockerOk = Boolean(params.execDockerFn) || isDockerAvailable();

    if (!dockerOk) {
      assertNotCancelled();
      if (!params.standalone) {
        this.emitProgress(params.conversationId, {
          step: 'workspace',
          progress: 40,
          label: 'Preparing isolated workspace...',
        });
      }
      return {
        containerName: null,
        workspaceHostDir,
        containerCwd: workspaceHostDir,
        dockerMode: false,
      };
    }

    const containerCwd = '/workspace';
    const settings = getSiteSettings();
    const safeConv = params.conversationId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
    const conv = getConversationInternal(params.conversationId);
    const containerName = conv?.containerName || `ensemble-chat-${safeConv}`;
    const image = params.provider.containerImage || settings.defaultContainerImage || DEFAULT_SESSION_IMAGE;
    const memory = params.provider.containerMemory || settings.defaultContainerMemory || '512m';
    const cpus = params.provider.containerCpus || settings.defaultContainerCpus || '1';
    const accountLabel = params.account?.authSubdir || 'none';
    const useHardenedSessionImage = isHardenedEnsembleSessionImage(image);
    const usernsSandbox = providerRequiresUsernsSandbox(params.provider);
    const containerRuntime = params.containerRuntime ?? detectContainerRuntime();
    const appArmorState = evaluateUsernsSandboxAppArmor({
      usernsSandbox,
      containerRuntime,
      hostAppArmorEnabled: params.hostAppArmorEnabled,
      allowAppArmorUnconfined: settings.allowAntigravityAppArmorUnconfined,
    });
    if (appArmorState.blockedBySetting) {
      // Setting is off on an AppArmor Docker host: tear down any existing relaxed container
      // (and its live session) before failing closed so it cannot keep running unconfined.
      const removal = await this.removeRelaxedAntigravityContainerLocked({
        conversationId: params.conversationId,
        userId: params.userId,
        containerName,
        dockerFn,
        signal,
        setupCtx,
        closeSessionOnInspectError: true,
      });
      if (removal.failure) {
        console.warn(
          `[acp] Failed to remove relaxed Antigravity container ${containerName}: ${removal.failure}`
        );
      }
      assertNotCancelled();
      throw createUsernsSandboxAppArmorDisabledError();
    }
    const expectedSecLabel = getContainerSecurityLabel(usernsSandbox, appArmorState.relaxAppArmor);
    const sandboxNetwork = await ensureSandboxNetwork(signal, dockerFn);
    assertNotCancelled();

    // Ensure workspace is owned by sandbox user (10002:10002) with group write so acp (10001:10002) can collaborate
    chownRecursiveBestEffort(workspaceHostDir, SANDBOX_UID, SANDBOX_GID, 0o775);

    // Ensure per-conversation Unix socket IPC server is listening before container starts/resumes
    const sockDir = this.ipcHandler
      ? await ensureConversationSocketServer(params.conversationId, params.userId, this.ipcHandler)
      : null;
    assertNotCancelled();

    // Inspect existing container BEFORE emitting mounting progress so already-running containers never get stuck
    let stateStr = '';
    let secLabel = '';
    let prevAccountLabel = '';
    let prevProviderLabel = '';
    try {
      const inspectOut = await dockerFn(
        [
          'inspect',
          '-f',
          '{{.State.Running}}\t{{index .Config.Labels "ensemble.sec_v2"}}\t{{index .Config.Labels "ensemble.account"}}\t{{index .Config.Labels "ensemble.provider"}}',
          containerName,
        ],
        4000,
        signal
      );
      const [running = '', sec = '', acc = '', prov = ''] = inspectOut.split('\t');
      stateStr = running;
      secLabel = sec;
      prevAccountLabel = acc;
      prevProviderLabel = prov;
    } catch (err) {
      if (isCancelled() || err instanceof SetupCancelledError) {
        throw new SetupCancelledError();
      }
      stateStr = '';
    }
    assertNotCancelled();

    if (
      stateStr &&
      (secLabel !== expectedSecLabel ||
        (prevProviderLabel && prevProviderLabel !== params.provider.id) ||
        (accountLabel !== 'none' && prevAccountLabel !== accountLabel))
    ) {
      await this.removeContainerByName(containerName, dockerFn);
      updateConversation(params.conversationId, params.userId, {
        containerName: null,
        containerStatus: 'none',
      });
      setupCtx?.onContainerRemoved?.(containerName);
      stateStr = '';
    }
    assertNotCancelled();

    const verifyContainerSocketMount = async (): Promise<boolean> => {
      if (!sockDir) return true;
      try {
        await dockerFn(['exec', containerName, 'test', '-S', `${CONTAINER_IPC_DIR}/gateway.sock`], 4000, signal);
        return true;
      } catch (err) {
        if (isCancelled() || err instanceof SetupCancelledError) {
          throw new SetupCancelledError();
        }
        return false;
      }
    };

    if (stateStr === 'true') {
      if (await verifyContainerSocketMount()) {
        assertNotCancelled();
        if (usernsSandbox) {
          try {
            await this.ensureVerifiedUsernsSandbox(containerName, useHardenedSessionImage, false, signal, dockerFn);
          } catch (err) {
            if (isCancelled() || err instanceof SetupCancelledError) {
              throw new SetupCancelledError();
            }
            if (params.standalone) {
              this.emitProgress(params.conversationId, {
                step: 'error',
                progress: 100,
                label: err instanceof Error ? err.message : String(err),
              });
            }
            throw err;
          }
          assertNotCancelled();
        }
        if (conv?.containerStatus !== 'ready' || conv?.containerName !== containerName) {
          updateConversation(params.conversationId, params.userId, {
            containerName,
            containerStatus: 'ready',
            endedAt: null,
            removeAfterAt: null,
          });
        }
        if (params.standalone && this.activeProgress.has(params.conversationId)) {
          this.emitProgress(params.conversationId, {
            step: 'ready',
            progress: 100,
            label: 'Workspace ready',
          });
        }
        return { containerName, workspaceHostDir, containerCwd, dockerMode: true };
      }
      assertNotCancelled();
      await this.removeContainerByName(containerName, dockerFn);
      updateConversation(params.conversationId, params.userId, {
        containerName: null,
        containerStatus: 'none',
      });
      setupCtx?.onContainerRemoved?.(containerName);
      stateStr = '';
    }

    assertNotCancelled();
    this.emitProgress(params.conversationId, {
      step: 'workspace',
      progress: 25,
      label: 'Mounting persistent chat workspace...',
    });
    updateConversation(params.conversationId, params.userId, {
      containerName,
      containerStatus: 'provisioning',
      endedAt: null,
      removeAfterAt: null,
    });

    try {
      if (stateStr === 'false') {
        assertNotCancelled();
        this.emitProgress(params.conversationId, {
          step: 'container',
          progress: 60,
          label: 'Resuming your chat container...',
        });
        updateConversation(params.conversationId, params.userId, { containerStatus: 'starting' });
        setupCtx?.onContainerStarted?.(containerName);
        await dockerFn(['start', containerName], 15_000, signal);
        assertNotCancelled();
        if (await verifyContainerSocketMount()) {
          assertNotCancelled();
          if (usernsSandbox) {
            await this.ensureVerifiedUsernsSandbox(containerName, useHardenedSessionImage, true, signal, dockerFn);
            assertNotCancelled();
          }
          updateConversation(params.conversationId, params.userId, { containerStatus: 'ready' });
          if (params.standalone) {
            this.emitProgress(params.conversationId, {
              step: 'ready',
              progress: 100,
              label: 'Workspace ready',
            });
          }
          return { containerName, workspaceHostDir, containerCwd, dockerMode: true };
        }
        assertNotCancelled();
        await this.removeContainerByName(containerName, dockerFn);
        updateConversation(params.conversationId, params.userId, {
          containerName: null,
          containerStatus: 'none',
        });
        setupCtx?.onContainerRemoved?.(containerName);
      }

      assertNotCancelled();
      this.emitProgress(params.conversationId, {
        step: 'container',
        progress: 55,
        label: 'Spinning up isolated Docker container...',
      });
      updateConversation(params.conversationId, params.userId, { containerStatus: 'starting' });

    const convRecord = getConversationInternal(params.conversationId);
    const activeProject =
      convRecord?.projectId ? getUserProject(convRecord.projectId, params.userId) : null;
    const projectHostDir = activeProject
      ? getProjectWorkspaceDir(params.userId, activeProject.id)
      : null;
    if (projectHostDir) {
      chownRecursiveBestEffort(projectHostDir, SANDBOX_UID, SANDBOX_GID, 0o775);
    }

    const hostWorkspace = toHostWorkspacePath(workspaceHostDir);
    const dockerArgs: string[] = [
      'run',
      '-d',
      ...buildContainerSecurityArgs({
        usernsSandbox,
        pidsLimit: 256,
        containerRuntime,
        hostAppArmorEnabled: params.hostAppArmorEnabled,
        allowAppArmorUnconfined: settings.allowAntigravityAppArmorUnconfined,
      }),
      '--tmpfs',
      '/tmp:rw,exec,nosuid,nodev,size=512m',
      '--tmpfs',
      '/var/tmp:rw,nosuid,nodev,size=64m',
      '--tmpfs',
      '/run:rw,noexec,nosuid,nodev,size=16m',
      '--tmpfs',
      `/home/sandbox:rw,exec,nosuid,nodev,size=512m,uid=${SANDBOX_UID},gid=${SANDBOX_GID},mode=0770`,
      '--ulimit',
      'core=0:0',
      '--ulimit',
      'nofile=1024:2048',
      '--name',
      containerName,
      '--network',
      sandboxNetwork,
      '--label',
      'ensemble.managed=true',
      '--label',
      `ensemble.sec_v2=${expectedSecLabel}`,
      '--label',
      `ensemble.account=${accountLabel}`,
      '--label',
      `ensemble.conversation=${params.conversationId}`,
      '--label',
      `ensemble.user=${params.userId}`,
      '--label',
      `ensemble.provider=${params.provider.id}`,
      '--memory',
      memory,
      '--cpus',
      cpus,
      '-w',
      containerCwd,
      '-v',
      `${hostWorkspace}:${containerCwd}`,
    ];

    if (projectHostDir) {
      dockerArgs.push('-v', `${toHostWorkspacePath(projectHostDir)}:${containerCwd}/project:rw`);
    }

    if (useHardenedSessionImage) {
      dockerArgs.push('--user', `${SANDBOX_UID}:${SANDBOX_GID}`);
    }

    // Mount ONLY Ensemble-managed per-account isolated auth directory owned exclusively by ACP UID (10001)
    if (params.account?.authSubdir) {
      const accountAppDir = resolve(ACCOUNTS_DIR, params.account.authSubdir);
      mkdirSync(accountAppDir, { recursive: true });
      if (isCopilotProvider(params.provider)) {
        ensureCopilotPlaintextConfig(accountAppDir);
      }
      chownRecursiveBestEffort(accountAppDir, ACP_UID, ACP_UID, 0o700);
      const accountHostDir = toHostWorkspacePath(accountAppDir);
      dockerArgs.push('-v', `${accountHostDir}:${CONTAINER_ACP_HOME}`);
    } else if (useHardenedSessionImage) {
      dockerArgs.push(
        '--tmpfs',
        `${CONTAINER_ACP_HOME}:rw,nosuid,nodev,size=512m,uid=${ACP_UID},gid=${ACP_UID},mode=0700`
      );
    }

    // Mount read-only installed ACP Registry tool binary directory if present
    if (params.provider.registryAgentId && params.provider.installedToolDir && existsSync(params.provider.installedToolDir)) {
      const safeId = params.provider.registryAgentId.replace(/[^a-zA-Z0-9._-]/g, '');
      const toolHostDir = toHostWorkspacePath(params.provider.installedToolDir);
      dockerArgs.push('-v', `${toolHostDir}:/opt/acp-tools/${safeId}:ro`);
    }

    // Mount read-only Ensemble MCP stdio bridge script so stdio-only ACP servers can use ensemble tools
    ensureMcpBridgeScript();
    const mcpHostDir = toHostWorkspacePath(MCP_BRIDGE_HOST_DIR);
    dockerArgs.push('-v', `${mcpHostDir}:${MCP_BRIDGE_CONTAINER_DIR}:ro`);

    // Mount isolated per-conversation Unix socket IPC directory
    if (sockDir) {
      const sockHostDir = toHostWorkspacePath(sockDir);
      dockerArgs.push('-v', `${sockHostDir}:${CONTAINER_IPC_DIR}`);
    }

    if (useHardenedSessionImage) {
      dockerArgs.push(image, 'node', '/opt/acp-sandbox/container-init.js');
    } else {
      dockerArgs.push(image, 'sleep', 'infinity');
    }

      assertNotCancelled();
      setupCtx?.onContainerCreated?.(containerName);
      await dockerFn(dockerArgs, 25_000, signal);
      assertNotCancelled();
      if (usernsSandbox) {
        await this.ensureVerifiedUsernsSandbox(containerName, useHardenedSessionImage, true, signal, dockerFn);
        assertNotCancelled();
      }
      updateConversation(params.conversationId, params.userId, {
        containerName,
        containerStatus: params.standalone ? 'ready' : 'initializing',
      });
      log('info', 'container', 'Container started', {
        userId: params.userId,
        conversationId: params.conversationId,
        containerName,
      });
      if (params.standalone) {
        this.emitProgress(params.conversationId, {
          step: 'ready',
          progress: 100,
          label: 'Workspace ready',
        });
      }

      return { containerName, workspaceHostDir, containerCwd, dockerMode: true };
    } catch (err) {
      if (isCancelled() || err instanceof SetupCancelledError) {
        throw new SetupCancelledError();
      }
      if (params.standalone) {
        this.emitProgress(params.conversationId, {
          step: 'error',
          progress: 100,
          label: err instanceof Error ? err.message : String(err),
        });
      }
      throw err;
    }
  }

  async ensureSession(params: {
    conversationId: string;
    userId: string;
    userRole?: UserRole;
    provider: ProviderConfig;
    modelEntry: ModelEntry;
    agent?: AgentConfig | null;
    account: ProviderAccount | null;
    permissionPolicy: PermissionPolicy;
    thinkingLevel?: ThinkingLevel | null;
    skipSessionLoad?: boolean;
    setupContext?: ActiveSetupContext;
    execDockerFn?: (args: string[], timeout?: number, signal?: AbortSignal) => Promise<string>;
    containerRuntime?: ContainerRuntime;
    hostAppArmorEnabled?: boolean;
  }): Promise<LiveAcpSession> {
    const setupCtx = params.setupContext;
    const isCancelled = () => Boolean(setupCtx?.isCancelled() || setupCtx?.signal.aborted);
    const assertNotCancelled = () => {
      if (isCancelled()) throw new SetupCancelledError();
    };
    assertNotCancelled();
    const requestedAgentId = params.agent?.id ?? null;
    const existing = this.sessions.get(params.conversationId);
    const desiredMcp = resolveSessionMcpSelection({
      conversationId: params.conversationId,
      userId: params.userId,
      userRole: params.userRole ?? 'user',
      agent: params.agent,
    });
    const mcpSelectionChanged = Boolean(
      existing && existing.mcpServerKey !== desiredMcp.mcpServerKey
    );
    const appArmorState = evaluateUsernsSandboxAppArmor({
      usernsSandbox: providerRequiresUsernsSandbox(params.provider),
      containerRuntime: params.containerRuntime ?? detectContainerRuntime(),
      hostAppArmorEnabled: params.hostAppArmorEnabled,
      allowAppArmorUnconfined: getSiteSettings().allowAntigravityAppArmorUnconfined,
    });
    if (appArmorState.blockedBySetting && existing?.dockerMode) {
      // Never reuse a live Antigravity session/container while AppArmor relaxation is off on
      // an AppArmor host: tear it down under the per-conversation lock, then fail closed.
      const release = await this.acquireContainerLock(params.conversationId, setupCtx?.signal);
      try {
        assertNotCancelled();
        const dockerFn = params.execDockerFn ?? execDocker;
        const conv = getConversationInternal(params.conversationId);
        const containerName =
          existing.containerName ||
          conv?.containerName ||
          `ensemble-chat-${params.conversationId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24)}`;
        await this.closeActiveAcpProcess(params.conversationId);
        await closeConversationSocketServer(params.conversationId);
        const removal = await this.removeRelaxedAntigravityContainerLocked({
          conversationId: params.conversationId,
          userId: params.userId,
          containerName,
          dockerFn,
          signal: setupCtx?.signal,
          setupCtx,
          closeSessionOnInspectError: true,
        });
        if (removal.failure) {
          console.warn(
            `[acp] Failed to remove relaxed Antigravity container ${containerName} during session guard: ${removal.failure}`
          );
        }
      } finally {
        release();
      }
      assertNotCancelled();
      throw createUsernsSandboxAppArmorDisabledError();
    }
    if (
      existing &&
      existing.providerId === params.provider.id &&
      existing.accountId === (params.account?.id ?? null) &&
      existing.agentId === requestedAgentId &&
      !mcpSelectionChanged &&
      !existing.child.killed &&
      existing.child.exitCode === null
    ) {
      const policyChanged = existing.permissionPolicy !== params.permissionPolicy;
      existing.permissionPolicy = params.permissionPolicy;
      if (existing.state.permissionPolicy !== params.permissionPolicy) {
        existing.state = { ...existing.state, permissionPolicy: params.permissionPolicy };
        this.emitState(existing);
      }
      if (
        (policyChanged || params.permissionPolicy === 'auto-all') &&
        existing.state.modes
      ) {
        const targetMode = this.resolveTargetAgentMode(
          existing.state.modes,
          params.permissionPolicy,
          existing.dockerMode
        );
        if (targetMode && targetMode !== existing.state.modes.currentModeId) {
          await existing.connection.agent
            .request(AGENT_METHODS.session_set_mode, {
              sessionId: existing.acpSessionId,
              modeId: targetMode,
            })
            .then(() => {
              if (existing.state.modes) {
                existing.state = {
                  ...existing.state,
                  modes: { ...existing.state.modes, currentModeId: targetMode },
                };
                this.emitState(existing);
              }
            })
            .catch(() => {});
        }
      }
      if (params.thinkingLevel !== undefined && params.thinkingLevel !== existing.thinkingLevel) {
        await this.setThinkingLevel(params.conversationId, params.thinkingLevel).catch(() => {});
      }
      if (existing.rawModelId !== params.modelEntry.rawModelId) {
        existing.rawModelId = params.modelEntry.rawModelId;
        existing.modelEntryId = params.modelEntry.id;
        // Best-effort set model config option on existing ACP session
        existing.connection.agent
          .request(AGENT_METHODS.session_set_config_option, {
            sessionId: existing.acpSessionId,
            configId: 'model',
            value: params.modelEntry.rawModelId,
          } as never)
          .catch(() => {});
      }
      return existing;
    }

    if (existing) {
      await this.closeActiveAcpProcess(params.conversationId);
    }

    const { containerName, workspaceHostDir, containerCwd, dockerMode } = await this.ensureChatContainer({
      conversationId: params.conversationId,
      userId: params.userId,
      provider: params.provider,
      account: params.account,
      setupContext: setupCtx,
      execDockerFn: params.execDockerFn,
      containerRuntime: params.containerRuntime,
      hostAppArmorEnabled: params.hostAppArmorEnabled,
    });
    assertNotCancelled();

    this.emitProgress(params.conversationId, {
      step: 'harness',
      progress: 82,
      label: `Initializing ${params.modelEntry.displayName}...`,
    });

    const connectingState: SessionRuntimeState = {
      conversationId: params.conversationId,
      status: 'connecting',
      containerStatus: 'initializing',
      containerName,
      progress: {
        step: 'harness',
        progress: 82,
        label: `Initializing ${params.modelEntry.displayName}...`,
      },
    };
    this.broadcast(params.conversationId, { type: 'session_state', state: connectingState });

    const isSandbox = params.provider.id === 'ensemble-sandbox';
    const hostResolved = !dockerMode ? resolveProviderCommandForHost(params.provider) : null;
    const targetCmd = isSandbox
      ? dockerMode
        ? 'node'
        : process.execPath
      : dockerMode
        ? params.provider.command
        : hostResolved!.command;
    const targetArgs = isSandbox
      ? dockerMode
        ? ['/opt/acp-sandbox/demo-acp-agent.js']
        : [resolve(defaultProjectRoot, 'dist/server/demo-acp-agent.js')]
      : dockerMode
        ? params.provider.args ?? []
        : hostResolved!.args;
    if (!targetCmd) {
      throw new Error(`Provider "${params.provider.name}" has no ACP executable command configured.`);
    }

    const accountCreds = params.account ? getAccountCredentialEnvForContainer(params.account) : null;
    const accountEnv: Record<string, string> = {
      HOME: CONTAINER_ACP_HOME,
      XDG_CONFIG_HOME: `${CONTAINER_ACP_HOME}/.config`,
      XDG_DATA_HOME: `${CONTAINER_ACP_HOME}/.local/share`,
      XDG_STATE_HOME: `${CONTAINER_ACP_HOME}/.local/state`,
      XDG_CACHE_HOME: `${CONTAINER_ACP_HOME}/.cache`,
      CLAUDE_CONFIG_DIR: `${CONTAINER_ACP_HOME}/.claude`,
      CODEX_HOME: `${CONTAINER_ACP_HOME}/.codex`,
      GEMINI_HOME: `${CONTAINER_ACP_HOME}/.gemini`,
      ...(accountCreds?.env ?? {}),
    };

    // Register server-side secret-injecting LLM gateway so real API keys and private URLs never enter container env
    const gwCreds = accountCreds?.gatewayCreds;
    const hasGatewayTarget = Boolean(
      gwCreds &&
        (gwCreds.anthropicApiKey ||
          gwCreds.openaiApiKey ||
          gwCreds.geminiApiKey ||
          gwCreds.anthropicBaseUrl ||
          gwCreds.openaiBaseUrl ||
          gwCreds.geminiBaseUrl)
    );
    if (gwCreds && hasGatewayTarget) {
      const gwToken = registerSessionGateway({
        conversationId: params.conversationId,
        userId: params.userId,
        ...gwCreds,
      });
      const port = process.env.PORT || '3001';
      const gwBase = dockerMode
        ? `http://127.0.0.1:${CONTAINER_GATEWAY_PORT}/api/gateway/${gwToken}`
        : `http://127.0.0.1:${port}/api/gateway/${gwToken}`;

      if (gwCreds.anthropicApiKey || gwCreds.anthropicBaseUrl) {
        accountEnv.ANTHROPIC_API_KEY = PROXY_PLACEHOLDER_KEY;
        accountEnv.ANTHROPIC_BASE_URL = `${gwBase}/anthropic`;
      }
      if (gwCreds.openaiApiKey || gwCreds.openaiBaseUrl) {
        accountEnv.OPENAI_API_KEY = PROXY_PLACEHOLDER_KEY;
        accountEnv.OPENAI_BASE_URL = `${gwBase}/openai/v1`;
      }
      if (gwCreds.geminiApiKey || gwCreds.geminiBaseUrl) {
        accountEnv.GEMINI_API_KEY = PROXY_PLACEHOLDER_KEY;
        accountEnv.GOOGLE_GEMINI_BASE_URL = `${gwBase}/gemini`;
        accountEnv.GEMINI_API_BASE = `${gwBase}/gemini`;
      }

      const isBuiltInDemoModel =
        (params.modelEntry.rawModelId === 'ensemble-sandbox-pro' ||
          params.modelEntry.rawModelId === 'ensemble-sandbox-fast') &&
        !params.modelEntry.accountId;

      if (isSandbox && params.account && !isBuiltInDemoModel) {
        const fmt =
          params.account.apiFormat ||
          (gwCreds.anthropicBaseUrl || gwCreds.anthropicApiKey
            ? 'anthropic'
            : gwCreds.geminiBaseUrl || gwCreds.geminiApiKey
              ? 'gemini'
              : 'openai-compatible');
        accountEnv.ENSEMBLE_HARNESS_API_FORMAT = fmt;
        accountEnv.ENSEMBLE_HARNESS_GATEWAY_URL =
          fmt === 'anthropic'
            ? `${gwBase}/anthropic`
            : fmt === 'gemini'
              ? `${gwBase}/gemini`
              : `${gwBase}/openai/v1`;
        accountEnv.ENSEMBLE_HARNESS_MODEL = params.modelEntry.rawModelId;
      }
    }

    const image =
      params.provider.containerImage || getSiteSettings().defaultContainerImage || DEFAULT_SESSION_IMAGE;
    const useHardenedSessionImage = isHardenedEnsembleSessionImage(image);
    const usernsSandbox = providerRequiresUsernsSandbox(params.provider);
    const effectiveTargetArgs = buildAcpSpawnArgs({
      usernsSandbox,
      dockerMode: Boolean(dockerMode && containerName),
      useHardenedSessionImage,
      baseArgs: targetArgs,
    });

    let spawnCommand: string;
    let spawnArgs: string[];
    let spawnCwd: string;
    let spawnEnv: NodeJS.ProcessEnv;

    if (dockerMode && containerName) {
      const execArgs = ['exec', '-i', '-w', containerCwd];
      if (useHardenedSessionImage) {
        execArgs.push(
          ...buildAcpHardenedEnvArgs({
            usernsSandbox,
            targetCmd,
            secretKeys: accountCreds?.secretKeys,
          })
        );
      }
      for (const [k, v] of Object.entries(accountEnv)) {
        execArgs.push('-e', `${k}=${v}`);
      }
      if (useHardenedSessionImage) {
        execArgs.push(containerName, '/usr/local/bin/acp-exec', targetCmd, ...effectiveTargetArgs);
      } else {
        execArgs.push(containerName, targetCmd, ...effectiveTargetArgs);
      }
      spawnCommand = 'docker';
      spawnArgs = execArgs;
      spawnCwd = workspaceHostDir;
      spawnEnv = { ...process.env };
    } else {
      spawnCommand = targetCmd;
      spawnArgs = targetArgs;
      spawnCwd = workspaceHostDir;
      const isolatedEnv = params.account
        ? buildIsolatedAccountEnv(params.account)
        : buildSafeBaseProcessEnv();
      // Never leak raw API keys in local mode either when gateway is active
      if (accountEnv.ANTHROPIC_BASE_URL) {
        isolatedEnv.ANTHROPIC_API_KEY = PROXY_PLACEHOLDER_KEY;
        isolatedEnv.ANTHROPIC_BASE_URL = accountEnv.ANTHROPIC_BASE_URL;
      }
      if (accountEnv.OPENAI_BASE_URL) {
        isolatedEnv.OPENAI_API_KEY = PROXY_PLACEHOLDER_KEY;
        isolatedEnv.OPENAI_BASE_URL = accountEnv.OPENAI_BASE_URL;
      }
      if (accountEnv.GOOGLE_GEMINI_BASE_URL) {
        isolatedEnv.GEMINI_API_KEY = PROXY_PLACEHOLDER_KEY;
        isolatedEnv.GOOGLE_GEMINI_BASE_URL = accountEnv.GOOGLE_GEMINI_BASE_URL;
        isolatedEnv.GEMINI_API_BASE = accountEnv.GEMINI_API_BASE;
      }
      if (accountEnv.ENSEMBLE_HARNESS_GATEWAY_URL) {
        isolatedEnv.ENSEMBLE_HARNESS_GATEWAY_URL = accountEnv.ENSEMBLE_HARNESS_GATEWAY_URL;
        isolatedEnv.ENSEMBLE_HARNESS_API_FORMAT = accountEnv.ENSEMBLE_HARNESS_API_FORMAT;
        isolatedEnv.ENSEMBLE_HARNESS_MODEL = accountEnv.ENSEMBLE_HARNESS_MODEL;
      }
      spawnEnv = isolatedEnv;
    }

    const child = spawn(spawnCommand, spawnArgs, {
      cwd: spawnCwd,
      env: spawnEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdin.on('error', () => {
      // Ignore broken pipe if child exits early
    });

    const stream = ndJsonStream(nodeWritableToWeb(child.stdin), nodeReadableToWeb(child.stdout));

    const sessionConv = getConversationInternal(params.conversationId);
    const sessionProject =
      sessionConv?.projectId ? getUserProject(sessionConv.projectId, params.userId) : null;
    const projectMount = sessionProject
      ? {
          containerPath: `${containerCwd}/project`,
          hostDir: getProjectWorkspaceDir(params.userId, sessionProject.id),
        }
      : null;

    const liveSession: LiveAcpSession = {
      conversationId: params.conversationId,
      userId: params.userId,
      userRole: params.userRole ?? 'user',
      providerId: params.provider.id,
      modelEntryId: params.modelEntry.id,
      rawModelId: params.modelEntry.rawModelId,
      agentId: requestedAgentId,
      agentTools: params.agent?.enabledTools ?? null,
      accountId: params.account?.id ?? null,
      workspaceHostDir,
      projectMount,
      containerCwd,
      containerName,
      dockerMode,
      permissionPolicy: params.permissionPolicy,
      thinkingLevel:
        params.thinkingLevel ??
        getConversationInternal(params.conversationId)?.thinkingLevel ??
        params.modelEntry.defaultThinkingLevel ??
        null,
      thoughtConfigOptionId: null,
      thoughtOptionValues: [],
      child,
      connection: null as unknown as ClientConnection,
      acpSessionId: '',
      historyNeedsReplay: false,
      workspaceGuidanceSent: false,
      hadAttachedDevices: false,
      mcpServerKey: desiredMcp.mcpServerKey,
      state: connectingState,
      activeTurn: null,
      pendingPermissions: new Map(),
      terminals: new Map(),
      releasedTerminalOutputs: new Map(),
      stderrBuffer: '',
    };

    child.stderr.on('data', (chunk: Buffer) => {
      liveSession.stderrBuffer = (liveSession.stderrBuffer + chunk.toString('utf8')).slice(-4000);
    });

    child.on('error', (err) => {
      if (this.sessions.get(params.conversationId) !== liveSession || isCancelled()) {
        return;
      }
      const msg = (err as NodeJS.ErrnoException).code === 'ENOENT'
        ? `ACP binary "${spawnCommand}" not found. Install this agent from the Admin -> ACP Registry tab.`
        : err.message;
      liveSession.stderrBuffer = (liveSession.stderrBuffer + `\n${msg}`).slice(-4000);
      liveSession.state = {
        ...liveSession.state,
        status: 'error',
        error: msg,
      };
      this.emitState(liveSession);
    });

    child.on('exit', (code, signal) => {
      const clean = code === 0 || signal === 'SIGTERM' || signal === 'SIGKILL';
      log(clean ? 'info' : 'warn', 'session', 'Agent process exited', {
        userId: params.userId,
        conversationId: params.conversationId,
        providerId: params.provider.id,
        code,
        signal,
        stderr: clean ? undefined : liveSession.stderrBuffer.slice(-1000),
      });
      for (const perm of liveSession.pendingPermissions.values()) {
        perm.resolve({ outcome: { outcome: 'cancelled' } });
      }
      liveSession.pendingPermissions.clear();
      for (const term of liveSession.terminals.values()) {
        try {
          term.proc.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
      liveSession.terminals.clear();

      if (this.sessions.get(params.conversationId) === liveSession) {
        if (liveSession.activeTurn?.saveTimer) {
          clearTimeout(liveSession.activeTurn.saveTimer);
          liveSession.activeTurn.saveTimer = null;
          saveMessage(liveSession.activeTurn.message);
        }
        liveSession.activeTurn = null;
        liveSession.state = {
          ...liveSession.state,
          status: code === 0 || signal === 'SIGTERM' ? 'idle' : 'error',
          error:
            code === 0 || signal === 'SIGTERM'
              ? null
              : `Session exited (${code ?? signal})${liveSession.stderrBuffer ? `: ${liveSession.stderrBuffer.trim().slice(-240)}` : ''}`,
        };
        this.emitState(liveSession);
        this.sessions.delete(params.conversationId);
        this.syncRunningStatus(params.conversationId, liveSession.userId);
      }
    });

    const app = client({ name: 'Ensemble' })
      .onNotification(CLIENT_METHODS.session_update, async ({ params: notif }) => {
        this.handleSessionUpdate(liveSession, notif.update);
      })
      .onRequest(CLIENT_METHODS.session_request_permission, async ({ params: reqParams }) => {
        return this.handlePermissionRequest(liveSession, reqParams);
      })
      .onRequest(CLIENT_METHODS.fs_read_text_file, async ({ params: reqParams }) => {
        if (liveSession.agentTools?.workspaceRead === false) {
          throw new Error('Workspace file read tool is disabled for this agent.');
        }
        const hostTarget = mapContainerPathToHost(
          liveSession.containerCwd,
          liveSession.workspaceHostDir,
          reqParams.path,
          liveSession.projectMount
        );
        const raw = readFileSync(hostTarget, 'utf8');
        const lines = raw.split('\n');
        const startLine = Math.max(1, reqParams.line ?? 1) - 1;
        const limit = reqParams.limit ?? lines.length;
        const sliced = lines.slice(startLine, startLine + limit).join('\n');
        this.addTrace(liveSession, 'agent->client', 'fs/read_text_file', `Read ${reqParams.path}`);
        return { content: sliced };
      })
      .onRequest(
        '_ensemble/read_image',
        (raw) => (raw && typeof raw === 'object' ? (raw as { sessionId?: string; path?: string }) : {}),
        async ({ params: reqParams }) => {
        if (liveSession.agentTools?.workspaceRead === false) {
          throw new Error('Workspace file read tool is disabled for this agent.');
        }
        const rawPath = typeof reqParams?.path === 'string' ? reqParams.path.trim() : '';
        if (!rawPath) {
          throw new Error('Image path is required.');
        }
        const hostTarget = mapContainerPathToHost(
          liveSession.containerCwd,
          liveSession.workspaceHostDir,
          rawPath,
          liveSession.projectMount
        );
        const st = statSync(hostTarget);
        if (!st.isFile()) {
          throw new Error(`Path is not a file: ${rawPath}`);
        }
        const maxImageBytes = 12 * 1024 * 1024;
        if (st.size > maxImageBytes) {
          throw new Error(`Image exceeds maximum inline size (${Math.round(st.size / (1024 * 1024))} MB > 12 MB).`);
        }
        const buf = readFileSync(hostTarget);
        const sniffImageMime = (data: Buffer, filePath: string): string | null => {
          if (data.length >= 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) {
            return 'image/png';
          }
          if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
            return 'image/jpeg';
          }
          if (data.length >= 6 && data.subarray(0, 6).toString('ascii').match(/^GIF8[79]a$/)) {
            return 'image/gif';
          }
          if (
            data.length >= 12 &&
            data.subarray(0, 4).toString('ascii') === 'RIFF' &&
            data.subarray(8, 12).toString('ascii') === 'WEBP'
          ) {
            return 'image/webp';
          }
          const lower = filePath.toLowerCase();
          if (lower.endsWith('.png')) return 'image/png';
          if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
          if (lower.endsWith('.gif')) return 'image/gif';
          if (lower.endsWith('.webp')) return 'image/webp';
          return null;
        };
        const mimeType = sniffImageMime(buf, hostTarget);
        if (!mimeType) {
          throw new Error(`Unsupported or unrecognized image format: ${rawPath}`);
        }
        const name = basename(hostTarget);
        this.addTrace(liveSession, 'agent->client', '_ensemble/read_image', `Read image ${rawPath} (${mimeType}, ${st.size} bytes)`);
        return {
          name,
          path: rawPath,
          mimeType,
          size: buf.byteLength,
          base64Data: buf.toString('base64'),
        };
      })
      .onRequest(CLIENT_METHODS.fs_write_text_file, async ({ params: reqParams }) => {
        if (liveSession.agentTools?.workspaceWrite === false) {
          throw new Error('Workspace file write tool is disabled for this agent.');
        }
        const hostTarget = mapContainerPathToHost(
          liveSession.containerCwd,
          liveSession.workspaceHostDir,
          reqParams.path,
          liveSession.projectMount
        );
        mkdirSync(dirname(hostTarget), { recursive: true });
        writeFileSync(hostTarget, reqParams.content, 'utf8');
        this.addTrace(liveSession, 'agent->client', 'fs/write_text_file', `Wrote ${reqParams.path}`);
        return {};
      })
      .onRequest(CLIENT_METHODS.terminal_create, async ({ params: reqParams }) => {
        if (liveSession.agentTools?.terminal === false) {
          throw new Error('Terminal execution is disabled for this agent.');
        }
        const terminalId = `term_${Math.random().toString(36).slice(2, 10)}`;
        let termProc: ChildProcessWithoutNullStreams;
        const blockedEnv = /^(LD_PRELOAD|LD_LIBRARY_PATH|ENSEMBLE_|ANTHROPIC_|OPENAI_|GEMINI_|OPENCODE_|CLAUDE_CONFIG_DIR|CODEX_HOME|GEMINI_HOME|XDG_CONFIG_HOME|XDG_DATA_HOME|XDG_STATE_HOME|XDG_CACHE_HOME)/i;
        if (liveSession.dockerMode && liveSession.containerName) {
          const safeCwd = validateContainerSubpath(liveSession.containerCwd, reqParams.cwd);
          const execArgs = [
            'exec',
            '-i',
            '--user',
            `${SANDBOX_UID}:${SANDBOX_GID}`,
            '-w',
            safeCwd,
            '-e',
            'HOME=/home/sandbox',
            '-e',
            'PATH=/home/sandbox/.local/npm/bin:/home/sandbox/.local/bin:/home/sandbox/.local/apt/root/usr/local/bin:/home/sandbox/.local/apt/root/usr/bin:/home/sandbox/.local/apt/root/bin:/usr/local/bin:/usr/bin:/bin',
            '-e',
            'LD_LIBRARY_PATH=/home/sandbox/.local/apt/root/usr/lib:/home/sandbox/.local/apt/root/usr/lib/x86_64-linux-gnu:/home/sandbox/.local/apt/root/usr/lib/aarch64-linux-gnu',
            '-e',
            'NPM_CONFIG_PREFIX=/home/sandbox/.local/npm',
            '-e',
            'PYTHONUSERBASE=/home/sandbox/.local',
            '-e',
            'PIP_BREAK_SYSTEM_PACKAGES=1',
            '-e',
            'PYTHONPATH=/home/sandbox/.local/apt/root/usr/lib/python3/dist-packages',
            '-e',
            'TERM=xterm-256color',
          ];
          for (const item of reqParams.env ?? []) {
            if (!blockedEnv.test(item.name) && item.name !== 'HOME') {
              execArgs.push('-e', `${item.name}=${item.value}`);
            }
          }
          execArgs.push(liveSession.containerName, reqParams.command, ...(reqParams.args ?? []));
          termProc = spawn('docker', execArgs, { stdio: ['pipe', 'pipe', 'pipe'] });
        } else {
          const safeEnv: NodeJS.ProcessEnv = {
            ...buildSafeBaseProcessEnv(),
            HOME: liveSession.workspaceHostDir,
          };
          for (const item of reqParams.env ?? []) {
            if (!blockedEnv.test(item.name) && item.name !== 'HOME') {
              safeEnv[item.name] = item.value;
            }
          }
          let localCwd = liveSession.workspaceHostDir;
          if (reqParams.cwd) {
            try {
              const resolvedCwd = mapContainerPathToHost(
                liveSession.containerCwd,
                liveSession.workspaceHostDir,
                reqParams.cwd,
                liveSession.projectMount
              );
              if (existsSync(resolvedCwd)) localCwd = resolvedCwd;
            } catch {
              // keep workspaceHostDir
            }
          }
          termProc = spawn(reqParams.command, reqParams.args ?? [], {
            cwd: localCwd,
            env: safeEnv,
            stdio: ['pipe', 'pipe', 'pipe'],
          });
        }
        const managed: ManagedTerminal = {
          id: terminalId,
          proc: termProc,
          output: '',
          truncated: false,
          outputByteLimit: reqParams.outputByteLimit ?? 64_000,
          exitCode: null,
          signal: null,
          exited: false,
          exitWaiters: [],
        };
        const appendOutput = (chunk: Buffer) => {
          managed.output += chunk.toString('utf8');
          if (Buffer.byteLength(managed.output, 'utf8') > managed.outputByteLimit) {
            managed.truncated = true;
            managed.output = managed.output.slice(-managed.outputByteLimit);
          }
        };
        termProc.stdout.on('data', appendOutput);
        termProc.stderr.on('data', appendOutput);
        termProc.stdin.on('error', () => {
          // ignore broken pipe
        });
        termProc.on('error', (err) => {
          appendOutput(Buffer.from(`\nProcess error: ${err.message}\n`, 'utf8'));
          managed.exited = true;
          managed.exitCode = 1;
          for (const res of managed.exitWaiters) res();
          managed.exitWaiters = [];
        });
        termProc.on('exit', (code, signal) => {
          managed.exited = true;
          managed.exitCode = code;
          managed.signal = signal;
          for (const res of managed.exitWaiters) res();
          managed.exitWaiters = [];
        });
        liveSession.terminals.set(terminalId, managed);
        return { terminalId };
      })
      .onRequest(CLIENT_METHODS.terminal_output, async ({ params: reqParams }) => {
        const term = liveSession.terminals.get(reqParams.terminalId);
        if (!term) throw new Error(`Unknown terminal: ${reqParams.terminalId}`);
        return {
          output: term.output,
          truncated: term.truncated,
          exitStatus: term.exited ? { exitCode: term.exitCode, signal: term.signal } : null,
        };
      })
      .onRequest(CLIENT_METHODS.terminal_wait_for_exit, async ({ params: reqParams }) => {
        const term = liveSession.terminals.get(reqParams.terminalId);
        if (!term) throw new Error(`Unknown terminal: ${reqParams.terminalId}`);
        if (!term.exited) {
          await new Promise<void>((res) => term.exitWaiters.push(res));
        }
        return { exitCode: term.exitCode, signal: term.signal };
      })
      .onRequest(CLIENT_METHODS.terminal_kill, async ({ params: reqParams }) => {
        const term = liveSession.terminals.get(reqParams.terminalId);
        if (term && !term.exited) term.proc.kill('SIGTERM');
        return {};
      })
      .onRequest(CLIENT_METHODS.terminal_release, async ({ params: reqParams }) => {
        const term = liveSession.terminals.get(reqParams.terminalId);
        if (term) {
          if (term.output) {
            liveSession.releasedTerminalOutputs.set(reqParams.terminalId, term.output);
            if (liveSession.releasedTerminalOutputs.size > 60) {
              const oldest = liveSession.releasedTerminalOutputs.keys().next().value;
              if (oldest) liveSession.releasedTerminalOutputs.delete(oldest);
            }
          }
          if (!term.exited) term.proc.kill('SIGKILL');
          liveSession.terminals.delete(reqParams.terminalId);
        }
        return {};
      });

    const connection = app.connect(stream);
    liveSession.connection = connection;
    this.sessions.set(params.conversationId, liveSession);

    try {
      const initRes = await connection.agent.request(AGENT_METHODS.initialize, {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: 'ensemble', title: 'Ensemble', version: '0.2.0' },
        clientCapabilities: {
          fs: { readTextFile: true, writeTextFile: true },
          terminal: true,
          plan: {},
        } as never,
      });
      assertNotCancelled();
      liveSession.promptCapabilities = initRes.agentCapabilities?.promptCapabilities as
        | LiveAcpSession['promptCapabilities']
        | undefined;

      const latestMcp = resolveSessionMcpSelection({
        conversationId: params.conversationId,
        userId: params.userId,
        userRole: liveSession.userRole,
        agent: params.agent,
      });
      liveSession.mcpServerKey = latestMcp.mcpServerKey;
      const mcpServers: Array<Record<string, unknown>> = [];
      const supportsHttpMcp = Boolean(initRes.agentCapabilities?.mcpCapabilities?.http);
      const port = process.env.PORT || '3001';
      const mcpBaseOrigin = dockerMode
        ? `http://127.0.0.1:${CONTAINER_GATEWAY_PORT}`
        : `http://127.0.0.1:${port}`;
      const mcpToken = createMcpSessionToken(params.conversationId, params.userId);
      const pushMcpEntry = (serverName: string, urlPath: string) => {
        const mcpUrl = `${mcpBaseOrigin}${urlPath}`;
        if (supportsHttpMcp) {
          mcpServers.push({
            type: 'http',
            name: serverName,
            url: mcpUrl,
            headers: [{ name: 'Authorization', value: `Bearer ${mcpToken}` }],
          });
        } else {
          const bridgePath = dockerMode
            ? `${MCP_BRIDGE_CONTAINER_DIR}/bridge.mjs`
            : ensureMcpBridgeScript();
          mcpServers.push({
            name: serverName,
            command: dockerMode ? 'node' : process.execPath,
            args: [bridgePath],
            env: [
              { name: 'ENSEMBLE_MCP_URL', value: mcpUrl },
              { name: 'ENSEMBLE_MCP_TOKEN', value: mcpToken },
            ],
          });
        }
      };

      if (latestMcp.includeEnsembleMcp) {
        pushMcpEntry('ensemble', '/api/mcp/ensemble');
      }
      if (latestMcp.includeDeviceMcp) {
        pushMcpEntry('device', '/api/mcp/device');
      }

      const prevConv = latestMcp.prevConv;

      for (const srvId of latestMcp.customMcpIds) {
        pushMcpEntry(srvId, `/api/mcp/custom/${encodeURIComponent(srvId)}`);
      }

      const prevAcpSessionId = prevConv?.acpSessionId || null;
      const canTryLoadSession = Boolean(
        !params.skipSessionLoad &&
          !mcpSelectionChanged &&
          prevAcpSessionId &&
          initRes.agentCapabilities?.loadSession &&
          params.provider.id !== 'ensemble-sandbox'
      );

      let sessionRes: {
        sessionId: string;
        modes?: unknown;
        configOptions?: SessionConfigOption[] | null;
      } | null = null;

      if (canTryLoadSession && prevAcpSessionId) {
        try {
          const loadRes = await connection.agent.request(AGENT_METHODS.session_load, {
            sessionId: prevAcpSessionId,
            cwd: containerCwd,
            mcpServers: mcpServers as never,
          });
          sessionRes = {
            sessionId: prevAcpSessionId,
            modes: (loadRes as { modes?: unknown }).modes,
            configOptions: (loadRes as { configOptions?: SessionConfigOption[] | null }).configOptions,
          };
          liveSession.historyNeedsReplay = false;
        } catch (err) {
          if (isCancelled() || err instanceof SetupCancelledError) {
            throw new SetupCancelledError();
          }
          // Fall back to creating a fresh ACP session and replaying SQLite conversation history
          sessionRes = null;
        }
      }

      if (!sessionRes) {
        assertNotCancelled();
        const createdSession = await connection.agent.request(AGENT_METHODS.session_new, {
          cwd: containerCwd,
          mcpServers: mcpServers as never,
        });
        assertNotCancelled();
        sessionRes = {
          sessionId: createdSession.sessionId,
          modes: createdSession.modes,
          configOptions: createdSession.configOptions,
        };
        liveSession.historyNeedsReplay = true;
      }

      liveSession.acpSessionId = sessionRes.sessionId;

      // In hardened Docker containers (where userns/bwrap is disabled by --cap-drop=ALL),
      // switch harnesses like Codex from nested-bwrap modes to container-native execution mode.
      let initialModes = (sessionRes.modes as AcpModeState | null | undefined) ?? null;
      if (
        dockerMode &&
        initialModes &&
        initialModes.currentModeId !== 'agent-full-access' &&
        initialModes.availableModes?.some((m) => m.id === 'agent-full-access')
      ) {
        await connection.agent
          .request(AGENT_METHODS.session_set_mode, {
            sessionId: sessionRes.sessionId,
            modeId: 'agent-full-access',
          })
          .then(() => {
            initialModes = { ...initialModes!, currentModeId: 'agent-full-access' };
          })
          .catch(() => {});
      } else if (initialModes && isAgentPermissionModeList(initialModes.availableModes)) {
        const targetMode = this.resolveTargetAgentMode(
          initialModes,
          params.permissionPolicy,
          dockerMode
        );
        if (targetMode && targetMode !== initialModes.currentModeId) {
          await connection.agent
            .request(AGENT_METHODS.session_set_mode, {
              sessionId: sessionRes.sessionId,
              modeId: targetMode,
            })
            .then(() => {
              initialModes = { ...initialModes!, currentModeId: targetMode };
            })
            .catch(() => {});
        }
      }

      // Apply requested model config option if advertised
      if (sessionRes.configOptions?.some((o) => o.id === 'model')) {
        await connection.agent
          .request(AGENT_METHODS.session_set_config_option, {
            sessionId: sessionRes.sessionId,
            configId: 'model',
            value: params.modelEntry.rawModelId,
          } as never)
          .catch(() => {});
      }

      const thoughtOpt = sessionRes.configOptions?.find(
        (o) =>
          o.category === 'thought_level' ||
          o.id === 'thought_level' ||
          o.id === 'reasoning_effort' ||
          o.id === 'effort'
      );
      if (thoughtOpt && thoughtOpt.type === 'select') {
        liveSession.thoughtConfigOptionId = thoughtOpt.id;
        liveSession.thoughtOptionValues = this.flattenOptionValues(thoughtOpt);
        if (liveSession.thinkingLevel) {
          const matchedVal = this.matchThinkingOption(
            liveSession.thinkingLevel,
            liveSession.thoughtOptionValues
          );
          if (matchedVal) {
            await connection.agent
              .request(AGENT_METHODS.session_set_config_option, {
                sessionId: sessionRes.sessionId,
                configId: thoughtOpt.id,
                value: matchedVal,
              } as never)
              .catch(() => {});
          }
        }
      }

      if (params.provider.autoScanModels && sessionRes.configOptions) {
        this.ingestScannedConfigOptions(params.provider, sessionRes.configOptions);
      }

      assertNotCancelled();
      if (params.account) markAccountUsed(params.account);

      this.emitProgress(params.conversationId, {
        step: 'ready',
        progress: 100,
        label: 'Workspace ready',
      });

      liveSession.state = {
        conversationId: params.conversationId,
        status: 'ready',
        containerStatus: 'ready',
        containerName,
        progress: { step: 'ready', progress: 100, label: 'Workspace ready' },
        acpSessionId: sessionRes.sessionId,
        modes: initialModes,
        permissionPolicy: liveSession.permissionPolicy,
        thinkingLevel: liveSession.thinkingLevel,
        availableCommands: liveSession.state.availableCommands ?? [],
        error: null,
      };

      updateConversation(params.conversationId, params.userId, {
        acpSessionId: sessionRes.sessionId,
        containerStatus: 'ready',
      });
      this.emitState(liveSession);
      return liveSession;
    } catch (err) {
      if (isCancelled() || err instanceof SetupCancelledError) {
        if (this.sessions.get(params.conversationId) === liveSession) {
          await this.closeActiveAcpProcess(params.conversationId);
        }
        throw new SetupCancelledError();
      }
      const msg = err instanceof Error ? err.message : String(err);
      const stderrHint = liveSession.stderrBuffer.trim();
      const detailed = stderrHint ? `${msg} — ${stderrHint.slice(-240)}` : msg;
      this.emitProgress(params.conversationId, {
        step: 'error',
        progress: 100,
        label: detailed,
      });
      liveSession.state = {
        ...liveSession.state,
        status: 'error',
        containerStatus: 'error',
        error: detailed,
      };
      this.emitState(liveSession);
      if (this.sessions.get(params.conversationId) === liveSession) {
        await this.closeActiveAcpProcess(params.conversationId);
      }
      throw new Error(detailed);
    }
  }

  private flattenOptionValues(opt: SessionConfigOption): string[] {
    if (opt.type !== 'select') return [];
    const vals: string[] = [];
    for (const item of opt.options) {
      if ('options' in item) {
        for (const sub of item.options) vals.push(sub.value);
      } else {
        vals.push(item.value);
      }
    }
    return vals;
  }

  private matchThinkingOption(level: ThinkingLevel, candidates: string[]): string | null {
    const clean = level.toLowerCase();
    const exact = candidates.find((c) => c.toLowerCase() === clean);
    if (exact) return exact;
    if (clean === 'xhigh') {
      const extraMatch = candidates.find((c) => /^(x[-_]?high|extra([-_\s]?high)?)$/i.test(c));
      if (extraMatch) return extraMatch;
      return (
        candidates.find((c) => /max/i.test(c)) ??
        candidates.find((c) => c.toLowerCase().includes('high')) ??
        null
      );
    }
    const partial = candidates.find((c) => c.toLowerCase().includes(clean));
    if (partial) return partial;
    if (clean === 'minimal') return candidates.find((c) => c.toLowerCase().includes('low')) ?? null;
    if (clean === 'max') {
      return (
        candidates.find((c) => /^(x[-_]?high|extra)/i.test(c)) ??
        candidates.find((c) => c.toLowerCase().includes('high')) ??
        null
      );
    }
    if (clean === 'off') return candidates.find((c) => /none|off|disabled/i.test(c)) ?? null;
    return null;
  }

  private normalizeThinkingToken(raw: string): ThinkingLevel | null {
    const lower = raw.trim().toLowerCase();
    if (lower === 'none' || lower === 'off' || lower === 'disabled') return 'off';
    if (lower === 'minimal' || lower === 'min') return 'minimal';
    if (lower === 'low') return 'low';
    if (lower === 'medium' || lower === 'med') return 'medium';
    if (lower === 'high') return 'high';
    if (
      lower === 'xhigh' ||
      lower === 'x-high' ||
      lower === 'x_high' ||
      lower === 'extra' ||
      lower === 'extra-high' ||
      lower === 'extra_high' ||
      lower === 'extra high'
    ) {
      return 'xhigh';
    }
    if (lower === 'max') return 'max';
    return null;
  }

  private extractThinkingLevelsFromConfig(options: SessionConfigOption[]): ThinkingLevel[] | undefined {
    const thoughtOpt = options.find(
      (o) =>
        o.category === 'thought_level' ||
        o.id === 'thought_level' ||
        o.id === 'reasoning_effort' ||
        o.id === 'effort'
    );
    if (!thoughtOpt) return undefined;
    const mapped = this.flattenOptionValues(thoughtOpt)
      .map((v) => this.normalizeThinkingToken(v))
      .filter((v): v is ThinkingLevel => v !== null);
    const sorted = sortThinkingLevels(mapped);
    return sorted.length > 0 ? sorted : undefined;
  }

  private normalizeReasoningEffort(efforts: unknown): ThinkingLevel[] | undefined {
    if (!Array.isArray(efforts)) return undefined;
    const mapped = efforts
      .filter((x): x is string => typeof x === 'string')
      .map((x) => this.normalizeThinkingToken(x))
      .filter((v): v is ThinkingLevel => v !== null);
    const sorted = sortThinkingLevels(mapped);
    return sorted.length > 0 ? sorted : undefined;
  }

  private ingestScannedConfigOptions(provider: ProviderConfig, options: SessionConfigOption[]): void {
    const scanOpts: ScanOptions = {};
    const modelOpt = options.find((o) => o.category === 'model' || o.id === 'model');
    if (!modelOpt || modelOpt.type !== 'select') return;

    const scannedThinking = this.extractThinkingLevelsFromConfig(options);

    for (const item of modelOpt.options) {
      if ('options' in item) {
        for (const sub of item.options) {
          upsertScannedModel({
            rawModelId: sub.value,
            providerId: provider.id,
            description: sub.description ?? undefined,
            thinkingLevels: scannedThinking,
            source: 'scanned',
          }, scanOpts);
        }
      } else {
        upsertScannedModel({
          rawModelId: item.value,
          providerId: provider.id,
          description: item.description ?? undefined,
          thinkingLevels: scannedThinking,
          source: 'scanned',
        }, scanOpts);
      }
    }
  }

  private appendBlock(message: ChatMessage, type: 'thought' | 'text', delta: string): void {
    const blocks: MessageBlock[] = message.blocks ? [...message.blocks] : [];
    const last = blocks[blocks.length - 1];
    if (last && (last.type === 'thought' || last.type === 'text') && last.type === type) {
      blocks[blocks.length - 1] = { ...last, text: last.text + delta };
    } else {
      blocks.push({
        id: `blk_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        type,
        text: delta,
      });
    }
    message.blocks = blocks;
  }

  private appendToolBlock(message: ChatMessage, toolCallId: string): void {
    const blocks: MessageBlock[] = message.blocks ? [...message.blocks] : [];
    if (!blocks.some((b) => b.type === 'tool_call' && b.toolCallId === toolCallId)) {
      blocks.push({
        id: `blk_tc_${toolCallId}`,
        type: 'tool_call',
        toolCallId,
      });
      message.blocks = blocks;
    }
  }

  private extractToolCallContent(
    session: LiveAcpSession,
    rawContent: unknown
  ): ToolCallContentPart[] | undefined {
    const items = Array.isArray(rawContent)
      ? rawContent
      : rawContent && typeof rawContent === 'object'
        ? [rawContent]
        : null;
    if (!items || items.length === 0) return undefined;

    const parts: ToolCallContentPart[] = [];
    const pushContentBlock = (block: Record<string, unknown>) => {
      if (block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
        parts.push({ type: 'text', text: block.text.slice(0, 24_000) });
      } else if (block.type === 'text' && typeof block.value === 'string' && block.value.length > 0) {
        parts.push({ type: 'text', text: block.value.slice(0, 24_000) });
      } else if (block.type === 'image' && typeof block.mimeType === 'string') {
        parts.push({
          type: 'image',
          mimeType: block.mimeType,
          text:
            typeof block.data === 'string' && block.data.length <= 200_000
              ? `data:${block.mimeType};base64,${block.data}`
              : undefined,
        });
      } else if (block.type === 'resource' && block.resource && typeof block.resource === 'object') {
        const res = block.resource as Record<string, unknown>;
        const uri = typeof res.uri === 'string' ? res.uri : '';
        const txt = typeof res.text === 'string' ? res.text : uri;
        if (txt) parts.push({ type: 'text', text: txt.slice(0, 24_000) });
      } else if (block.type === 'resource_link') {
        const name = typeof block.name === 'string' ? block.name : '';
        const desc = typeof block.description === 'string' ? block.description : '';
        const uri = typeof block.uri === 'string' ? block.uri : '';
        const base = name ? `${name}${uri ? ` (${uri})` : ''}` : uri;
        const label = desc && !base.includes(desc) ? (base ? `${desc} — ${base}` : desc) : base;
        if (label) parts.push({ type: 'text', text: label.slice(0, 24_000) });
      } else if (typeof block.text === 'string' && block.text.length > 0) {
        parts.push({ type: 'text', text: block.text.slice(0, 24_000) });
      }
    };

    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Record<string, unknown>;
      if (entry.type === 'content' && entry.content !== undefined) {
        if (typeof entry.content === 'string' && entry.content.length > 0) {
          parts.push({ type: 'text', text: entry.content.slice(0, 24_000) });
        } else if (Array.isArray(entry.content)) {
          for (const sub of entry.content) {
            if (sub && typeof sub === 'object') {
              pushContentBlock(sub as Record<string, unknown>);
            }
          }
        } else if (entry.content && typeof entry.content === 'object') {
          pushContentBlock(entry.content as Record<string, unknown>);
        }
      } else if (entry.type === 'diff' && typeof entry.path === 'string') {
        parts.push({
          type: 'diff',
          path: entry.path,
          oldText: typeof entry.oldText === 'string' ? entry.oldText.slice(0, 16_000) : null,
          newText: typeof entry.newText === 'string' ? entry.newText.slice(0, 16_000) : '',
        });
      } else if (entry.type === 'terminal' && typeof entry.terminalId === 'string') {
        const output =
          session.terminals.get(entry.terminalId)?.output ??
          session.releasedTerminalOutputs.get(entry.terminalId) ??
          '';
        parts.push({
          type: 'terminal',
          terminalId: entry.terminalId,
          text: output.slice(0, 24_000),
        });
      } else if (
        entry.type === 'text' ||
        entry.type === 'image' ||
        entry.type === 'resource' ||
        entry.type === 'resource_link'
      ) {
        pushContentBlock(entry);
      } else if (typeof entry.text === 'string' && entry.text.length > 0) {
        parts.push({ type: 'text', text: entry.text.slice(0, 24_000) });
      }
    }
    return parts.length > 0 ? parts : undefined;
  }

  private extractRawOutputFromUpdate(rawUpdate: Record<string, unknown>): unknown {
    if (rawUpdate.rawOutput !== undefined) return rawUpdate.rawOutput;
    if (rawUpdate.rawOutputs !== undefined) {
      if (Array.isArray(rawUpdate.rawOutputs)) {
        if (rawUpdate.rawOutputs.length === 1) return rawUpdate.rawOutputs[0];
        if (rawUpdate.rawOutputs.length > 1) return rawUpdate.rawOutputs;
      } else {
        return rawUpdate.rawOutputs;
      }
    }
    if (rawUpdate.result !== undefined) return rawUpdate.result;
    if (rawUpdate.output !== undefined) return rawUpdate.output;
    if (rawUpdate.structuredContent !== undefined) return rawUpdate.structuredContent;
    return undefined;
  }

  private enrichToolCallFromMcpHistory(conversationId: string, tool: ToolCallItem): void {
    if (tool.status !== 'completed' && tool.status !== 'failed') return;
    const hasNonLinkTextContent = Boolean(
      tool.content?.some((p) => {
        if (p.type !== 'text') return true;
        return Boolean(p.text && !p.text.includes('mcp_tool_output (file://'));
      })
    );
    const hasRawOutput =
      tool.rawOutput !== undefined &&
      tool.rawOutput !== null &&
      !(typeof tool.rawOutput === 'string' && tool.rawOutput.length === 0);
    if (hasNonLinkTextContent || hasRawOutput) return;

    const matched = consumeMcpToolExecution({
      conversationId,
      toolName: tool.name,
      toolTitle: tool.title,
      rawInput: tool.rawInput,
    });
    if (!matched) return;

    if (matched.contentParts.length > 0 && !hasNonLinkTextContent) {
      tool.content = matched.contentParts;
    }
    if (!hasRawOutput && matched.rawOutput !== undefined) {
      tool.rawOutput = matched.rawOutput;
    }
  }

  private handleSessionUpdate(session: LiveAcpSession, update: SessionUpdate): void {
    const turn = session.activeTurn;

    if (update.sessionUpdate === 'available_commands_update') {
      const cmds: AcpCommandInfo[] = update.availableCommands.map((c) => ({
        name: c.name,
        description: c.description,
        inputHint: c.input?.hint ?? null,
      }));
      session.state = { ...session.state, availableCommands: cmds };
      if (cmds.length > 0) {
        updateProviderCachedCommands(session.providerId, cmds);
      }
      this.emitState(session);
      return;
    }

    if (update.sessionUpdate === 'current_mode_update') {
      if (session.state.modes) {
        session.state = {
          ...session.state,
          modes: { ...session.state.modes, currentModeId: update.currentModeId },
        };
        this.emitState(session);
      }
      return;
    }

    const rawUpdate = update as unknown as Record<string, unknown>;
    if (rawUpdate.sessionUpdate === 'usage_update') {
      const used = typeof rawUpdate.used === 'number' ? rawUpdate.used : null;
      const size = typeof rawUpdate.size === 'number' ? rawUpdate.size : null;
      recordRuntimeContextUsage(session.conversationId, {
        usedTokens: used,
        contextWindowTokens: size,
        modelEntryId: session.modelEntryId,
        source: 'usage_update',
      });
      const usage = computeConversationContextUsage({
        conversationId: session.conversationId,
        userId: session.userId,
        userRole: session.userRole,
      });
      session.state = { ...session.state, contextUsage: usage };
      this.broadcast(session.conversationId, {
        type: 'context_usage',
        conversationId: session.conversationId,
        usage,
      });
      return;
    }

    if (!turn) return;

    if (update.sessionUpdate === 'agent_message_chunk') {
      if (update.content.type === 'text') {
        turn.message.content += update.content.text;
        this.appendBlock(turn.message, 'text', update.content.text);
        this.scheduleTurnSave(turn, false);
        this.broadcast(session.conversationId, {
          type: 'turn_delta',
          conversationId: session.conversationId,
          messageId: turn.messageId,
          deltaType: 'text',
          delta: update.content.text,
        });
      }
      return;
    }

    if (update.sessionUpdate === 'agent_thought_chunk') {
      if (update.content.type === 'text') {
        turn.message.thought = (turn.message.thought ?? '') + update.content.text;
        this.appendBlock(turn.message, 'thought', update.content.text);
        this.scheduleTurnSave(turn, false);
        this.broadcast(session.conversationId, {
          type: 'turn_delta',
          conversationId: session.conversationId,
          messageId: turn.messageId,
          deltaType: 'thought',
          delta: update.content.text,
        });
      }
      return;
    }

    if (update.sessionUpdate === 'plan') {
      const entries: PlanEntryItem[] = update.entries.map((e) => ({
        content: e.content,
        priority: normalizeTaskPriority(e.priority),
        status: normalizeTaskStatus(e.status),
      }));
      this.applyTurnPlanUpdate(session, turn, entries, `plan (${entries.length} steps)`);
      return;
    }

    if (update.sessionUpdate === 'plan_update') {
      const planObj = rawUpdate.plan as Record<string, unknown> | undefined;
      let entries: PlanEntryItem[] | null = null;
      const planId = typeof planObj?.planId === 'string' ? planObj.planId : undefined;
      if (planObj?.type === 'items' && Array.isArray(planObj.entries)) {
        entries = planObj.entries
          .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
          .map((e) => ({
            content: String(e.content ?? '').trim(),
            priority: normalizeTaskPriority(e.priority),
            status: normalizeTaskStatus(e.status),
            ...(planId ? { planId } : {}),
          }))
          .filter((e) => e.content.length > 0);
      } else if (planObj?.type === 'markdown' && typeof planObj.content === 'string') {
        entries = parseMarkdownPlanEntries(planObj.content, planId);
      }
      if (entries) {
        this.applyTurnPlanUpdate(session, turn, entries, `plan_update (${entries.length} tasks)`);
      }
      return;
    }

    if (update.sessionUpdate === 'plan_removed') {
      const planId = typeof rawUpdate.planId === 'string' ? rawUpdate.planId : undefined;
      const remaining = planId
        ? (turn.message.plan ?? []).filter((item) => item.planId !== planId)
        : [];
      this.applyTurnPlanUpdate(session, turn, remaining, 'plan_removed');
      return;
    }

    const metaTasks = extractTasksFromMeta(rawUpdate._meta);
    if (metaTasks) {
      this.applyTurnPlanUpdate(session, turn, metaTasks, `tasks (${metaTasks.length})`);
    }

    if (update.sessionUpdate === 'tool_call') {
      const content = this.extractToolCallContent(session, update.content);
      const rawOut = this.extractRawOutputFromUpdate(rawUpdate);
      const tools = turn.message.toolCalls ?? [];
      let tool = tools.find((t) => t.toolCallId === update.toolCallId);
      if (tool) {
        if (update.title) tool.title = update.title;
        if (update.name !== undefined) tool.name = update.name;
        if (update.kind) tool.kind = update.kind;
        if (update.status) tool.status = update.status as ToolCallItem['status'];
        if (update.rawInput !== undefined) tool.rawInput = update.rawInput;
        if (rawOut !== undefined) tool.rawOutput = rawOut;
        if (content) tool.content = content;
        if (Array.isArray(update.locations) && update.locations.length > 0) {
          tool.locations = update.locations.map((l) => ({ path: l.path, line: l.line }));
        }
      } else {
        tool = {
          toolCallId: update.toolCallId,
          title: update.title,
          name: update.name,
          kind: update.kind,
          status: (update.status as ToolCallItem['status']) ?? 'in_progress',
          rawInput: update.rawInput,
          rawOutput: rawOut,
          ...(content ? { content } : {}),
          locations: update.locations?.map((l) => ({ path: l.path, line: l.line })),
        };
        tools.push(tool);
      }
      this.enrichToolCallFromMcpHistory(session.conversationId, tool);
      turn.message.toolCalls = tools;
      this.appendToolBlock(turn.message, tool.toolCallId);
      this.scheduleTurnSave(turn, true);
      this.broadcast(session.conversationId, {
        type: 'tool_call_update',
        conversationId: session.conversationId,
        messageId: turn.messageId,
        toolCall: tool,
      });
      const extracted = extractTasksFromToolCall(
        tool.name || tool.title,
        tool.rawInput,
        turn.message.plan ?? []
      );
      if (extracted) {
        this.applyTurnPlanUpdate(session, turn, extracted, `tasks from ${tool.name || tool.title}`);
      }
      this.addTrace(session, 'agent->client', 'session/update', `tool_call: ${tool.title}`);
      return;
    }

    if (update.sessionUpdate === 'tool_call_update') {
      const tools = turn.message.toolCalls ?? [];
      let existing = tools.find((t) => t.toolCallId === update.toolCallId);
      if (!existing) {
        existing = {
          toolCallId: update.toolCallId,
          title: update.title ?? update.name ?? update.toolCallId,
          name: update.name,
          kind: update.kind ?? undefined,
          status: (update.status as ToolCallItem['status']) ?? 'in_progress',
        };
        tools.push(existing);
      }
      if (update.title) existing.title = update.title;
      if (update.name !== undefined) existing.name = update.name;
      if (update.kind) existing.kind = update.kind;
      if (update.status) existing.status = update.status as ToolCallItem['status'];
      if (update.rawInput !== undefined) existing.rawInput = update.rawInput;
      const rawOut = this.extractRawOutputFromUpdate(rawUpdate);
      if (rawOut !== undefined) existing.rawOutput = rawOut;
      const content = this.extractToolCallContent(session, update.content);
      if (content) existing.content = content;
      if (Array.isArray(update.locations) && update.locations.length > 0) {
        existing.locations = update.locations.map((l) => ({ path: l.path, line: l.line }));
      }
      this.enrichToolCallFromMcpHistory(session.conversationId, existing);
      turn.message.toolCalls = tools;
      this.appendToolBlock(turn.message, existing.toolCallId);
      this.scheduleTurnSave(turn, true);
      this.broadcast(session.conversationId, {
        type: 'tool_call_update',
        conversationId: session.conversationId,
        messageId: turn.messageId,
        toolCall: existing,
      });
      const extracted = extractTasksFromToolCall(
        existing.name || existing.title,
        existing.rawInput,
        turn.message.plan ?? []
      );
      if (extracted) {
        this.applyTurnPlanUpdate(
          session,
          turn,
          extracted,
          `tasks from ${existing.name || existing.title}`
        );
      }
    }
  }

  private applyTurnPlanUpdate(
    session: LiveAcpSession,
    turn: NonNullable<LiveAcpSession['activeTurn']>,
    entries: PlanEntryItem[],
    traceLabel: string
  ): void {
    turn.message.plan = entries;
    this.scheduleTurnSave(turn, true);
    this.broadcast(session.conversationId, {
      type: 'plan_update',
      conversationId: session.conversationId,
      messageId: turn.messageId,
      plan: entries,
    });
    this.addTrace(session, 'agent->client', 'session/update', traceLabel, entries);
  }

  private resolveTargetAgentMode(
    modes: AcpModeState | null | undefined,
    permissionPolicy: PermissionPolicy,
    dockerMode: boolean
  ): string | null {
    if (!modes || !isAgentPermissionModeList(modes.availableModes)) return null;
    if (permissionPolicy === 'auto-all') {
      return resolveModeIdForPermissionPolicy(modes.availableModes, 'auto-all');
    }
    if (
      permissionPolicy === 'ask' &&
      derivePermissionPolicyForMode(modes.currentModeId, 'ask') === 'auto-all' &&
      !(dockerMode && modes.currentModeId === 'agent-full-access')
    ) {
      return (
        modes.availableModes.find((m) => {
          const lower = m.id.trim().toLowerCase();
          return lower === 'default' || lower === 'ask';
        })?.id ?? null
      );
    }
    return null;
  }

  private async handlePermissionRequest(
    session: LiveAcpSession,
    params: {
      sessionId: string;
      toolCall: {
        toolCallId: string;
        title?: string | null;
        name?: string | null;
        kind?: string | null;
        rawInput?: unknown;
      };
      options: Array<{ optionId: string; name: string; kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always' }>;
    }
  ): Promise<RequestPermissionResponse> {
    const isReadKind = params.toolCall.kind === 'read' || params.toolCall.kind === 'search';
    if (
      session.permissionPolicy === 'auto-all' ||
      (session.permissionPolicy === 'auto-read' && isReadKind)
    ) {
      const allowOpt =
        params.options.find((o) => o.kind === 'allow_once') ??
        params.options.find((o) => o.kind === 'allow_always');
      if (allowOpt) {
        return { outcome: { outcome: 'selected', optionId: allowOpt.optionId } };
      }
    }

    const requestId = `perm_${Math.random().toString(36).slice(2, 10)}`;
    const messageId = session.activeTurn?.messageId ?? '';
    const permItem: PermissionRequestItem = {
      requestId,
      sessionId: params.sessionId,
      toolCall: {
        toolCallId: params.toolCall.toolCallId,
        title: params.toolCall.title,
        name: params.toolCall.name,
        kind: params.toolCall.kind,
        rawInput: params.toolCall.rawInput,
      },
      options: params.options,
      status: 'pending',
    };

    if (session.activeTurn) {
      const perms = session.activeTurn.message.permissions ?? [];
      perms.push(permItem);
      session.activeTurn.message.permissions = perms;
      this.scheduleTurnSave(session.activeTurn, true);
    }

    const decisionPromise = new Promise<RequestPermissionResponse>((resolvePromise) => {
      session.pendingPermissions.set(requestId, {
        requestId,
        messageId,
        resolve: resolvePromise,
      });
    });

    this.broadcast(session.conversationId, {
      type: 'permission_request',
      conversationId: session.conversationId,
      messageId,
      permission: permItem,
    });

    return decisionPromise;
  }

  resolvePermission(
    conversationId: string,
    requestId: string,
    optionId?: string,
    cancelled?: boolean
  ): boolean {
    const session = this.sessions.get(conversationId);
    if (!session) return false;
    const pending = session.pendingPermissions.get(requestId);
    if (!pending) return false;
    session.pendingPermissions.delete(requestId);

    const status = cancelled || !optionId ? 'cancelled' : 'resolved';
    if (session.activeTurn?.message.permissions) {
      const target = session.activeTurn.message.permissions.find((p) => p.requestId === requestId);
      if (target) {
        target.status = status;
        target.selectedOptionId = optionId;
      }
      this.scheduleTurnSave(session.activeTurn, true);
    }

    this.broadcast(conversationId, {
      type: 'permission_resolved',
      conversationId,
      messageId: pending.messageId,
      requestId,
      status,
      selectedOptionId: optionId,
    });

    if (status === 'cancelled' || !optionId) {
      pending.resolve({ outcome: { outcome: 'cancelled' } });
    } else {
      pending.resolve({ outcome: { outcome: 'selected', optionId } });
    }
    return true;
  }

  attachArtifactToActiveTurn(conversationId: string, artifactId: string): string | null {
    const session = this.sessions.get(conversationId);
    const turn = session?.activeTurn;
    if (!turn) return null;
    const blocks: MessageBlock[] = turn.message.blocks ? [...turn.message.blocks] : [];
    const blockId = `blk_art_${artifactId}_${Date.now().toString(36)}`;
    blocks.push({
      id: blockId,
      type: 'artifact',
      artifactId,
    });
    turn.message.blocks = blocks;
    saveMessage(turn.message);
    return turn.messageId;
  }

  private async rotateAccountForRateLimit(params: {
    conversationId: string;
    userId: string;
    provider: ProviderConfig;
    modelEntry: ModelEntry;
    failedAccount: ProviderAccount;
    errorText: string;
    assistantMessage: ChatMessage;
  }): Promise<ProviderAccount | null> {
    await this.closeActiveAcpProcess(params.conversationId);
    const nextAcc = await handleRateLimitAndRotate(
      params.provider,
      params.failedAccount,
      params.errorText,
      (notice, progressPct) => {
        this.broadcast(params.conversationId, {
          type: 'session_state',
          state: {
            conversationId: params.conversationId,
            status: 'connecting',
            containerStatus: 'ready',
            progress: {
              step: 'harness',
              progress: progressPct,
              label: notice,
            },
            notice,
          },
        });
      },
      params.modelEntry
    );
    if (!nextAcc) return null;

    updateConversation(params.conversationId, params.userId, { acpSessionId: null });
    params.assistantMessage.content = '';
    params.assistantMessage.thought = '';
    params.assistantMessage.blocks = [];
    params.assistantMessage.toolCalls = [];
    params.assistantMessage.plan = [];
    params.assistantMessage.stopReason = undefined;
    params.assistantMessage.error = undefined;
    params.assistantMessage.isStreaming = true;
    saveMessage(params.assistantMessage);
    this.broadcast(params.conversationId, {
      type: 'message_snapshot',
      message: params.assistantMessage,
      replace: true,
    });
    return nextAcc;
  }

  async runPrompt(params: {
    conversationId: string;
    userId: string;
    userRole?: UserRole;
    provider: ProviderConfig;
    modelEntry: ModelEntry;
    agent?: AgentConfig | null;
    permissionPolicy: PermissionPolicy;
    thinkingLevel?: ThinkingLevel | null;
    promptText: string;
    attachments?: ChatAttachment[];
    assistantMessage: ChatMessage;
  }): Promise<void> {
    let account = selectActiveAccountForModel(params.provider.id, params.modelEntry);
    let skipSessionLoad = false;
    const maxAttempts = Math.min(
      8,
      Math.max(
        3,
        listProviderAccounts(params.provider.id, true).filter((a) => a.status === 'active').length + 1
      )
    );
    const convBeforeRun = getConversationInternal(params.conversationId);
    const run: ActivePromptRun = {
      id: Symbol('prompt-run'),
      controller: new AbortController(),
      cancelled: false,
      inSetup: true,
      prevContainerStatus: convBeforeRun?.containerStatus ?? 'none',
      prevContainerName: convBeforeRun?.containerName ?? null,
      containerCreatedByRun: null,
      containerStartedByRun: null,
    };
    const setupContext: ActiveSetupContext = {
      signal: run.controller.signal,
      isCancelled: () => run.cancelled,
      onContainerCreated: (containerName) => {
        run.containerCreatedByRun = containerName;
      },
      onContainerStarted: (containerName) => {
        run.containerStartedByRun = containerName;
      },
      onContainerRemoved: (containerName) => {
        if (run.containerStartedByRun === containerName) {
          run.containerStartedByRun = null;
        }
        if (run.containerCreatedByRun === containerName) {
          run.containerCreatedByRun = null;
        }
        if (run.prevContainerName === containerName) {
          run.prevContainerName = null;
          run.prevContainerStatus = 'none';
        }
        updateConversation(params.conversationId, params.userId, {
          containerName: null,
          containerStatus: 'none',
        });
      },
    };
    this.clearContainerReconciliations(params.conversationId);
    this.activeRuns.set(params.conversationId, run);
    this.activePromptRuns.add(params.conversationId);
    this.touchConversationActivity(params.conversationId);
    this.syncRunningStatus(params.conversationId, params.userId);

    try {
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
          if (run.cancelled) throw new SetupCancelledError();
          run.inSetup = true;
          const syncedSkills = syncUserSkillsToWorkspace({
            userId: params.userId,
            userRole: params.userRole ?? 'user',
            conversationId: params.conversationId,
          });
          if (syncedSkills.length > 0) {
            const wsDir = getUserWorkspaceDir(params.userId, params.conversationId);
            chownRecursiveBestEffort(resolve(wsDir, '.agents'), SANDBOX_UID, SANDBOX_GID, 0o775);
            chownRecursiveBestEffort(resolve(wsDir, '.claude'), SANDBOX_UID, SANDBOX_GID, 0o775);
          }
          if (params.agent) {
            const syncedPaths = syncAgentFilesToWorkspace({
              agentId: params.agent.id,
              userId: params.userId,
              conversationId: params.conversationId,
            });
            if (syncedPaths.length > 0) {
              const wsAgentDir = resolve(
                getUserWorkspaceDir(params.userId, params.conversationId),
                'agent-files'
              );
              chownRecursiveBestEffort(wsAgentDir, SANDBOX_UID, SANDBOX_GID, 0o775);
            }
          }
          if (run.cancelled) throw new SetupCancelledError();
          const session = await this.ensureSession({
            conversationId: params.conversationId,
            userId: params.userId,
            userRole: params.userRole,
            provider: params.provider,
            modelEntry: params.modelEntry,
            agent: params.agent,
            account,
            permissionPolicy: params.permissionPolicy,
            thinkingLevel: params.thinkingLevel,
            skipSessionLoad,
            setupContext,
          });
          if (run.cancelled) throw new SetupCancelledError();
          skipSessionLoad = false;
          run.inSetup = false;

          session.activeTurn = {
            messageId: params.assistantMessage.id,
            message: params.assistantMessage,
            cancelled: false,
            saveTimer: null,
          };

          session.state = { ...session.state, status: 'streaming', notice: null, error: null };
          this.emitState(session);

          const convForReplay = getConversationInternal(params.conversationId);
          const compactedBefore = convForReplay?.compactedBeforeAt ?? 0;
          const priorHistory: Array<{ role: 'user' | 'assistant'; content: string }> = [];
          if (session.historyNeedsReplay) {
            if (convForReplay?.compactionSummary?.trim()) {
              priorHistory.push({
                role: 'assistant',
                content: `[Compacted summary of earlier conversation]\n${convForReplay.compactionSummary.trim()}`,
              });
            }
            const pastMsgs = listUserMessages(params.conversationId, params.userId).filter(
              (m) =>
                m.id !== params.assistantMessage.id &&
                !m.isStreaming &&
                m.createdAt > compactedBefore &&
                m.createdAt < params.assistantMessage.createdAt - 1 &&
                (m.content.trim().length > 0 || (m.attachments?.length ?? 0) > 0)
            );
            let totalChars = 0;
            const selectedReversed: Array<{ role: 'user' | 'assistant'; content: string }> = [];
            for (let i = pastMsgs.length - 1; i >= 0 && selectedReversed.length < 30; i -= 1) {
              const m = pastMsgs[i];
              const attNote =
                m.attachments && m.attachments.length > 0
                  ? `\n[Attachments: ${m.attachments.map((a) => `${a.name} (/workspace/${a.workspacePath})`).join(', ')}]`
                  : '';
              const clipped = `${m.content.trim()}${attNote}`.trim().slice(0, 6000);
              if (totalChars + clipped.length > 28_000 && selectedReversed.length > 0) break;
              totalChars += clipped.length;
              selectedReversed.push({ role: m.role, content: clipped });
            }
            priorHistory.push(...selectedReversed.reverse());
            session.historyNeedsReplay = false;
          }

          const preparedAttachments = prepareAttachmentContextForPrompt({
            userId: params.userId,
            conversationId: params.conversationId,
            attachments: params.attachments,
          });
          const promptWithAttachmentText =
            [params.promptText.trim(), preparedAttachments.textSection].filter(Boolean).join('\n\n') ||
            'Please examine the attached file(s).';

          const isSandbox = params.provider.id === 'ensemble-sandbox';
          let userTurnText = promptWithAttachmentText;
          if (!isSandbox && priorHistory.length > 0) {
            const transcript = priorHistory
              .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`)
              .join('\n\n');
            userTurnText = `[Restored conversation history from earlier in this chat]\n${transcript}\n\n[Current user message]\n${promptWithAttachmentText}`;
          }

          const includeArtifactGuidance = Boolean(
            getSiteSettings().ensembleMcpEnabled &&
              getSiteSettings().artifactsEnabled &&
              (!params.agent || params.agent.enabledTools.artifacts)
          );
          const includePortGuidance = Boolean(
            getSiteSettings().ensembleMcpEnabled &&
              getSiteSettings().portForwardingEnabled &&
              (!params.agent || params.agent.enabledTools.ports)
          );
          const workspaceGuidance =
            !isSandbox && !session.workspaceGuidanceSent
              ? `Important workspace rule: The only files the user can access, preview, open, or see embedded in chat are inside the workspace directory (${session.containerCwd}). If you create or save any file or image outside ${session.containerCwd} (for example in /tmp), move or copy it into ${session.containerCwd} first before linking or embedding it.${
                  includeArtifactGuidance
                    ? ' Artifacts: Whenever the user asks to create, show, open, or display an artifact (HTML apps, React JSX/TSX, SVG, Mermaid diagrams, Markdown reports, CSV tables, or standalone code), call the Ensemble MCP `present_artifact` tool (passing `title` and `content` directly, or `path` to an existing `/workspace` file) so it opens in the side-by-side Artifact viewer instead of pasting the full content directly into chat.'
                    : ''
                }${
                  includePortGuidance
                    ? ' Background servers & expose_port: When running a web server or long-lived app inside the container, bind to 0.0.0.0 and launch it in a detached session with `setsid -f <cmd> >/tmp/server.log 2>&1 </dev/null` (do NOT use `nohup ... &`, `IsDaemon: true`, or plain `&`, because they stay in the command process group and get killed when your command or turn ends). Verify it is still listening in a separate command, then call `expose_port` and share the returned `url`.'
                    : ''
                }`
              : '';
          const agentContext =
            !session.workspaceGuidanceSent && params.agent
              ? buildAgentContextAddon({ agent: params.agent, workspaceCwd: session.containerCwd })
              : '';
          const skillsContext = !session.workspaceGuidanceSent
            ? buildSkillsContextAddon({
                userId: params.userId,
                userRole: session.userRole,
                workspaceCwd: session.containerCwd,
              })
            : '';
          const convForProject = getConversationInternal(params.conversationId);
          const projectContext =
            !session.workspaceGuidanceSent && convForProject?.projectId
              ? buildProjectContextAddon({
                  userId: params.userId,
                  projectId: convForProject.projectId,
                  workspaceCwd: session.containerCwd,
                })
              : '';
          session.workspaceGuidanceSent = true;

          const rawDeviceContext = buildDeviceContextAddon({
            userId: params.userId,
            conversationId: params.conversationId,
          });
          let deviceContext = rawDeviceContext;
          if (rawDeviceContext) {
            session.hadAttachedDevices = true;
          } else if (session.hadAttachedDevices) {
            session.hadAttachedDevices = false;
            deviceContext = buildDeviceDetachedNote();
          }

          const combinedSystem = [
            params.modelEntry.systemPrompt?.trim() || '',
            workspaceGuidance,
            agentContext,
            skillsContext,
            projectContext,
            deviceContext,
          ]
            .filter(Boolean)
            .join('\n\n');

          const finalPrompt = combinedSystem
            ? `[System instructions]\n${combinedSystem}\n\n[User message]\n${userTurnText}`
            : userTurnText;

          const promptBlocks = buildAcpPromptBlocks({
            finalPrompt,
            binaries: preparedAttachments.binaries,
            isSandbox,
            promptCapabilities: session.promptCapabilities,
          });

          const sandboxAttachments = isSandbox
            ? preparedAttachments.binaries
                .filter((b) => Boolean(b.base64Data))
                .map((b) => ({
                  name: b.name,
                  mimeType: b.mimeType,
                  category: b.category,
                  containerPath: b.containerPath,
                  base64Data: b.base64Data!,
                }))
            : undefined;

          const res = await session.connection.agent.request(AGENT_METHODS.session_prompt, {
            sessionId: session.acpSessionId,
            prompt: promptBlocks,
            _meta: {
              ensemble: {
                model: params.modelEntry.rawModelId,
                systemPrompt:
                  [
                    params.modelEntry.systemPrompt?.trim() || '',
                    agentContext,
                    skillsContext,
                    projectContext,
                    deviceContext,
                  ]
                    .filter(Boolean)
                    .join('\n\n') || undefined,
                temperature: params.modelEntry.temperature ?? undefined,
                rawUserPrompt: promptWithAttachmentText,
                attachments: sandboxAttachments && sandboxAttachments.length > 0 ? sandboxAttachments : undefined,
                history: isSandbox && priorHistory.length > 0 ? priorHistory : undefined,
                agentTools: params.agent?.enabledTools,
              },
            },
          } as never);

          if (session.activeTurn?.saveTimer) {
            clearTimeout(session.activeTurn.saveTimer);
            session.activeTurn.saveTimer = null;
          }

          if (
            account &&
            !session.activeTurn?.cancelled &&
            isRateLimitResponseText(
              params.assistantMessage.content,
              params.assistantMessage.toolCalls?.length ?? 0
            )
          ) {
            const nextAcc = await this.rotateAccountForRateLimit({
              conversationId: params.conversationId,
              userId: params.userId,
              provider: params.provider,
              modelEntry: params.modelEntry,
              failedAccount: account,
              errorText: params.assistantMessage.content,
              assistantMessage: params.assistantMessage,
            });
            if (nextAcc) {
              account = nextAcc;
              skipSessionLoad = true;
              continue;
            }
          }

          const rawResUsage = (res as unknown as {
            usage?: {
              inputTokens?: number;
              outputTokens?: number;
              cachedReadTokens?: number;
              totalTokens?: number;
            };
          }).usage;
          if (rawResUsage) {
            const hasInput = typeof rawResUsage.inputTokens === 'number';
            const inputCtx = hasInput
              ? rawResUsage.inputTokens! +
                (rawResUsage.cachedReadTokens ?? 0) +
                (rawResUsage.outputTokens ?? 0)
              : typeof rawResUsage.totalTokens === 'number'
                ? rawResUsage.totalTokens
                : 0;
            if (inputCtx > 0) {
              recordRuntimeContextUsage(params.conversationId, {
                usedTokens: inputCtx,
                modelEntryId: session.modelEntryId,
                source: 'prompt_result',
              });
            }
          }

          params.assistantMessage.stopReason = res.stopReason;
          params.assistantMessage.isStreaming = false;
          saveMessage(params.assistantMessage);

          const latestUsage = computeConversationContextUsage({
            conversationId: params.conversationId,
            userId: params.userId,
            userRole: session.userRole,
          });
          session.activeTurn = null;
          session.state = { ...session.state, status: 'ready', contextUsage: latestUsage };
          this.emitState(session);
          this.broadcast(params.conversationId, {
            type: 'context_usage',
            conversationId: params.conversationId,
            usage: latestUsage,
          });

          this.broadcast(params.conversationId, {
            type: 'turn_complete',
            conversationId: params.conversationId,
            messageId: params.assistantMessage.id,
            stopReason: res.stopReason,
          });
          return;
        } catch (err) {
          const activeSession = this.sessions.get(params.conversationId);
          const wasCancelled =
            run.cancelled ||
            err instanceof SetupCancelledError ||
            Boolean(activeSession?.activeTurn?.cancelled);
          const errMsg = err instanceof Error ? err.message : String(err);
          if (!wasCancelled) {
            const combinedRateLimitText = [
              errMsg,
              activeSession?.stderrBuffer ?? '',
              params.assistantMessage.content,
            ]
              .filter(Boolean)
              .join('\n');
            if (account && isRateLimitError(combinedRateLimitText)) {
              const nextAcc = await this.rotateAccountForRateLimit({
                conversationId: params.conversationId,
                userId: params.userId,
                provider: params.provider,
                modelEntry: params.modelEntry,
                failedAccount: account,
                errorText: combinedRateLimitText,
                assistantMessage: params.assistantMessage,
              });
              if (run.cancelled) {
                // Stop arrived during account rotation wait; finalize cleanly below.
              } else if (nextAcc) {
                account = nextAcc;
                skipSessionLoad = true;
                continue;
              }
            }
          }

          const effectiveCancelled = wasCancelled || run.cancelled;
          if (activeSession?.activeTurn?.saveTimer) {
            clearTimeout(activeSession.activeTurn.saveTimer);
            activeSession.activeTurn.saveTimer = null;
          }

          if (effectiveCancelled) {
            const hadActiveProgress = this.activeProgress.has(params.conversationId);
            const isCurrentRun = this.activeRuns.get(params.conversationId) === run;

            let reconcileAfterFinally: { containerName: string; action: 'remove' | 'stop' } | null = null;

            if (isCurrentRun && run.inSetup) {
              if (activeSession && !activeSession.activeTurn) {
                await this.closeActiveAcpProcess(params.conversationId);
              } else {
                revokeConversationGateways(params.conversationId);
                closeConversationMcpTransports(params.conversationId);
                clearConversationMcpToolHistory(params.conversationId);
              }

              if (run.containerCreatedByRun) {
                const targetName = run.containerCreatedByRun;
                updateConversation(params.conversationId, params.userId, {
                  containerName: null,
                  containerStatus: 'none',
                });
                if (isDockerAvailable()) {
                  await this.removeContainerByName(targetName).catch(() => {});
                  reconcileAfterFinally = { containerName: targetName, action: 'remove' };
                }
              } else if (run.containerStartedByRun) {
                const targetName = run.containerStartedByRun;
                updateConversation(params.conversationId, params.userId, {
                  containerStatus: 'stopped',
                });
                if (isDockerAvailable()) {
                  await this.stopContainerByName(targetName).catch(() => {});
                  reconcileAfterFinally = { containerName: targetName, action: 'stop' };
                }
              } else {
                const convAfter = getConversationInternal(params.conversationId);
                if (
                  convAfter &&
                  (convAfter.containerStatus === 'provisioning' ||
                    convAfter.containerStatus === 'starting' ||
                    convAfter.containerStatus === 'initializing')
                ) {
                  const restoredStatus =
                    run.prevContainerStatus === 'provisioning' ||
                    run.prevContainerStatus === 'starting' ||
                    run.prevContainerStatus === 'initializing'
                      ? convAfter.containerName
                        ? 'stopped'
                        : 'none'
                      : run.prevContainerStatus;
                  updateConversation(params.conversationId, params.userId, {
                    containerStatus: restoredStatus,
                    ...(restoredStatus === 'none' && !run.prevContainerName ? { containerName: null } : {}),
                  });
                }
              }
            }

            if (reconcileAfterFinally) {
              this.scheduleAbortedContainerReconciliation({
                conversationId: params.conversationId,
                userId: params.userId,
                containerName: reconcileAfterFinally.containerName,
                action: reconcileAfterFinally.action,
              });
            }

            if (isCurrentRun && (run.inSetup || hadActiveProgress)) {
              this.emitProgress(params.conversationId, {
                step: 'stopped',
                progress: 0,
                label: 'Stopped',
              });
            }

            const remainingSession = this.sessions.get(params.conversationId);
            if (remainingSession) {
              remainingSession.activeTurn = null;
              remainingSession.state = {
                ...remainingSession.state,
                status: 'ready',
                progress: null,
                notice: null,
                error: null,
              };
              this.emitState(remainingSession);
            } else if (isCurrentRun) {
              const convAfter = getConversationInternal(params.conversationId);
              this.broadcast(params.conversationId, {
                type: 'session_state',
                state: {
                  conversationId: params.conversationId,
                  status: 'idle',
                  containerStatus: convAfter?.containerStatus ?? 'none',
                  containerName: convAfter?.containerName ?? null,
                  progress: null,
                  notice: null,
                  error: null,
                },
              });
            }
          } else if (activeSession) {
            activeSession.activeTurn = null;
            activeSession.state = { ...activeSession.state, status: 'error', error: errMsg };
            this.emitState(activeSession);
          }

          params.assistantMessage.stopReason = effectiveCancelled ? 'cancelled' : undefined;
          params.assistantMessage.error = effectiveCancelled ? undefined : errMsg;
          params.assistantMessage.isStreaming = false;
          saveMessage(params.assistantMessage);

          this.broadcast(params.conversationId, {
            type: 'turn_complete',
            conversationId: params.conversationId,
            messageId: params.assistantMessage.id,
            stopReason: params.assistantMessage.stopReason,
            error: params.assistantMessage.error,
          });
          return;
        }
      }
    } finally {
      if (this.activeRuns.get(params.conversationId) === run) {
        this.activeRuns.delete(params.conversationId);
        this.activePromptRuns.delete(params.conversationId);
      }
      this.touchConversationActivity(params.conversationId);
      this.syncRunningStatus(params.conversationId, params.userId);
    }
  }

  async cancelTurn(conversationId: string): Promise<void> {
    const run = this.activeRuns.get(conversationId);
    if (run) {
      run.cancelled = true;
      run.controller.abort(new SetupCancelledError());
    }
    const session = this.sessions.get(conversationId);
    if (session) {
      if (session.activeTurn) session.activeTurn.cancelled = true;
      cancelDeviceCallsForConversation(session.userId, conversationId, 'turn_cancelled');
      for (const perm of session.pendingPermissions.values()) {
        perm.resolve({ outcome: { outcome: 'cancelled' } });
      }
      session.pendingPermissions.clear();
    }
    if (run && (!session || !session.activeTurn || !session.acpSessionId)) {
      if (session) {
        await this.closeActiveAcpProcess(conversationId);
      }
      return;
    }
    if (!session) return;
    try {
      await session.connection.agent.notify(AGENT_METHODS.session_cancel, {
        sessionId: session.acpSessionId,
      });
    } catch {
      // ignore
    }
  }

  updateSessionPermissionPolicy(conversationId: string, permissionPolicy: PermissionPolicy): void {
    const session = this.sessions.get(conversationId);
    if (!session) return;
    session.permissionPolicy = permissionPolicy;
    if (session.state.permissionPolicy !== permissionPolicy) {
      session.state = { ...session.state, permissionPolicy };
      this.emitState(session);
    }
  }

  async setMode(conversationId: string, modeId: string): Promise<void> {
    const session = this.sessions.get(conversationId);
    if (!session) return;
    await session.connection.agent.request(AGENT_METHODS.session_set_mode, {
      sessionId: session.acpSessionId,
      modeId,
    });
    if (session.state.modes) {
      let nextPolicy = session.permissionPolicy;
      if (isAgentPermissionModeList(session.state.modes.availableModes)) {
        nextPolicy = derivePermissionPolicyForMode(modeId, session.permissionPolicy);
        if (nextPolicy !== session.permissionPolicy) {
          session.permissionPolicy = nextPolicy;
          updateConversation(conversationId, session.userId, { permissionPolicy: nextPolicy });
        }
      }
      session.state = {
        ...session.state,
        permissionPolicy: nextPolicy,
        modes: { ...session.state.modes, currentModeId: modeId },
      };
      this.emitState(session);
    }
  }

  async setThinkingLevel(conversationId: string, thinkingLevel: ThinkingLevel | null): Promise<void> {
    const session = this.sessions.get(conversationId);
    if (!session) return;
    session.thinkingLevel = thinkingLevel;
    session.state = { ...session.state, thinkingLevel };
    this.emitState(session);
    if (thinkingLevel && session.thoughtConfigOptionId) {
      const matched =
        this.matchThinkingOption(thinkingLevel, session.thoughtOptionValues) ?? thinkingLevel;
      await session.connection.agent
        .request(AGENT_METHODS.session_set_config_option, {
          sessionId: session.acpSessionId,
          configId: session.thoughtConfigOptionId,
          value: matched,
        } as never)
        .catch(() => {});
    }
  }

  async closeActiveAcpProcess(conversationId: string): Promise<void> {
    revokeConversationGateways(conversationId);
    closeConversationMcpTransports(conversationId);
    clearConversationMcpToolHistory(conversationId);
    const session = this.sessions.get(conversationId);
    if (!session) return;
    cancelDeviceCallsForConversation(session.userId, conversationId, 'turn_cancelled');
    if (session.activeTurn?.saveTimer) {
      clearTimeout(session.activeTurn.saveTimer);
      session.activeTurn.saveTimer = null;
      saveMessage(session.activeTurn.message);
    }
    this.sessions.delete(conversationId);
    this.syncRunningStatus(conversationId, session.userId);
    for (const perm of session.pendingPermissions.values()) {
      perm.resolve({ outcome: { outcome: 'cancelled' } });
    }
    session.pendingPermissions.clear();
    try {
      session.connection.close();
    } catch {
      // ignore
    }
    destroyChild(session.child);
  }

  /**
   * Resets the live ACP harness session and clears the persisted acpSessionId so a
   * truncated/regenerated conversation starts a clean context with only remaining messages.
   */
  async resetConversationSession(conversationId: string, userId: string): Promise<void> {
    clearRuntimeContextUsage(conversationId);
    await this.closeActiveAcpProcess(conversationId);
    const updated = updateConversation(conversationId, userId, { acpSessionId: null });
    if (updated) {
      this.broadcast(conversationId, { type: 'conversation_updated', conversation: updated });
    }
  }

  /** Stops the chat's container and schedules removal after admin retention TTL (default 6h). */
  async endChatSession(conversationId: string, userId: string): Promise<void> {
    this.clearContainerReconciliations(conversationId);
    await this.closeActiveAcpProcess(conversationId);
    await closeConversationSocketServer(conversationId);
    const conv = getConversationInternal(conversationId);
    if (!conv || conv.userId !== userId) return;

    const settings = getSiteSettings();
    const now = Date.now();
    const retentionHours = Math.max(0, Number(settings.containerRetentionHours ?? 0));
    const removeImmediately = retentionHours === 0;
    const removeAfterAt = now + retentionHours * 3_600_000;

    if (conv.containerName && isDockerAvailable()) {
      if (removeImmediately) {
        await this.removeContainerByName(conv.containerName);
      } else {
        await this.stopContainerByName(conv.containerName);
      }
    }

    for (const pf of listAllPortForwards()) {
      if (pf.conversationId === conversationId && pf.status === 'active') {
        updatePortForward(pf.id, { status: 'stopped' });
      }
    }

    const nextContainerName = removeImmediately ? null : conv.containerName;
    const nextContainerStatus = removeImmediately
      ? 'none'
      : conv.containerName
        ? 'stopped'
        : 'none';
    const updated = updateConversation(conversationId, userId, {
      containerName: nextContainerName,
      containerStatus: nextContainerStatus,
      endedAt: now,
      removeAfterAt: !removeImmediately && conv.containerName ? removeAfterAt : null,
    });

    if (updated) {
      this.broadcast(conversationId, { type: 'conversation_updated', conversation: updated });
    }
    this.broadcast(conversationId, {
      type: 'session_state',
      state: {
        conversationId,
        status: 'stopped',
        containerStatus: nextContainerStatus,
        containerName: nextContainerName,
      },
    });
  }

  /** Immediately removes container when deleting a conversation permanently. */
  async destroyConversationContainer(conversationId: string): Promise<void> {
    this.clearContainerReconciliations(conversationId);
    await this.closeActiveAcpProcess(conversationId);
    await closeConversationSocketServer(conversationId);
    const conv = getConversationInternal(conversationId);
    if (conv?.containerName && isDockerAvailable()) {
      await this.removeContainerByName(conv.containerName);
    }
    removeConversationSocketDir(conversationId);
  }

  async closeAll(): Promise<void> {
    const ids = Array.from(this.sessions.keys());
    await Promise.all(ids.map((id) => this.closeActiveAcpProcess(id)));
  }

  /** Scans a single API endpoint/account (OpenAI-compatible, Anthropic, or Gemini) for models. */
  async scanAccountModels(accountId: string, scanOpts: ScanOptions = {}): Promise<{ added: ModelEntry[]; error?: string }> {
    const account = getProviderAccount(accountId, true);
    if (!account) return { added: [], error: 'API account not found' };
    const provider = getProvider(account.providerId);
    if (!provider) return { added: [], error: 'Provider not found' };

    const fmt = account.apiFormat || 'openai-compatible';
    const rawBase = (account.baseUrl || provider.baseUrl || '').trim().replace(/\/+$/, '');
    const defaultBase =
      fmt === 'anthropic'
        ? 'https://api.anthropic.com'
        : fmt === 'gemini'
          ? 'https://generativelanguage.googleapis.com'
          : 'https://api.openai.com/v1';
    const base = rawBase || defaultBase;

    const openCodeGroup = /opencode\.ai\/(zen|inference)\/go\b/i.test(base)
      ? 'OpenCode'
      : /opencode\.ai\/zen\b/i.test(base)
        ? 'OpenCode Zen'
        : undefined;

    try {
      if (fmt === 'anthropic') {
        const url = base.endsWith('/v1') ? `${base}/models` : `${base}/v1/models`;
        const headers: Record<string, string> = { 'anthropic-version': '2023-06-01' };
        if (account.apiKey) headers['x-api-key'] = account.apiKey;
        const res = await fetch(url, { headers, signal: AbortSignal.timeout(12_000) });
        if (!res.ok) return { added: [], error: `HTTP ${res.status}: ${(await res.text()).slice(0, 160)}` };
        const json = (await res.json()) as {
          data?: Array<{
            id: string;
            name?: string;
            display_name?: string;
            description?: string;
            type?: string;
            capabilities?: { reasoning?: { effort?: unknown } };
            api?: Record<string, unknown>;
          }>;
        };
        const added = (json.data ?? [])
          .filter((item) => {
            if (item.type === 'embedding') return false;
            if (item.api && !item.api.messages) return false;
            return true;
          })
          .map((item) =>
            upsertScannedModel({
              rawModelId: item.id,
              providerId: provider.id,
              accountId: account.id,
              displayName: item.display_name || item.name || undefined,
              description: item.description ? item.description.slice(0, 180) : undefined,
              providerGroup: openCodeGroup,
              thinkingLevels:
                this.normalizeReasoningEffort(item.capabilities?.reasoning?.effort) ??
                ['off', 'low', 'medium', 'high', 'xhigh'],
              defaultThinkingLevel: 'medium',
              source: 'scanned',
            }, scanOpts)
          );
        return { added };
      }

      if (fmt === 'gemini') {
        const url = base.includes('/v1') ? `${base}/models` : `${base}/v1beta/models`;
        const headers: Record<string, string> = {};
        if (account.apiKey) headers['x-goog-api-key'] = account.apiKey;
        const res = await fetch(url, { headers, signal: AbortSignal.timeout(12_000) });
        if (!res.ok) return { added: [], error: `HTTP ${res.status}: ${(await res.text()).slice(0, 160)}` };
        const json = (await res.json()) as {
          models?: Array<{ name: string; displayName?: string; description?: string }>;
        };
        const added = (json.models ?? [])
          .filter((m) => m.name)
          .map((item) => {
            const rawId = item.name.replace(/^models\//, '');
            return upsertScannedModel({
              rawModelId: rawId,
              providerId: provider.id,
              accountId: account.id,
              displayName: item.displayName || undefined,
              description: item.description ? item.description.slice(0, 180) : undefined,
              providerGroup: openCodeGroup,
              thinkingLevels: ['low', 'medium', 'high'],
              defaultThinkingLevel: 'medium',
              source: 'scanned',
            }, scanOpts);
          });
        return { added };
      }

      // OpenAI-compatible (/v1/models or /models)
      const url = base.endsWith('/models') ? base : `${base}/models`;
      const headers: Record<string, string> = {};
      if (account.apiKey) headers.Authorization = `Bearer ${account.apiKey}`;
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(12_000) });
      if (!res.ok) return { added: [], error: `HTTP ${res.status}: ${(await res.text()).slice(0, 160)}` };
      const json = (await res.json()) as {
        data?: Array<{
          id: string;
          name?: string;
          description?: string;
          type?: string;
          capabilities?: { reasoning?: { effort?: unknown } };
          api?: Record<string, unknown>;
        }>;
      };
      const added = (json.data ?? [])
        .filter((item) => {
          if (item.type === 'embedding') return false;
          if (item.api && !item.api['chat-completions']) return false;
          return true;
        })
        .map((item) => {
          const inferredEfforts =
            this.normalizeReasoningEffort(item.capabilities?.reasoning?.effort) ??
            (/\b(gpt-5|o[134]|codex|claude)\b/i.test(item.id)
              ? (['off', 'low', 'medium', 'high', 'xhigh'] as ThinkingLevel[])
              : undefined);
          return upsertScannedModel({
            rawModelId: item.id,
            providerId: provider.id,
            accountId: account.id,
            displayName: item.name || undefined,
            description: item.description ? item.description.slice(0, 180) : undefined,
            providerGroup: openCodeGroup,
            thinkingLevels: inferredEfforts,
            defaultThinkingLevel: inferredEfforts?.includes('medium')
              ? 'medium'
              : inferredEfforts?.[0],
            source: 'scanned',
          }, scanOpts);
        });
      return { added };
    } catch (err) {
      return { added: [], error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Spawns a disposable ACP session briefly to inspect configOptions and slash commands. */
  private async runDisposableAcpProbe(
    provider: ProviderConfig,
    waitForCommandsMs = 900
  ): Promise<{ configOptions: SessionConfigOption[]; commands: AcpCommandInfo[]; error?: string }> {
    const account = selectActiveAccount(provider.id);
    const dockerOk = isDockerAvailable();
    const isSandbox = provider.id === 'ensemble-sandbox';
    const hostResolved = !dockerOk ? resolveProviderCommandForHost(provider) : null;
    const cmd = isSandbox
      ? dockerOk
        ? 'node'
        : process.execPath
      : dockerOk
        ? provider.command
        : hostResolved!.command;
    const args = isSandbox
      ? dockerOk
        ? ['/opt/acp-sandbox/demo-acp-agent.js']
        : [resolve(defaultProjectRoot, 'dist/server/demo-acp-agent.js')]
      : dockerOk
        ? provider.args ?? []
        : hostResolved!.args;
    if (!cmd) return { configOptions: [], commands: [], error: 'No command configured' };

    const probeName = `ensemble-scan-${Math.random().toString(36).slice(2, 8)}`;
    const image = provider.containerImage || DEFAULT_SESSION_IMAGE;

    let spawnCmd = cmd;
    let spawnArgs = args;
    let spawnEnv: NodeJS.ProcessEnv = account ? buildIsolatedAccountEnv(account) : buildSafeBaseProcessEnv();
    if (dockerOk) {
      const sandboxNetwork = await ensureSandboxNetwork();
      const useHardenedSessionImage = isHardenedEnsembleSessionImage(image);
      const usernsSandbox = providerRequiresUsernsSandbox(provider);
      spawnCmd = 'docker';
      const dArgs = [
        'run',
        '--rm',
        '-i',
        ...buildContainerSecurityArgs({ usernsSandbox, pidsLimit: 128 }),
        ...buildProbeTmpfsArgs(usernsSandbox),
        '--tmpfs',
        '/var/tmp:rw,nosuid,nodev,size=32m',
        '--tmpfs',
        '/run:rw,noexec,nosuid,nodev,size=16m',
        '--ulimit',
        'core=0:0',
        '--network',
        sandboxNetwork,
        '--name',
        probeName,
        '--memory',
        '384m',
        '--cpus',
        '0.5',
      ];
      const { envTargetCmd, containerTargetArgs } = buildDisposableProbeTargetArgs({
        usernsSandbox,
        useHardenedSessionImage,
        cmd,
        args,
      });
      if (useHardenedSessionImage) {
        dArgs.push(
          ...buildAcpHardenedEnvArgs({
            usernsSandbox,
            targetCmd: envTargetCmd,
          })
        );
      }
      if (account?.authSubdir) {
        const creds = getAccountCredentialEnvForContainer(account);
        if (isCopilotProvider(provider)) {
          ensureCopilotPlaintextConfig(creds.hostDir);
        }
        chownRecursiveBestEffort(creds.hostDir, ACP_UID, ACP_UID, 0o700);
        dArgs.push('-v', `${toHostWorkspacePath(creds.hostDir)}:${CONTAINER_ACP_HOME}`);
        for (const [k, v] of Object.entries(creds.env)) {
          dArgs.push('-e', `${k}=${v}`);
        }
      } else if (useHardenedSessionImage) {
        dArgs.push(
          '--tmpfs',
          `${CONTAINER_ACP_HOME}:rw,nosuid,nodev,size=512m,uid=${ACP_UID},gid=${ACP_UID},mode=0700`
        );
        dArgs.push('-e', `HOME=${CONTAINER_ACP_HOME}`);
        dArgs.push('-e', `XDG_CONFIG_HOME=${CONTAINER_ACP_HOME}/.config`);
        dArgs.push('-e', `XDG_DATA_HOME=${CONTAINER_ACP_HOME}/.local/share`);
        dArgs.push('-e', `XDG_STATE_HOME=${CONTAINER_ACP_HOME}/.local/state`);
        dArgs.push('-e', `XDG_CACHE_HOME=${CONTAINER_ACP_HOME}/.cache`);
        dArgs.push('-e', `CODEX_HOME=${CONTAINER_ACP_HOME}/.codex`);
        dArgs.push('-e', `CLAUDE_CONFIG_DIR=${CONTAINER_ACP_HOME}/.claude`);
        dArgs.push('-e', `GEMINI_HOME=${CONTAINER_ACP_HOME}/.gemini`);
      }
      if (provider.registryAgentId && provider.installedToolDir && existsSync(provider.installedToolDir)) {
        const safeId = provider.registryAgentId.replace(/[^a-zA-Z0-9._-]/g, '');
        dArgs.push('-v', `${toHostWorkspacePath(provider.installedToolDir)}:/opt/acp-tools/${safeId}:ro`);
      }
      dArgs.push(image, ...containerTargetArgs);
      spawnArgs = dArgs;
      spawnEnv = { ...process.env };
    }

    const child = spawn(spawnCmd, spawnArgs, { env: spawnEnv, stdio: ['pipe', 'pipe', 'pipe'] });
    let rejectScanSpawn!: (err: Error) => void;
    const scanSpawnErr = new Promise<never>((_res, rej) => {
      rejectScanSpawn = rej;
    });
    child.on('error', (err) => {
      rejectScanSpawn(
        new Error(
          (err as NodeJS.ErrnoException).code === 'ENOENT'
            ? `ACP binary "${spawnCmd}" is not installed yet.`
            : err.message
        )
      );
    });
    child.stdin.on('error', () => {
      // ignore broken pipe
    });

    let capturedCommands: AcpCommandInfo[] = [];
    let notifyCommandsArrived: (() => void) | null = null;

    try {
      const stream = ndJsonStream(nodeWritableToWeb(child.stdin), nodeReadableToWeb(child.stdout));
      const app = client({ name: 'Ensemble Scanner' }).onNotification(
        CLIENT_METHODS.session_update,
        async ({ params: notif }) => {
          const update = notif.update;
          if (update.sessionUpdate === 'available_commands_update') {
            capturedCommands = update.availableCommands.map((c) => ({
              name: c.name,
              description: c.description,
              inputHint: c.input?.hint ?? null,
            }));
            notifyCommandsArrived?.();
          }
        }
      );

      const configOptions = await Promise.race([
        scanSpawnErr,
        app.connectWith(stream, async (ctx) => {
          await ctx.request(AGENT_METHODS.initialize, {
            protocolVersion: PROTOCOL_VERSION,
            clientInfo: { name: 'ensemble', title: 'Ensemble', version: '0.2.0' },
          });
          const sess = await ctx.request(AGENT_METHODS.session_new, {
            cwd: '/workspace',
            mcpServers: [],
          });
          if (capturedCommands.length === 0 && waitForCommandsMs > 0) {
            await new Promise<void>((resolveWait) => {
              const timer = setTimeout(resolveWait, waitForCommandsMs);
              timer.unref();
              notifyCommandsArrived = () => {
                clearTimeout(timer);
                resolveWait();
              };
            });
          }
          return sess.configOptions ?? [];
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Scan timed out after 25s')), 25_000)
        ),
      ]);

      if (capturedCommands.length > 0) {
        updateProviderCachedCommands(provider.id, capturedCommands);
      }
      return { configOptions, commands: capturedCommands };
    } catch (err) {
      return {
        configOptions: [],
        commands: capturedCommands,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      destroyChild(child);
      if (dockerOk) {
        execFile('docker', ['rm', '-f', probeName], () => {});
      }
    }
  }

  /** Probes and caches an ACP provider's slash commands before a chat session starts. */
  async probeProviderCommands(providerId: string): Promise<AcpCommandInfo[]> {
    const provider = getProvider(providerId);
    if (!provider) return [];
    if (provider.cachedCommands && provider.cachedCommands.length > 0) {
      return provider.cachedCommands;
    }
    if (provider.kind !== 'acp') return [];

    const lastEmpty = this.emptyCommandProbeTimestamps.get(providerId);
    if (lastEmpty && Date.now() - lastEmpty < 5 * 60_000) {
      return [];
    }

    const inflight = this.commandProbesInFlight.get(providerId);
    if (inflight) return inflight;

    const run = (async () => {
      const res = await this.runDisposableAcpProbe(provider, 1500);
      if (res.commands.length === 0) {
        this.emptyCommandProbeTimestamps.set(providerId, Date.now());
      } else {
        this.emptyCommandProbeTimestamps.delete(providerId);
      }
      return res.commands;
    })();
    this.commandProbesInFlight.set(providerId, run);
    try {
      return await run;
    } finally {
      if (this.commandProbesInFlight.get(providerId) === run) {
        this.commandProbesInFlight.delete(providerId);
      }
    }
  }

  /** Scans a provider (Ensemble multi-API endpoints, ACP, or HTTP) for available models. */
  async scanProviderModels(providerId: string, scanOpts: ScanOptions = {}): Promise<{ added: ModelEntry[]; error?: string }> {
    const provider = getProvider(providerId);
    if (!provider) return { added: [], error: 'Provider not found' };

    if (provider.id === 'ensemble-sandbox') {
      const apiAccounts = listProviderAccounts(provider.id, true).filter(
        (a) => a.status === 'active' && Boolean(a.baseUrl || a.apiKey)
      );
      if (apiAccounts.length > 0) {
        const allAdded: ModelEntry[] = [];
        const errors: string[] = [];
        for (const acc of apiAccounts) {
          const r = await this.scanAccountModels(acc.id, scanOpts);
          allAdded.push(...r.added);
          if (r.error) errors.push(`${acc.label}: ${r.error}`);
        }
        return {
          added: allAdded,
          error: allAdded.length === 0 && errors.length > 0 ? errors.join('; ') : undefined,
        };
      }
    }

    const account = selectActiveAccount(provider.id);

    if (provider.kind !== 'acp') {
      try {
        const base = (provider.baseUrl || '').replace(/\/$/, '');
        if (!base) return { added: [], error: 'Base URL not configured' };
        const res = await fetch(`${base}/models`, {
          headers: account?.apiKey ? { Authorization: `Bearer ${account.apiKey}` } : {},
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) return { added: [], error: `HTTP ${res.status}` };
        const json = (await res.json()) as { data?: Array<{ id: string }> };
        const added = (json.data ?? []).map((item) =>
          upsertScannedModel({
            rawModelId: item.id,
            providerId: provider.id,
            source: 'scanned',
          }, scanOpts)
        );
        return { added };
      } catch (err) {
        return { added: [], error: err instanceof Error ? err.message : String(err) };
      }
    }

    const probe = await this.runDisposableAcpProbe(provider, 600);
    if (probe.error) {
      return { added: [], error: probe.error };
    }

    const configOpts = probe.configOptions;
    const scannedThinking = this.extractThinkingLevelsFromConfig(configOpts);
    const modelOpt = configOpts.find((o) => o.category === 'model' || o.id === 'model');
    const added: ModelEntry[] = [];
    if (modelOpt && modelOpt.type === 'select') {
      for (const item of modelOpt.options) {
        if ('options' in item) {
          for (const sub of item.options) {
            added.push(
              upsertScannedModel({
                rawModelId: sub.value,
                providerId: provider.id,
                description: sub.description ?? undefined,
                thinkingLevels: scannedThinking,
                source: 'scanned',
              }, scanOpts)
            );
          }
        } else {
          added.push(
            upsertScannedModel({
              rawModelId: item.value,
              providerId: provider.id,
              description: item.description ?? undefined,
              thinkingLevels: scannedThinking,
              source: 'scanned',
            }, scanOpts)
          );
        }
      }
    }
    return { added };
  }
}
