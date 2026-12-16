import { execFile, execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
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
  AcpConfigOption,
  AcpModeState,
  AcpTraceEntry,
  ChatMessage,
  ContainerMode,
  HarnessConfig,
  PermissionPolicy,
  PermissionRequestItem,
  PlanEntryItem,
  SessionRuntimeState,
  ToolCallItem,
  WsServerMessage,
} from '../shared/types.js';
import { nodeReadableToWeb, nodeWritableToWeb } from './stream-utils.js';
import { DEFAULT_SESSION_IMAGE, getConversation, saveMessage, updateConversation } from './db.js';

type BroadcastFn = (conversationId: string, msg: WsServerMessage) => void;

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
}

interface LiveAcpSession {
  conversationId: string;
  harnessId: string;
  cwd: string;
  permissionPolicy: PermissionPolicy;
  containerMode: ContainerMode;
  containerName: string | null;
  containerImage: string | null;
  child: ChildProcessWithoutNullStreams;
  connection: ClientConnection;
  acpSessionId: string;
  state: SessionRuntimeState;
  activeTurn: ActiveTurn | null;
  pendingPermissions: Map<string, PendingPermission>;
  terminals: Map<string, ManagedTerminal>;
  stderrBuffer: string;
}

export interface ManagedContainerInfo {
  name: string;
  image: string;
  status: string;
  conversationId: string;
  harnessId: string;
  createdAt: string;
}

function isPathInsideCwd(cwd: string, targetPath: string): boolean {
  const absCwd = resolve(cwd);
  const absTarget = isAbsolute(targetPath) ? resolve(targetPath) : resolve(absCwd, targetPath);
  const rel = relative(absCwd, absTarget);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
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

function toHostMountPath(pathInApp: string): string {
  const hostHome = process.env.ENSEMBLE_HOST_HOME;
  if (hostHome && pathInApp.startsWith('/root/')) {
    return `${hostHome}/${pathInApp.slice('/root/'.length)}`;
  }
  return pathInApp;
}

function buildContainerMounts(cwd: string): string[] {
  const mounts: string[] = [];
  const hostCwd = toHostMountPath(cwd);
  mounts.push('-v', `${hostCwd}:${cwd}`);

  const hostHome = process.env.ENSEMBLE_HOST_HOME || '/var/roothome';
  const optionalPairs: Array<[string, string, boolean]> = [
    [`${hostHome}/.claude`, '/root/.claude', false],
    [`${hostHome}/.local/share/claude`, '/root/.local/share/claude', true],
    [`${hostHome}/.codex`, '/root/.codex', false],
    [`${hostHome}/.codex`, `${hostHome}/.codex`, true],
    [`${hostHome}/.opencode`, '/root/.opencode', false],
    [`${hostHome}/.config/opencode`, '/root/.config/opencode', false],
    [`${hostHome}/.gemini`, '/root/.gemini', false],
    [`${hostHome}/.config/anthropic`, '/root/.config/anthropic', true],
    [`${hostHome}/.config/llmproxy`, '/root/.config/llmproxy', true],
    [`${hostHome}/.local/bin`, '/root/.local/bin', true],
  ];

  for (const [hostSrc, containerDest, readOnly] of optionalPairs) {
    if (existsSync(hostSrc) || existsSync(containerDest)) {
      const actualSrc = existsSync(hostSrc) ? hostSrc : containerDest;
      mounts.push('-v', `${actualSrc}:${containerDest}${readOnly ? ':ro' : ''}`);
    }
  }
  return mounts;
}

function buildHarnessSpawnSpec(
  harness: HarnessConfig,
  cwd: string,
  sessionTag: string,
  conversationId: string
): {
  spawnCommand: string;
  spawnArgs: string[];
  spawnCwd: string;
  containerMode: ContainerMode;
  containerName: string | null;
  containerImage: string | null;
} {
  const wantsDocker = (harness.containerMode ?? 'docker') === 'docker' && isDockerAvailable();

  if (!wantsDocker) {
    if (!harness.command) {
      throw new Error(`Harness "${harness.name}" has no executable command configured.`);
    }
    return {
      spawnCommand: harness.command,
      spawnArgs: harness.args ?? [],
      spawnCwd: cwd,
      containerMode: 'local',
      containerName: null,
      containerImage: null,
    };
  }

  const image = harness.containerImage || DEFAULT_SESSION_IMAGE;
  const safeTag = sessionTag.replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 32);
  const containerName = `ensemble-acp-${safeTag}-${Math.random().toString(36).slice(2, 6)}`;
  const memory = harness.containerMemory || '512m';
  const cpus = harness.containerCpus || '1';

  const isSandbox = harness.id === 'ensemble-sandbox';
  const targetCommand = isSandbox ? 'node' : harness.command;
  const targetArgs = isSandbox ? ['/opt/acp-sandbox/demo-acp-agent.js'] : harness.args ?? [];

  if (!targetCommand) {
    throw new Error(`Harness "${harness.name}" has no executable command configured.`);
  }

  const dockerArgs: string[] = [
    'run',
    '--rm',
    '-i',
    '--init',
    '--security-opt',
    'label=disable',
    '--name',
    containerName,
    '--label',
    'ensemble.managed=true',
    '--label',
    `ensemble.conversation=${conversationId}`,
    '--label',
    `ensemble.harness=${harness.id}`,
    '--memory',
    memory,
    '--cpus',
    cpus,
    '-w',
    cwd,
    '-e',
    'HOME=/root',
    '-e',
    'PATH=/root/.local/bin:/root/.opencode/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    ...buildContainerMounts(cwd),
  ];

  if (harness.env) {
    for (const [k, v] of Object.entries(harness.env)) {
      dockerArgs.push('-e', `${k}=${v}`);
    }
  }

  dockerArgs.push(image, targetCommand, ...targetArgs);

  return {
    spawnCommand: 'docker',
    spawnArgs: dockerArgs,
    spawnCwd: cwd,
    containerMode: 'docker',
    containerName,
    containerImage: image,
  };
}

function forceRemoveContainer(containerName: string | null): void {
  if (!containerName) return;
  execFile('docker', ['rm', '-f', containerName], { timeout: 5000 }, () => {
    // ignore errors if --rm already removed it
  });
}

function destroyChildProcess(child: ChildProcessWithoutNullStreams): void {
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

function mapConfigOptions(options?: SessionConfigOption[] | null): AcpConfigOption[] {
  if (!options) return [];
  return options.map((opt) => {
    if (opt.type === 'boolean') {
      return {
        id: opt.id,
        name: opt.name,
        description: opt.description,
        category: opt.category,
        type: 'boolean',
        currentValue: opt.currentValue,
      };
    }
    const flatOptions: Array<{ value: string; name: string; description?: string | null }> = [];
    for (const item of opt.options) {
      if ('options' in item) {
        for (const grouped of item.options) {
          flatOptions.push({
            value: grouped.value,
            name: `${item.name} / ${grouped.name}`,
            description: grouped.description,
          });
        }
      } else {
        flatOptions.push({
          value: item.value,
          name: item.name,
          description: item.description,
        });
      }
    }
    return {
      id: opt.id,
      name: opt.name,
      description: opt.description,
      category: opt.category,
      type: 'select',
      currentValue: opt.currentValue,
      options: flatOptions,
    };
  });
}

export class AcpManager {
  private sessions = new Map<string, LiveAcpSession>();
  private broadcast: BroadcastFn;

  constructor(broadcast: BroadcastFn) {
    this.broadcast = broadcast;
  }

  getRuntimeState(conversationId: string): SessionRuntimeState | null {
    return this.sessions.get(conversationId)?.state ?? null;
  }

  listManagedContainers(): ManagedContainerInfo[] {
    if (!isDockerAvailable()) return [];
    try {
      const out = execFileSync(
        'docker',
        [
          'ps',
          '--filter',
          'label=ensemble.managed=true',
          '--format',
          '{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Label "ensemble.conversation"}}\t{{.Label "ensemble.harness"}}\t{{.CreatedAt}}',
        ],
        { encoding: 'utf8', timeout: 4000 }
      ).trim();
      if (!out) return [];
      return out.split('\n').map((line) => {
        const [name = '', image = '', status = '', conversationId = '', harnessId = '', createdAt = ''] =
          line.split('\t');
        return { name, image, status, conversationId, harnessId, createdAt };
      });
    } catch {
      return [];
    }
  }

  killManagedContainer(containerName: string): boolean {
    if (!containerName.startsWith('ensemble-acp-')) return false;
    try {
      execFileSync('docker', ['rm', '-f', containerName], { timeout: 5000 });
      for (const [convId, sess] of this.sessions.entries()) {
        if (sess.containerName === containerName) {
          this.sessions.delete(convId);
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  private emitState(session: LiveAcpSession): void {
    this.broadcast(session.conversationId, {
      type: 'session_state',
      state: session.state,
    });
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

  async ensureSession(
    conversationId: string,
    harness: HarnessConfig,
    cwd: string,
    permissionPolicy: PermissionPolicy
  ): Promise<LiveAcpSession> {
    const existing = this.sessions.get(conversationId);
    if (
      existing &&
      existing.harnessId === harness.id &&
      existing.cwd === cwd &&
      !existing.child.killed &&
      existing.child.exitCode === null
    ) {
      existing.permissionPolicy = permissionPolicy;
      return existing;
    }

    if (existing) {
      await this.closeSession(conversationId);
    }

    const spec = buildHarnessSpawnSpec(harness, cwd, conversationId, conversationId);

    const connectingState: SessionRuntimeState = {
      conversationId,
      harnessId: harness.id,
      status: 'connecting',
      containerMode: spec.containerMode,
      containerName: spec.containerName,
      containerImage: spec.containerImage,
    };
    this.broadcast(conversationId, { type: 'session_state', state: connectingState });

    const childEnv = {
      ...process.env,
      ...(spec.containerMode === 'local' ? harness.env ?? {} : {}),
    };

    const child = spawn(spec.spawnCommand, spec.spawnArgs, {
      cwd: spec.spawnCwd,
      env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const stream = ndJsonStream(nodeWritableToWeb(child.stdin), nodeReadableToWeb(child.stdout));

    const liveSession: LiveAcpSession = {
      conversationId,
      harnessId: harness.id,
      cwd,
      permissionPolicy,
      containerMode: spec.containerMode,
      containerName: spec.containerName,
      containerImage: spec.containerImage,
      child,
      connection: null as unknown as ClientConnection,
      acpSessionId: '',
      state: connectingState,
      activeTurn: null,
      pendingPermissions: new Map(),
      terminals: new Map(),
      stderrBuffer: '',
    };

    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      liveSession.stderrBuffer = (liveSession.stderrBuffer + text).slice(-4000);
    });

    child.on('exit', (code, signal) => {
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

      if (this.sessions.get(conversationId) === liveSession) {
        liveSession.state = {
          ...liveSession.state,
          status: code === 0 || signal === 'SIGTERM' ? 'idle' : 'error',
          error:
            code === 0 || signal === 'SIGTERM'
              ? null
              : `Harness exited (${code ?? signal})${liveSession.stderrBuffer ? `: ${liveSession.stderrBuffer.trim().slice(-300)}` : ''}`,
        };
        this.emitState(liveSession);
        this.sessions.delete(conversationId);
      }
    });

    const app = client({ name: 'Ensemble' })
      .onNotification(CLIENT_METHODS.session_update, async ({ params }) => {
        this.handleSessionUpdate(liveSession, params.update);
      })
      .onRequest(CLIENT_METHODS.session_request_permission, async ({ params }) => {
        return this.handlePermissionRequest(liveSession, params);
      })
      .onRequest(CLIENT_METHODS.fs_read_text_file, async ({ params }) => {
        const target = isAbsolute(params.path) ? resolve(params.path) : resolve(liveSession.cwd, params.path);
        const raw = readFileSync(target, 'utf8');
        const lines = raw.split('\n');
        const startLine = Math.max(1, params.line ?? 1) - 1;
        const limit = params.limit ?? lines.length;
        const sliced = lines.slice(startLine, startLine + limit).join('\n');
        this.addTrace(liveSession, 'agent->client', 'fs/read_text_file', `Read ${target}`, {
          line: params.line,
          limit: params.limit,
        });
        return { content: sliced };
      })
      .onRequest(CLIENT_METHODS.fs_write_text_file, async ({ params }) => {
        const target = isAbsolute(params.path) ? resolve(params.path) : resolve(liveSession.cwd, params.path);
        if (!isPathInsideCwd(liveSession.cwd, target)) {
          throw new Error(`Refusing write outside workspace cwd (${liveSession.cwd}): ${target}`);
        }
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, params.content, 'utf8');
        this.addTrace(liveSession, 'agent->client', 'fs/write_text_file', `Wrote ${target}`);
        return {};
      })
      .onRequest(CLIENT_METHODS.terminal_create, async ({ params }) => {
        const terminalId = `term_${Math.random().toString(36).slice(2, 10)}`;
        const termEnv: Record<string, string> = { ...(process.env as Record<string, string>) };
        for (const item of params.env ?? []) {
          termEnv[item.name] = item.value;
        }
        const termProc = spawn(params.command, params.args ?? [], {
          cwd: params.cwd ?? liveSession.cwd,
          env: termEnv,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        const managed: ManagedTerminal = {
          id: terminalId,
          proc: termProc,
          output: '',
          truncated: false,
          outputByteLimit: params.outputByteLimit ?? 64_000,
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
        termProc.on('exit', (code, signal) => {
          managed.exited = true;
          managed.exitCode = code;
          managed.signal = signal;
          for (const resolveWaiter of managed.exitWaiters) resolveWaiter();
          managed.exitWaiters = [];
        });
        liveSession.terminals.set(terminalId, managed);
        this.addTrace(liveSession, 'agent->client', 'terminal/create', `${params.command} ${(params.args ?? []).join(' ')}`);
        return { terminalId };
      })
      .onRequest(CLIENT_METHODS.terminal_output, async ({ params }) => {
        const term = liveSession.terminals.get(params.terminalId);
        if (!term) throw new Error(`Unknown terminal: ${params.terminalId}`);
        return {
          output: term.output,
          truncated: term.truncated,
          exitStatus: term.exited ? { exitCode: term.exitCode, signal: term.signal } : null,
        };
      })
      .onRequest(CLIENT_METHODS.terminal_wait_for_exit, async ({ params }) => {
        const term = liveSession.terminals.get(params.terminalId);
        if (!term) throw new Error(`Unknown terminal: ${params.terminalId}`);
        if (!term.exited) {
          await new Promise<void>((res) => term.exitWaiters.push(res));
        }
        return { exitCode: term.exitCode, signal: term.signal };
      })
      .onRequest(CLIENT_METHODS.terminal_kill, async ({ params }) => {
        const term = liveSession.terminals.get(params.terminalId);
        if (term && !term.exited) {
          term.proc.kill('SIGTERM');
        }
        return {};
      })
      .onRequest(CLIENT_METHODS.terminal_release, async ({ params }) => {
        const term = liveSession.terminals.get(params.terminalId);
        if (term) {
          if (!term.exited) term.proc.kill('SIGKILL');
          liveSession.terminals.delete(params.terminalId);
        }
        return {};
      });

    const connection = app.connect(stream);
    liveSession.connection = connection;
    this.sessions.set(conversationId, liveSession);

    try {
      const initRes = await connection.agent.request(AGENT_METHODS.initialize, {
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: {
          name: 'ensemble',
          title: 'Ensemble ACP Workspace',
          version: '0.1.0',
        },
        clientCapabilities: {
          fs: {
            readTextFile: true,
            writeTextFile: true,
          },
          terminal: true,
        },
      });

      const sessionRes = await connection.agent.request(AGENT_METHODS.session_new, {
        cwd,
        mcpServers: [],
      });

      liveSession.acpSessionId = sessionRes.sessionId;
      liveSession.state = {
        conversationId,
        harnessId: harness.id,
        status: 'ready',
        acpSessionId: sessionRes.sessionId,
        containerMode: spec.containerMode,
        containerName: spec.containerName,
        containerImage: spec.containerImage,
        agentInfo: initRes.agentInfo ?? null,
        modes: (sessionRes.modes as AcpModeState | null | undefined) ?? null,
        configOptions: mapConfigOptions(sessionRes.configOptions),
        availableCommands: liveSession.state.availableCommands ?? [],
        error: null,
      };

      updateConversation(conversationId, { acpSessionId: sessionRes.sessionId });
      this.emitState(liveSession);
      return liveSession;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const stderrHint = liveSession.stderrBuffer.trim();
      const detailedError = stderrHint ? `${msg} — ${stderrHint.slice(-300)}` : msg;
      liveSession.state = {
        ...liveSession.state,
        status: 'error',
        error: detailedError,
      };
      this.emitState(liveSession);
      await this.closeSession(conversationId);
      throw new Error(detailedError);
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
      this.emitState(session);
      this.addTrace(session, 'agent->client', 'session/update', `available_commands_update (${cmds.length})`);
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
      this.addTrace(session, 'agent->client', 'session/update', `current_mode_update -> ${update.currentModeId}`);
      return;
    }

    if (update.sessionUpdate === 'config_option_update') {
      session.state = {
        ...session.state,
        configOptions: mapConfigOptions(update.configOptions),
      };
      this.emitState(session);
      this.addTrace(session, 'agent->client', 'session/update', 'config_option_update');
      return;
    }

    if (!turn) return;

    if (update.sessionUpdate === 'agent_message_chunk') {
      if (update.content.type === 'text') {
        turn.message.content += update.content.text;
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
        priority: e.priority,
        status: e.status,
      }));
      turn.message.plan = entries;
      this.broadcast(session.conversationId, {
        type: 'plan_update',
        conversationId: session.conversationId,
        messageId: turn.messageId,
        plan: entries,
      });
      this.addTrace(session, 'agent->client', 'session/update', `plan (${entries.length} steps)`, entries);
      return;
    }

    if (update.sessionUpdate === 'tool_call') {
      const tool: ToolCallItem = {
        toolCallId: update.toolCallId,
        title: update.title,
        name: update.name,
        kind: update.kind,
        status: (update.status as ToolCallItem['status']) ?? 'in_progress',
        rawInput: update.rawInput,
        rawOutput: update.rawOutput,
        locations: update.locations?.map((l) => ({ path: l.path, line: l.line })),
      };
      const tools = turn.message.toolCalls ?? [];
      tools.push(tool);
      turn.message.toolCalls = tools;
      this.broadcast(session.conversationId, {
        type: 'tool_call_update',
        conversationId: session.conversationId,
        messageId: turn.messageId,
        toolCall: tool,
      });
      this.addTrace(session, 'agent->client', 'session/update', `tool_call: ${tool.title}`, tool);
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
      if (update.rawOutput !== undefined) existing.rawOutput = update.rawOutput;
      if (update.locations) {
        existing.locations = update.locations.map((l) => ({ path: l.path, line: l.line }));
      }
      turn.message.toolCalls = tools;
      this.broadcast(session.conversationId, {
        type: 'tool_call_update',
        conversationId: session.conversationId,
        messageId: turn.messageId,
        toolCall: existing,
      });
      this.addTrace(
        session,
        'agent->client',
        'session/update',
        `tool_call_update: ${existing.title} [${existing.status}]`
      );
    }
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
        this.addTrace(
          session,
          'system',
          'session/request_permission',
          `Auto-approved (${session.permissionPolicy}): ${params.toolCall.title ?? params.toolCall.toolCallId}`
        );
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
    }

    this.addTrace(
      session,
      'agent->client',
      'session/request_permission',
      `Awaiting user decision: ${params.toolCall.title ?? params.toolCall.toolCallId}`,
      params.options
    );

    // Register pending resolver BEFORE broadcasting so synchronous listeners can resolve immediately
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
    }

    this.broadcast(conversationId, {
      type: 'permission_resolved',
      conversationId,
      messageId: pending.messageId,
      requestId,
      status,
      selectedOptionId: optionId,
    });

    this.addTrace(
      session,
      'client->agent',
      'session/request_permission',
      status === 'cancelled' ? 'User cancelled permission' : `User selected ${optionId}`
    );

    if (status === 'cancelled' || !optionId) {
      pending.resolve({ outcome: { outcome: 'cancelled' } });
    } else {
      pending.resolve({ outcome: { outcome: 'selected', optionId } });
    }
    return true;
  }

  async runPrompt(params: {
    conversationId: string;
    harness: HarnessConfig;
    cwd: string;
    permissionPolicy: PermissionPolicy;
    promptText: string;
    assistantMessage: ChatMessage;
  }): Promise<void> {
    const session = await this.ensureSession(
      params.conversationId,
      params.harness,
      params.cwd,
      params.permissionPolicy
    );

    session.activeTurn = {
      messageId: params.assistantMessage.id,
      message: params.assistantMessage,
      cancelled: false,
    };

    session.state = { ...session.state, status: 'streaming', error: null };
    this.emitState(session);
    this.addTrace(
      session,
      'client->agent',
      'session/prompt',
      `Prompt (${params.promptText.length} chars) -> ${session.acpSessionId}${session.containerName ? ` [${session.containerName}]` : ''}`
    );

    try {
      const res = await session.connection.agent.request(AGENT_METHODS.session_prompt, {
        sessionId: session.acpSessionId,
        prompt: [{ type: 'text', text: params.promptText }],
      });

      params.assistantMessage.stopReason = res.stopReason;
      params.assistantMessage.isStreaming = false;
      saveMessage(params.assistantMessage);

      this.addTrace(session, 'agent->client', 'session/prompt', `stopReason=${res.stopReason}`);
      session.activeTurn = null;
      session.state = { ...session.state, status: 'ready' };
      this.emitState(session);

      this.broadcast(params.conversationId, {
        type: 'turn_complete',
        conversationId: params.conversationId,
        messageId: params.assistantMessage.id,
        stopReason: res.stopReason,
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      params.assistantMessage.error = errMsg;
      params.assistantMessage.isStreaming = false;
      saveMessage(params.assistantMessage);

      session.activeTurn = null;
      session.state = { ...session.state, status: 'error', error: errMsg };
      this.emitState(session);

      this.broadcast(params.conversationId, {
        type: 'turn_complete',
        conversationId: params.conversationId,
        messageId: params.assistantMessage.id,
        error: errMsg,
      });
    }
  }

  async cancelTurn(conversationId: string): Promise<void> {
    const session = this.sessions.get(conversationId);
    if (!session) return;
    if (session.activeTurn) {
      session.activeTurn.cancelled = true;
    }
    for (const perm of session.pendingPermissions.values()) {
      perm.resolve({ outcome: { outcome: 'cancelled' } });
    }
    session.pendingPermissions.clear();
    try {
      await session.connection.agent.notify(AGENT_METHODS.session_cancel, {
        sessionId: session.acpSessionId,
      });
      this.addTrace(session, 'client->agent', 'session/cancel', 'Cancelled active prompt turn');
    } catch {
      // ignore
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
      session.state = {
        ...session.state,
        modes: { ...session.state.modes, currentModeId: modeId },
      };
      this.emitState(session);
    }
  }

  async setConfigOption(conversationId: string, configId: string, value: string | boolean): Promise<void> {
    const session = this.sessions.get(conversationId);
    if (!session) return;
    const res = (await session.connection.agent.request(AGENT_METHODS.session_set_config_option, {
      sessionId: session.acpSessionId,
      configId,
      value,
    } as never)) as { configOptions?: SessionConfigOption[] | null };
    session.state = {
      ...session.state,
      configOptions: mapConfigOptions(res.configOptions),
    };
    this.emitState(session);
  }

  async closeSession(conversationId: string): Promise<void> {
    const session = this.sessions.get(conversationId);
    if (!session) return;
    this.sessions.delete(conversationId);
    for (const perm of session.pendingPermissions.values()) {
      perm.resolve({ outcome: { outcome: 'cancelled' } });
    }
    session.pendingPermissions.clear();
    try {
      session.connection.close();
    } catch {
      // ignore
    }
    destroyChildProcess(session.child);
    forceRemoveContainer(session.containerName);
  }

  async closeAll(): Promise<void> {
    const ids = Array.from(this.sessions.keys());
    await Promise.all(ids.map((id) => this.closeSession(id)));
  }

  async probeHarness(
    harness: HarnessConfig,
    cwd: string
  ): Promise<{
    ok: boolean;
    protocolVersion?: number;
    agentInfo?: { name?: string; title?: string | null; version?: string } | null;
    agentCapabilities?: unknown;
    authMethods?: unknown;
    containerMode?: ContainerMode;
    containerName?: string | null;
    error?: string;
    durationMs: number;
  }> {
    const start = Date.now();
    if (harness.kind !== 'acp') {
      try {
        const url = `${(harness.baseUrl ?? '').replace(/\/$/, '')}/models`;
        const res = await fetch(url, {
          headers: harness.apiKey ? { Authorization: `Bearer ${harness.apiKey}` } : {},
          signal: AbortSignal.timeout(8000),
        });
        return {
          ok: res.ok,
          agentInfo: { name: harness.name, title: `HTTP ${res.status}` },
          error: res.ok ? undefined : `Endpoint returned HTTP ${res.status}`,
          durationMs: Date.now() - start,
        };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          durationMs: Date.now() - start,
        };
      }
    }

    const spec = buildHarnessSpawnSpec(harness, cwd, `probe-${harness.id}`, `probe-${harness.id}`);

    let stderr = '';
    const child = spawn(spec.spawnCommand, spec.spawnArgs, {
      cwd: spec.spawnCwd,
      env: { ...process.env, ...(spec.containerMode === 'local' ? harness.env ?? {} : {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString('utf8')).slice(-2000);
    });

    try {
      const stream = ndJsonStream(nodeWritableToWeb(child.stdin), nodeReadableToWeb(child.stdout));
      const app = client({ name: 'Ensemble Probe' });
      const initResult = await Promise.race([
        app.connectWith(stream, async (ctx) => {
          return ctx.request(AGENT_METHODS.initialize, {
            protocolVersion: PROTOCOL_VERSION,
            clientInfo: { name: 'ensemble', title: 'Ensemble', version: '0.1.0' },
            clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: true },
          });
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('ACP handshake timed out after 15s')), 15_000)
        ),
      ]);

      return {
        ok: true,
        protocolVersion: initResult.protocolVersion,
        agentInfo: initResult.agentInfo ?? null,
        agentCapabilities: initResult.agentCapabilities,
        authMethods: initResult.authMethods,
        containerMode: spec.containerMode,
        containerName: spec.containerName,
        durationMs: Date.now() - start,
      };
    } catch (err) {
      const baseErr = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        containerMode: spec.containerMode,
        containerName: spec.containerName,
        error: stderr.trim() ? `${baseErr} — ${stderr.trim().slice(-250)}` : baseErr,
        durationMs: Date.now() - start,
      };
    } finally {
      destroyChildProcess(child);
      forceRemoveContainer(spec.containerName);
    }
  }
}

export function getConversationOrThrow(id: string) {
  const conv = getConversation(id);
  if (!conv) throw new Error(`Conversation ${id} not found`);
  return conv;
}
