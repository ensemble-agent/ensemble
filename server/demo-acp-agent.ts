import { createServer, type Server } from 'node:http';
import {
  AGENT_METHODS,
  CLIENT_METHODS,
  PROTOCOL_VERSION,
  agent,
  ndJsonStream,
  type SessionConfigOption,
  type SessionUpdate,
} from '@agentclientprotocol/sdk';
import { nodeReadableToWeb, nodeWritableToWeb } from './stream-utils.js';

type ApiFormat = 'openai-compatible' | 'anthropic' | 'gemini';

interface McpEndpointConfig {
  name: string;
  url: string;
  headers: Record<string, string>;
}

interface McpToolDef {
  serverName: string;
  endpoint: McpEndpointConfig;
  name: string;
  fullName: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

interface HarnessAttachment {
  name: string;
  mimeType: string;
  category: string;
  containerPath?: string;
  base64Data: string;
}

interface HarnessMessage {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  attachments?: HarnessAttachment[];
  toolCallId?: string;
  toolName?: string;
  toolCalls?: Array<{ id: string; name: string; argumentsJson: string }>;
}

interface AgentToolFlags {
  workspaceRead?: boolean;
  workspaceWrite?: boolean;
  terminal?: boolean;
  ports?: boolean;
  artifacts?: boolean;
}

interface DemoSession {
  id: string;
  cwd: string;
  modeId: string;
  model: string;
  thoughtLevel: string;
  cancelled: boolean;
  abortController: AbortController | null;
  history: HarnessMessage[];
  mcpTools: McpToolDef[];
  agentTools?: AgentToolFlags;
}

const sessions = new Map<string, DemoSession>();
let demoWebServer: Server | null = null;
let demoAuthState: 'authenticated' | 'unauthenticated' = 'authenticated';
let demoAccountLabel = 'Ensemble Harness';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function ensureDemoWebServer(cwd: string): Promise<number> {
  if (demoWebServer) {
    return Promise.resolve(4173);
  }
  return new Promise((resolve, reject) => {
    const srv = createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html>
  <head><meta charset="utf-8"><title>Ensemble Container Preview</title></head>
  <body style="font-family:system-ui,sans-serif;background:#111;color:#eee;display:grid;place-items:center;min-height:100vh;margin:0">
    <div style="max-width:480px;padding:32px;border:1px solid #333;border-radius:16px;background:#1a1a1a">
      <h1 style="margin-top:0">Running Inside Isolated Chat Container</h1>
      <p style="color:#aaa">Path: <code>${req.url || '/'}</code></p>
      <p style="color:#aaa">Workspace: <code>${cwd}</code></p>
      <p style="color:#10b981">Proxied securely through Ensemble!</p>
    </div>
  </body>
</html>`);
    });
    srv.on('error', reject);
    srv.listen(4173, '0.0.0.0', () => {
      demoWebServer = srv;
      resolve(4173);
    });
  });
}

function buildConfigOptions(session: DemoSession): SessionConfigOption[] {
  return [
    {
      id: 'model',
      name: 'Model',
      description: 'Active model profile for Ensemble Harness',
      category: 'model',
      type: 'select',
      currentValue: session.model,
      options: [
        {
          value: 'ensemble-sandbox-pro',
          name: 'Ensemble Sandbox Pro',
          description: 'Offline ACP sandbox with plans, permissions & preview demo',
        },
        {
          value: 'ensemble-sandbox-fast',
          name: 'Ensemble Sandbox Fast',
          description: 'Quick low-latency ACP sandbox profile',
        },
      ],
    },
    {
      id: 'thought_level',
      name: 'Thinking',
      description: 'Controls reasoning effort / streamed thought level',
      category: 'thought_level',
      type: 'select',
      currentValue: session.thoughtLevel,
      options: [
        { value: 'off', name: 'Off' },
        { value: 'minimal', name: 'Minimal' },
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
        { value: 'xhigh', name: 'XHigh' },
        { value: 'max', name: 'Max' },
      ],
    },
  ];
}

async function parseMcpJsonRpcResponse(
  res: Response,
  requestId: unknown
): Promise<Record<string, unknown>> {
  const ctype = (res.headers.get('content-type') || '').toLowerCase();
  const text = await res.text();
  if (!text.trim()) {
    return { jsonrpc: '2.0', id: requestId, result: {} };
  }
  if (
    ctype.includes('text/event-stream') ||
    text.includes('\ndata:') ||
    text.startsWith('data:') ||
    text.startsWith('event:')
  ) {
    const messages: Array<Record<string, unknown>> = [];
    for (const chunk of text.split(/\r?\n\r?\n/)) {
      const dataLines = chunk
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .filter(Boolean);
      if (dataLines.length === 0) continue;
      try {
        messages.push(JSON.parse(dataLines.join('\n')) as Record<string, unknown>);
      } catch {
        // ignore partial non-JSON events
      }
    }
    const exact = messages.find((m) => m.id === requestId);
    if (exact) return exact;
    if (messages.length > 0) return messages[messages.length - 1];
    throw new Error(`Unable to parse SSE MCP response: ${text.slice(0, 200)}`);
  }
  return JSON.parse(text) as Record<string, unknown>;
}

async function discoverHttpMcpTools(rawServers: unknown): Promise<McpToolDef[]> {
  if (!Array.isArray(rawServers)) return [];
  const discovered: McpToolDef[] = [];

  for (const item of rawServers) {
    if (!item || typeof item !== 'object') continue;
    const srv = item as {
      type?: string;
      name?: string;
      url?: string;
      headers?: Array<{ name: string; value: string }>;
    };
    if (srv.type !== 'http' || !srv.url || !srv.name) continue;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    for (const h of srv.headers ?? []) {
      headers[h.name] = h.value;
    }
    const endpoint: McpEndpointConfig = { name: srv.name, url: srv.url, headers };
    try {
      // Best-effort MCP initialize handshake so Streamable HTTP servers issue Mcp-Session-Id
      try {
        const initRes = await fetch(srv.url, {
          method: 'POST',
          headers: endpoint.headers,
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 0,
            method: 'initialize',
            params: {
              protocolVersion: '2025-03-26',
              capabilities: {},
              clientInfo: { name: 'ensemble-harness-acp', version: '0.3.0' },
            },
          }),
          signal: AbortSignal.timeout(15_000),
        });
        const sid = initRes.headers.get('mcp-session-id');
        if (sid) endpoint.headers['Mcp-Session-Id'] = sid;
        if (initRes.ok) {
          await initRes.text().catch(() => '');
          await fetch(srv.url, {
            method: 'POST',
            headers: endpoint.headers,
            body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }),
            signal: AbortSignal.timeout(5_000),
          }).catch(() => null);
        } else {
          await initRes.text().catch(() => '');
        }
      } catch {
        // Proceed to tools/list so minimal/legacy servers can still respond
      }

      const res = await fetch(srv.url, {
        method: 'POST',
        headers: endpoint.headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
        signal: AbortSignal.timeout(15_000),
      });
      const nextSid = res.headers.get('mcp-session-id');
      if (nextSid) endpoint.headers['Mcp-Session-Id'] = nextSid;
      if (!res.ok) {
        process.stderr.write(`[demo-acp-agent] MCP tools/list failed for "${srv.name}": HTTP ${res.status}\n`);
        continue;
      }
      const json = (await parseMcpJsonRpcResponse(res, 1)) as {
        result?: {
          tools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>;
        };
        error?: { message?: string };
      };
      if (json.error) {
        process.stderr.write(
          `[demo-acp-agent] MCP tools/list error for "${srv.name}": ${json.error.message || 'unknown error'}\n`
        );
        continue;
      }
      for (const t of json.result?.tools ?? []) {
        if (!t?.name) continue;
        discovered.push({
          serverName: srv.name,
          endpoint,
          name: t.name,
          fullName: `mcp_${srv.name}_${t.name}`.replace(/[^a-zA-Z0-9_-]/g, '_'),
          description: t.description || `${srv.name} MCP tool: ${t.name}`,
          inputSchema: t.inputSchema ?? { type: 'object', properties: {} },
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[demo-acp-agent] MCP discovery failed for "${srv.name}": ${msg}\n`);
    }
  }
  return discovered;
}

async function callHttpMcpTool(
  tool: McpToolDef,
  args: Record<string, unknown>
): Promise<{ text: string; isError?: boolean }> {
  const reqId = Date.now();
  const res = await fetch(tool.endpoint.url, {
    method: 'POST',
    headers: tool.endpoint.headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: reqId,
      method: 'tools/call',
      params: { name: tool.name, arguments: args },
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const nextSid = res.headers.get('mcp-session-id');
  if (nextSid) tool.endpoint.headers['Mcp-Session-Id'] = nextSid;
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    return {
      text: `MCP HTTP ${res.status}${errText ? `: ${errText.slice(0, 240)}` : ''}`,
      isError: true,
    };
  }
  const json = (await parseMcpJsonRpcResponse(res, reqId)) as {
    result?: { isError?: boolean; content?: Array<{ type: string; text?: string }> };
    error?: { message?: string };
  };
  if (json.error) {
    return { text: json.error.message || 'MCP error', isError: true };
  }
  const text = (json.result?.content ?? [])
    .map((c) => c.text ?? '')
    .filter(Boolean)
    .join('\n');
  return { text: text || JSON.stringify(json.result ?? {}), isError: json.result?.isError };
}

interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

function getWorkspaceTools(session: DemoSession): ToolDefinition[] {
  if (session.modeId === 'ask') return [];
  const flags = session.agentTools;
  const allowRead = flags?.workspaceRead !== false;
  const allowWrite = flags?.workspaceWrite !== false;
  const allowTerminal = flags?.terminal !== false;
  const allowPorts = flags?.ports !== false;
  const allowArtifacts = flags?.artifacts !== false;

  const readTools: ToolDefinition[] = allowRead
    ? [
        {
          name: 'read_file',
          description:
            'Read a text or image file (png, jpg, jpeg, gif, webp) inside the /workspace directory. Images are loaded directly into your visual context.',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Path to file (e.g. /workspace/index.html or /workspace/uploads/shot.png)' },
              line: { type: 'integer', description: 'Optional 1-based start line (text files only)' },
              limit: { type: 'integer', description: 'Optional max lines to read (text files only)' },
            },
            required: ['path'],
          },
        },
        {
          name: 'list_files',
          description: 'List files inside /workspace or a subdirectory.',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Directory path (defaults to /workspace)' },
            },
          },
        },
      ]
    : [];

  const mcpReadOnly = new Set(['scan_ports', 'list_port_forwards', 'list_artifacts']);
  const mcpDefs: ToolDefinition[] = session.mcpTools
    .filter((t) => {
      if (t.serverName === 'ensemble') {
        if (!allowPorts && ['scan_ports', 'list_port_forwards', 'expose_port', 'remove_port_forward'].includes(t.name)) {
          return false;
        }
        if (!allowArtifacts && ['present_artifact', 'list_artifacts'].includes(t.name)) {
          return false;
        }
      }
      return session.modeId !== 'architect' || mcpReadOnly.has(t.name);
    })
    .map((t) => ({
      name: t.fullName,
      description: t.description,
      parameters: t.inputSchema,
    }));

  if (session.modeId === 'architect') {
    return [...readTools, ...mcpDefs];
  }

  const out: ToolDefinition[] = [...readTools];
  if (allowWrite) {
    out.push({
      name: 'write_file',
      description: 'Create or overwrite a text file inside /workspace.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Target file path inside /workspace' },
          content: { type: 'string', description: 'Complete file content' },
        },
        required: ['path', 'content'],
      },
    });
  }
  if (allowTerminal) {
    out.push({
      name: 'run_command',
      description: 'Run a shell command inside the isolated /workspace container.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Shell command to execute via bash -c' },
          cwd: { type: 'string', description: 'Working directory inside /workspace (defaults to /workspace)' },
        },
        required: ['command'],
      },
    });
  }
  out.push(...mcpDefs);
  return out;
}

async function requestPermissionForTool(
  clientConn: { request: (method: string, params: never) => Promise<unknown> },
  session: DemoSession,
  toolCallId: string,
  title: string,
  name: string,
  kind: 'read' | 'edit' | 'execute',
  rawInput: unknown
): Promise<boolean> {
  const decision = (await clientConn.request(CLIENT_METHODS.session_request_permission, {
    sessionId: session.id,
    toolCall: { toolCallId, title, name, kind, rawInput },
    options: [
      { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'allow_always', name: 'Allow in session', kind: 'allow_always' },
      { optionId: 'reject_once', name: 'Decline', kind: 'reject_once' },
    ],
  } as never)) as { outcome: { outcome: string; optionId?: string } };

  return (
    decision.outcome.outcome === 'selected' &&
    decision.outcome.optionId !== 'reject_once' &&
    decision.outcome.optionId !== 'reject_always'
  );
}

function isImageFilePath(filePath: string): boolean {
  const lower = filePath.toLowerCase().split(/[?#]/)[0];
  return (
    lower.endsWith('.png') ||
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg') ||
    lower.endsWith('.gif') ||
    lower.endsWith('.webp')
  );
}

function formatImageSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function executeHarnessTool(
  clientConn: {
    request: (method: string, params: never) => Promise<unknown>;
    notify: (method: string, params: never) => Promise<void>;
  },
  session: DemoSession,
  toolCallId: string,
  name: string,
  rawArgs: Record<string, unknown>
): Promise<{ output: string; ok: boolean; attachments?: HarnessAttachment[] }> {
  const sendUpdate = (update: SessionUpdate) =>
    clientConn.notify(CLIENT_METHODS.session_update, { sessionId: session.id, update } as never);

  const normalizePath = (p: unknown): string => {
    const s = typeof p === 'string' && p.trim() ? p.trim() : session.cwd;
    if (session.cwd !== '/workspace' && (s === '/workspace' || s.startsWith('/workspace/'))) {
      return `${session.cwd.replace(/\/$/, '')}${s.slice('/workspace'.length)}`;
    }
    return s.startsWith('/') ? s : `${session.cwd.replace(/\/$/, '')}/${s}`;
  };

  if (name === 'read_file') {
    if (session.agentTools?.workspaceRead === false) {
      return { ok: false, output: 'Workspace read tool is disabled for this agent.' };
    }
    const targetPath = normalizePath(rawArgs.path);
    const isImage = isImageFilePath(targetPath);
    const toolMethodName = isImage ? 'fs/read_image' : 'fs/read_text_file';
    await sendUpdate({
      sessionUpdate: 'tool_call',
      toolCallId,
      title: `Read ${targetPath}`,
      name: toolMethodName,
      kind: 'read',
      status: 'in_progress',
      locations: [{ path: targetPath, line: isImage ? 1 : Number(rawArgs.line) || 1 }],
      rawInput: rawArgs,
    });
    const allowed = await requestPermissionForTool(
      clientConn,
      session,
      toolCallId,
      `Read ${targetPath}`,
      toolMethodName,
      'read',
      rawArgs
    );
    if (!allowed) {
      await sendUpdate({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed', rawOutput: { cancelled: true } });
      return { ok: false, output: 'Permission declined by user.' };
    }
    if (isImage) {
      try {
        const res = (await clientConn.request('_ensemble/read_image' as never, {
          sessionId: session.id,
          path: targetPath,
        } as never)) as {
          name: string;
          path: string;
          mimeType: string;
          size: number;
          base64Data: string;
        };
        await sendUpdate({
          sessionUpdate: 'tool_call_update',
          toolCallId,
          status: 'completed',
          rawOutput: { kind: 'image', mimeType: res.mimeType, bytes: res.size },
        });
        return {
          ok: true,
          output: `Loaded image ${targetPath} (${res.mimeType}, ${formatImageSize(res.size)}) into visual context.`,
          attachments: [
            {
              name: res.name || targetPath.split('/').pop() || 'image',
              mimeType: res.mimeType,
              category: 'image',
              containerPath: targetPath,
              base64Data: res.base64Data,
            },
          ],
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await sendUpdate({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed', rawOutput: { error: msg } });
        return { ok: false, output: `Error reading image: ${msg}` };
      }
    }
    try {
      const res = (await clientConn.request(CLIENT_METHODS.fs_read_text_file, {
        sessionId: session.id,
        path: targetPath,
        line: typeof rawArgs.line === 'number' ? rawArgs.line : 1,
        limit: typeof rawArgs.limit === 'number' ? rawArgs.limit : 400,
      } as never)) as { content: string };
      await sendUpdate({
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status: 'completed',
        rawOutput: { preview: res.content.slice(0, 240) },
      });
      return { ok: true, output: res.content };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await sendUpdate({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed', rawOutput: { error: msg } });
      return { ok: false, output: `Error reading file: ${msg}` };
    }
  }

  if (name === 'write_file') {
    if (session.agentTools?.workspaceWrite === false) {
      return { ok: false, output: 'Workspace write tool is disabled for this agent.' };
    }
    const targetPath = normalizePath(rawArgs.path);
    const content = typeof rawArgs.content === 'string' ? rawArgs.content : '';
    await sendUpdate({
      sessionUpdate: 'tool_call',
      toolCallId,
      title: `Write ${targetPath}`,
      name: 'fs/write_text_file',
      kind: 'edit',
      status: 'pending',
      locations: [{ path: targetPath, line: 1 }],
      rawInput: { path: targetPath, bytes: content.length },
    });
    const allowed = await requestPermissionForTool(
      clientConn,
      session,
      toolCallId,
      `Write ${targetPath}`,
      'fs/write_text_file',
      'edit',
      { path: targetPath, bytes: content.length }
    );
    if (!allowed) {
      await sendUpdate({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed', rawOutput: { cancelled: true } });
      return { ok: false, output: 'Permission declined by user.' };
    }
    try {
      await clientConn.request(CLIENT_METHODS.fs_write_text_file, {
        sessionId: session.id,
        path: targetPath,
        content,
      } as never);
      await sendUpdate({
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status: 'completed',
        rawOutput: { written: targetPath, bytes: content.length },
      });
      return { ok: true, output: `Wrote ${content.length} bytes to ${targetPath}` };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await sendUpdate({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed', rawOutput: { error: msg } });
      return { ok: false, output: `Error writing file: ${msg}` };
    }
  }

  if (name === 'list_files' || name === 'run_command') {
    const isList = name === 'list_files';
    if (isList && session.agentTools?.workspaceRead === false) {
      return { ok: false, output: 'Workspace read tool is disabled for this agent.' };
    }
    if (!isList && session.agentTools?.terminal === false) {
      return { ok: false, output: 'Terminal command tool is disabled for this agent.' };
    }
    const targetDir = normalizePath(rawArgs.path);
    const cmd = isList ? 'ls' : 'bash';
    const args = isList ? ['-la', targetDir] : ['-c', String(rawArgs.command || '')];
    const title = isList ? `List ${targetDir}` : String(rawArgs.command || 'Run command').slice(0, 90);
    const kind = isList ? 'read' : 'execute';

    await sendUpdate({
      sessionUpdate: 'tool_call',
      toolCallId,
      title,
      name: isList ? 'fs/list_files' : 'terminal/create',
      kind,
      status: 'pending',
      rawInput: rawArgs,
    });
    const allowed = await requestPermissionForTool(
      clientConn,
      session,
      toolCallId,
      title,
      isList ? 'fs/list_files' : 'terminal/create',
      kind,
      rawArgs
    );
    if (!allowed) {
      await sendUpdate({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed', rawOutput: { cancelled: true } });
      return { ok: false, output: 'Permission declined by user.' };
    }
    try {
      const created = (await clientConn.request(CLIENT_METHODS.terminal_create, {
        sessionId: session.id,
        command: cmd,
        args,
        cwd: !isList && typeof rawArgs.cwd === 'string' ? rawArgs.cwd : session.cwd,
      } as never)) as { terminalId: string };
      const exitStatus = (await clientConn.request(CLIENT_METHODS.terminal_wait_for_exit, {
        sessionId: session.id,
        terminalId: created.terminalId,
      } as never)) as { exitCode?: number | null };
      const outRes = (await clientConn.request(CLIENT_METHODS.terminal_output, {
        sessionId: session.id,
        terminalId: created.terminalId,
      } as never)) as { output: string };
      await clientConn
        .request(CLIENT_METHODS.terminal_release, {
          sessionId: session.id,
          terminalId: created.terminalId,
        } as never)
        .catch(() => {});
      const ok = exitStatus.exitCode === 0;
      await sendUpdate({
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status: ok ? 'completed' : 'failed',
        rawOutput: { exitCode: exitStatus.exitCode, output: outRes.output.slice(0, 1000) },
      });
      return {
        ok,
        output: `Exit code: ${exitStatus.exitCode ?? 0}\n${outRes.output}`.trim(),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await sendUpdate({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed', rawOutput: { error: msg } });
      return { ok: false, output: `Command error: ${msg}` };
    }
  }

  const mcpTool = session.mcpTools.find((t) => t.fullName === name || t.name === name);
  if (mcpTool) {
    const kind =
      mcpTool.name === 'scan_ports' ||
      mcpTool.name === 'list_port_forwards' ||
      mcpTool.name === 'list_artifacts'
        ? 'read'
        : 'execute';
    await sendUpdate({
      sessionUpdate: 'tool_call',
      toolCallId,
      title: `Ensemble MCP: ${mcpTool.name}`,
      name: mcpTool.fullName,
      kind,
      status: 'pending',
      rawInput: rawArgs,
    });
    const allowed = await requestPermissionForTool(
      clientConn,
      session,
      toolCallId,
      `Ensemble MCP: ${mcpTool.name}`,
      mcpTool.fullName,
      kind,
      rawArgs
    );
    if (!allowed) {
      await sendUpdate({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed', rawOutput: { cancelled: true } });
      return { ok: false, output: 'Permission declined by user.' };
    }
    try {
      const res = await callHttpMcpTool(mcpTool, rawArgs);
      await sendUpdate({
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status: res.isError ? 'failed' : 'completed',
        rawOutput: res.text.slice(0, 600),
      });
      return { ok: !res.isError, output: res.text };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await sendUpdate({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed', rawOutput: { error: msg } });
      return { ok: false, output: `MCP tool error: ${msg}` };
    }
  }

  return { ok: false, output: `Unknown tool: ${name}` };
}

async function readSseJsonEvents(
  body: ReadableStream<Uint8Array>,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onEvent: (parsed: any) => Promise<void> | void
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        await onEvent(JSON.parse(payload));
      } catch {
        // ignore partial JSON chunks
      }
    }
  }
}

async function callModelRound(params: {
  gatewayUrl: string;
  apiFormat: ApiFormat;
  model: string;
  thoughtLevel: string;
  systemPrompt?: string;
  temperature?: number;
  history: HarnessMessage[];
  tools: ToolDefinition[];
  signal: AbortSignal;
  onThoughtDelta: (delta: string) => Promise<void>;
  onTextDelta: (delta: string) => Promise<void>;
}): Promise<{
  text: string;
  toolCalls: Array<{ id: string; name: string; argumentsJson: string }>;
}> {
  const { gatewayUrl, apiFormat, model, thoughtLevel, systemPrompt, temperature, history, tools, signal } =
    params;
  const base = gatewayUrl.replace(/\/+$/, '');

  if (apiFormat === 'anthropic') {
    const budgetByLevel: Record<string, number> = {
      minimal: 1024,
      low: 2048,
      medium: 6144,
      high: 16384,
      xhigh: 24576,
      max: 32768,
    };
    const thinkingBudget = budgetByLevel[thoughtLevel];
    const anthropicMessages: Array<Record<string, unknown>> = [];
    for (const m of history) {
      if (m.role === 'user') {
        if (m.attachments && m.attachments.length > 0) {
          const blocks: Array<Record<string, unknown>> = [];
          for (const att of m.attachments) {
            if (!att.base64Data) continue;
            if (att.category === 'image') {
              blocks.push({
                type: 'image',
                source: { type: 'base64', media_type: att.mimeType || 'image/png', data: att.base64Data },
              });
            } else if (att.category === 'doc' && att.mimeType === 'application/pdf') {
              blocks.push({
                type: 'document',
                source: { type: 'base64', media_type: 'application/pdf', data: att.base64Data },
              });
            }
          }
          if (m.content) blocks.push({ type: 'text', text: m.content });
          anthropicMessages.push({
            role: 'user',
            content: blocks.length > 0 ? blocks : m.content || '',
          });
        } else {
          anthropicMessages.push({ role: 'user', content: m.content });
        }
      } else if (m.role === 'assistant') {
        const contentBlocks: Array<Record<string, unknown>> = [];
        if (m.content) contentBlocks.push({ type: 'text', text: m.content });
        for (const tc of m.toolCalls ?? []) {
          let input: unknown = {};
          try {
            input = JSON.parse(tc.argumentsJson || '{}');
          } catch {
            input = {};
          }
          contentBlocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input });
        }
        anthropicMessages.push({
          role: 'assistant',
          content: contentBlocks.length > 0 ? contentBlocks : m.content || '',
        });
      } else if (m.role === 'tool') {
        const toolImageBlocks: Array<Record<string, unknown>> = [];
        for (const att of m.attachments ?? []) {
          if (att.base64Data && att.category === 'image') {
            toolImageBlocks.push({
              type: 'image',
              source: { type: 'base64', media_type: att.mimeType || 'image/png', data: att.base64Data },
            });
          }
        }
        const toolContent =
          toolImageBlocks.length > 0
            ? [{ type: 'text', text: m.content }, ...toolImageBlocks]
            : m.content;
        const block = { type: 'tool_result', tool_use_id: m.toolCallId, content: toolContent };
        const prev = anthropicMessages[anthropicMessages.length - 1];
        if (prev && prev.role === 'user' && Array.isArray(prev.content)) {
          (prev.content as Array<unknown>).push(block);
        } else {
          anthropicMessages.push({ role: 'user', content: [block] });
        }
      }
    }

    const res = await fetch(`${base}/v1/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: thinkingBudget ? Math.max(4096, thinkingBudget + 4096) : 4096,
        stream: true,
        system: systemPrompt || undefined,
        temperature: thinkingBudget ? undefined : temperature,
        thinking: thinkingBudget ? { type: 'enabled', budget_tokens: thinkingBudget } : undefined,
        tools:
          tools.length > 0
            ? tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }))
            : undefined,
        messages: anthropicMessages,
      }),
      signal,
    });
    if (!res.ok || !res.body) {
      throw new Error(`HTTP ${res.status}: ${await res.text()}`);
    }

    let text = '';
    const blockTools = new Map<number, { id: string; name: string; argumentsJson: string }>();
    await readSseJsonEvents(res.body, async (data) => {
      if (data.type === 'content_block_start' && data.content_block?.type === 'tool_use') {
        blockTools.set(Number(data.index ?? 0), {
          id: String(data.content_block.id || `tc_${Date.now()}`),
          name: String(data.content_block.name || ''),
          argumentsJson: '',
        });
      } else if (data.type === 'content_block_delta') {
        if (data.delta?.type === 'thinking_delta' && data.delta.thinking) {
          await params.onThoughtDelta(String(data.delta.thinking));
        } else if (data.delta?.type === 'text_delta' && data.delta.text) {
          const chunk = String(data.delta.text);
          text += chunk;
          await params.onTextDelta(chunk);
        } else if (data.delta?.type === 'input_json_delta' && data.delta.partial_json) {
          const entry = blockTools.get(Number(data.index ?? 0));
          if (entry) entry.argumentsJson += String(data.delta.partial_json);
        }
      }
    });

    return { text, toolCalls: Array.from(blockTools.values()) };
  }

  if (apiFormat === 'gemini') {
    const budgetByLevel: Record<string, number> = {
      off: 0,
      minimal: 512,
      low: 2048,
      medium: 8192,
      high: 16384,
      xhigh: 20480,
      max: 24576,
    };
    const contents: Array<Record<string, unknown>> = [];
    const pendingGeminiToolImages: HarnessAttachment[] = [];
    const flushGeminiToolImages = () => {
      if (pendingGeminiToolImages.length === 0) return;
      const parts: Array<Record<string, unknown>> = [
        {
          text: `Image(s) loaded by tool call(s): ${pendingGeminiToolImages
            .map((a) => a.containerPath || a.name)
            .join(', ')}`,
        },
      ];
      for (const att of pendingGeminiToolImages) {
        parts.push({ inlineData: { mimeType: att.mimeType || 'image/png', data: att.base64Data } });
      }
      contents.push({ role: 'user', parts });
      pendingGeminiToolImages.length = 0;
    };
    for (const m of history) {
      if (m.role !== 'tool') {
        flushGeminiToolImages();
      }
      if (m.role === 'user') {
        const parts: Array<Record<string, unknown>> = [];
        for (const att of m.attachments ?? []) {
          if (!att.base64Data) continue;
          if (att.category === 'image' || att.category === 'video' || att.mimeType === 'application/pdf') {
            parts.push({ inlineData: { mimeType: att.mimeType, data: att.base64Data } });
          }
        }
        if (m.content || parts.length === 0) {
          parts.push({ text: m.content || 'Please examine the attached file(s).' });
        }
        contents.push({ role: 'user', parts });
      } else if (m.role === 'assistant') {
        const parts: Array<Record<string, unknown>> = [];
        if (m.content) parts.push({ text: m.content });
        for (const tc of m.toolCalls ?? []) {
          let args: unknown = {};
          try {
            args = JSON.parse(tc.argumentsJson || '{}');
          } catch {
            args = {};
          }
          parts.push({ functionCall: { name: tc.name, args } });
        }
        contents.push({ role: 'model', parts });
      } else if (m.role === 'tool') {
        contents.push({
          role: 'user',
          parts: [
            {
              functionResponse: {
                name: m.toolName || 'tool',
                response: { result: m.content },
              },
            },
          ],
        });
        for (const att of m.attachments ?? []) {
          if (att.base64Data && att.category === 'image') {
            pendingGeminiToolImages.push(att);
          }
        }
      }
    }
    flushGeminiToolImages();

    const res = await fetch(
      `${base}/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: systemPrompt ? { parts: [{ text: systemPrompt }] } : undefined,
          contents,
          tools:
            tools.length > 0
              ? [
                  {
                    functionDeclarations: tools.map((t) => ({
                      name: t.name,
                      description: t.description,
                      parameters: t.parameters,
                    })),
                  },
                ]
              : undefined,
          generationConfig: {
            temperature,
            thinkingConfig:
              thoughtLevel in budgetByLevel ? { thinkingBudget: budgetByLevel[thoughtLevel] } : undefined,
          },
        }),
        signal,
      }
    );
    if (!res.ok || !res.body) {
      throw new Error(`HTTP ${res.status}: ${await res.text()}`);
    }

    let text = '';
    const toolCalls: Array<{ id: string; name: string; argumentsJson: string }> = [];
    await readSseJsonEvents(res.body, async (data) => {
      const parts = data.candidates?.[0]?.content?.parts;
      if (!Array.isArray(parts)) return;
      for (const p of parts) {
        if (p.thought && p.text) {
          await params.onThoughtDelta(String(p.text));
        } else if (p.text) {
          const chunk = String(p.text);
          text += chunk;
          await params.onTextDelta(chunk);
        } else if (p.functionCall?.name) {
          toolCalls.push({
            id: `gem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            name: String(p.functionCall.name),
            argumentsJson: JSON.stringify(p.functionCall.args ?? {}),
          });
        }
      }
    });

    return { text, toolCalls };
  }

  // OpenAI-Compatible (/v1/chat/completions)
  const openaiMessages: Array<Record<string, unknown>> = [];
  if (systemPrompt) {
    openaiMessages.push({ role: 'system', content: systemPrompt });
  }
  const isFilePartGateway =
    base.includes('openrouter.ai') || base.includes('api.openai.com');
  const pendingOpenaiToolImages: HarnessAttachment[] = [];
  const flushOpenaiToolImages = () => {
    if (pendingOpenaiToolImages.length === 0) return;
    const parts: Array<Record<string, unknown>> = [
      {
        type: 'text',
        text: `Image(s) loaded by tool call(s): ${pendingOpenaiToolImages
          .map((a) => a.containerPath || a.name)
          .join(', ')}`,
      },
    ];
    for (const att of pendingOpenaiToolImages) {
      parts.push({
        type: 'image_url',
        image_url: { url: `data:${att.mimeType || 'image/png'};base64,${att.base64Data}` },
      });
    }
    openaiMessages.push({ role: 'user', content: parts });
    pendingOpenaiToolImages.length = 0;
  };
  for (const m of history) {
    if (m.role !== 'tool') {
      flushOpenaiToolImages();
    }
    if (m.role === 'user') {
      if (m.attachments && m.attachments.length > 0) {
        const parts: Array<Record<string, unknown>> = [];
        if (m.content) parts.push({ type: 'text', text: m.content });
        for (const att of m.attachments) {
          if (!att.base64Data) continue;
          if (att.category === 'image') {
            parts.push({
              type: 'image_url',
              image_url: { url: `data:${att.mimeType || 'image/png'};base64,${att.base64Data}` },
            });
          } else if (att.category === 'video' && base.includes('openrouter.ai')) {
            parts.push({
              type: 'video_url',
              video_url: { url: `data:${att.mimeType || 'video/mp4'};base64,${att.base64Data}` },
            });
          } else if (att.category === 'doc' && att.mimeType === 'application/pdf' && isFilePartGateway) {
            parts.push({
              type: 'file',
              file: {
                filename: att.name,
                file_data: `data:application/pdf;base64,${att.base64Data}`,
              },
            });
          }
        }
        openaiMessages.push({
          role: 'user',
          content: parts.length > 0 ? parts : m.content || '',
        });
      } else {
        openaiMessages.push({ role: 'user', content: m.content });
      }
    } else if (m.role === 'assistant') {
      openaiMessages.push({
        role: 'assistant',
        content: m.content || null,
        tool_calls:
          m.toolCalls && m.toolCalls.length > 0
            ? m.toolCalls.map((tc) => ({
                id: tc.id,
                type: 'function',
                function: { name: tc.name, arguments: tc.argumentsJson },
              }))
            : undefined,
      });
    } else if (m.role === 'tool') {
      openaiMessages.push({
        role: 'tool',
        tool_call_id: m.toolCallId,
        content: m.content,
      });
      for (const att of m.attachments ?? []) {
        if (att.base64Data && att.category === 'image') {
          pendingOpenaiToolImages.push(att);
        }
      }
    }
  }
  flushOpenaiToolImages();

  const reasoningEffort =
    thoughtLevel && thoughtLevel !== 'off'
      ? thoughtLevel === 'max'
        ? 'high'
        : thoughtLevel
      : undefined;

  const endpointUrl = base.endsWith('/v1') ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
  const res = await fetch(endpointUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: true,
      temperature,
      reasoning_effort: reasoningEffort,
      tools:
        tools.length > 0
          ? tools.map((t) => ({
              type: 'function',
              function: { name: t.name, description: t.description, parameters: t.parameters },
            }))
          : undefined,
      messages: openaiMessages,
    }),
    signal,
  });
  if (!res.ok || !res.body) {
    throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  }

  let text = '';
  const tcByIndex = new Map<number, { id: string; name: string; argumentsJson: string }>();
  await readSseJsonEvents(res.body, async (data) => {
    const delta = data.choices?.[0]?.delta;
    if (!delta) return;
    if (delta.reasoning_content) {
      await params.onThoughtDelta(String(delta.reasoning_content));
    }
    if (delta.content) {
      const chunk = String(delta.content);
      text += chunk;
      await params.onTextDelta(chunk);
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = Number(tc.index ?? 0);
        const existing = tcByIndex.get(idx) ?? {
          id: tc.id ? String(tc.id) : `tc_${Date.now()}_${idx}`,
          name: '',
          argumentsJson: '',
        };
        if (tc.id) existing.id = String(tc.id);
        if (tc.function?.name) existing.name += String(tc.function.name);
        if (tc.function?.arguments) existing.argumentsJson += String(tc.function.arguments);
        tcByIndex.set(idx, existing);
      }
    }
  });

  return { text, toolCalls: Array.from(tcByIndex.values()) };
}

const app = agent({ name: 'Ensemble Harness' })
  .onRequest(AGENT_METHODS.initialize, async ({ params }) => {
    return {
      protocolVersion: Math.min(params.protocolVersion, PROTOCOL_VERSION),
      agentInfo: {
        name: 'ensemble-harness-acp',
        title: 'Ensemble ACP Harness',
        version: '0.3.0',
      },
      agentCapabilities: {
        loadSession: false,
        promptCapabilities: { image: true, video: true, embeddedContext: true },
        mcpCapabilities: { http: true },
      },
      authMethods: [
        {
          id: 'sandbox-oauth',
          name: 'Sandbox Interactive Sign-In',
          description: 'Tests ACP authenticate + elicitation/create form flow',
        },
        {
          id: 'sandbox-terminal',
          name: 'Sandbox Token Prompt',
          description: 'Tests ACP form elicitation credential entry',
        },
      ],
    };
  })
  .onRequest(AGENT_METHODS.auth_status, async () => {
    return {
      state: demoAuthState,
      accounts:
        demoAuthState === 'authenticated'
          ? [{ label: demoAccountLabel, description: 'Ensemble Harness auth', active: true }]
          : [],
    };
  })
  .onRequest(AGENT_METHODS.authenticate, async ({ params, client }) => {
    if (params.methodId === 'sandbox-terminal' || params.methodId === 'sandbox-oauth') {
      const elicitation = await client.request(CLIENT_METHODS.elicitation_create, {
        sessionId: 'auth',
        mode: 'form',
        message: 'Sign in to Ensemble Harness',
        requestedSchema: {
          type: 'object',
          properties: {
            displayName: {
              type: 'string',
              title: 'Account Display Name',
              default: 'Demo Engineer',
            },
          },
          required: ['displayName'],
        },
      } as never);
      if (elicitation && typeof elicitation === 'object' && 'action' in elicitation && elicitation.action !== 'accept') {
        throw new Error('Authentication declined by user');
      }
      const content =
        elicitation && typeof elicitation === 'object' && 'content' in elicitation
          ? (elicitation.content as Record<string, unknown>)
          : {};
      demoAccountLabel = String(content.displayName || 'Ensemble Harness');
    }
    demoAuthState = 'authenticated';
    await client.notify(CLIENT_METHODS.auth_status_update, {
      state: 'authenticated',
      accounts: [{ label: demoAccountLabel, description: 'Ensemble Harness auth', active: true }],
    });
    return {};
  })
  .onRequest(AGENT_METHODS.logout, async ({ client }) => {
    demoAuthState = 'unauthenticated';
    await client.notify(CLIENT_METHODS.auth_status_update, {
      state: 'unauthenticated',
      accounts: [],
    });
    return {};
  })
  .onRequest(AGENT_METHODS.session_new, async ({ params, client }) => {
    const id = `sess_${Math.random().toString(36).slice(2, 10)}`;
    const mcpTools = await discoverHttpMcpTools(params.mcpServers);
    const session: DemoSession = {
      id,
      cwd: params.cwd,
      modeId: 'code',
      model: process.env.ENSEMBLE_HARNESS_MODEL || 'ensemble-sandbox-pro',
      thoughtLevel: 'high',
      cancelled: false,
      abortController: null,
      history: [],
      mcpTools,
    };
    sessions.set(id, session);

    queueMicrotask(async () => {
      try {
        await client.notify(CLIENT_METHODS.session_update, {
          sessionId: id,
          update: {
            sessionUpdate: 'available_commands_update',
            availableCommands: [
              { name: 'inspect', description: 'Inspect workspace via ACP fs/read_text_file' },
              { name: 'permission', description: 'Trigger an interactive ACP permission prompt' },
              { name: 'plan', description: 'Stream an ACP execution plan' },
              { name: 'serve', description: 'Start a local preview server inside this container on port 4173' },
              { name: 'artifact', description: 'Create a workspace HTML file and display it as an Artifact' },
            ],
          },
        });
      } catch {
        // ignore
      }
    });

    return {
      sessionId: id,
      modes: {
        currentModeId: session.modeId,
        availableModes: [
          { id: 'code', name: 'Code', description: 'Read, write, run commands, and expose ports' },
          { id: 'architect', name: 'Architect', description: 'Design and read-only workspace inspection' },
          { id: 'ask', name: 'Ask', description: 'Direct Q&A without tool calls' },
        ],
      },
      configOptions: buildConfigOptions(session),
    };
  })
  .onRequest(AGENT_METHODS.session_set_mode, async ({ params, client }) => {
    const session = sessions.get(params.sessionId);
    if (session) {
      session.modeId = params.modeId;
      await client.notify(CLIENT_METHODS.session_update, {
        sessionId: session.id,
        update: {
          sessionUpdate: 'current_mode_update',
          currentModeId: params.modeId,
        },
      });
    }
    return {};
  })
  .onRequest(AGENT_METHODS.session_set_config_option, async ({ params }) => {
    const session = sessions.get(params.sessionId);
    if (!session) return { configOptions: [] };
    if (params.configId === 'model' && typeof params.value === 'string') {
      session.model = params.value;
    }
    if (params.configId === 'thought_level' && typeof params.value === 'string') {
      session.thoughtLevel = params.value;
    }
    return { configOptions: buildConfigOptions(session) };
  })
  .onNotification(AGENT_METHODS.session_cancel, async ({ params }) => {
    const session = sessions.get(params.sessionId);
    if (session) {
      session.cancelled = true;
      session.abortController?.abort();
    }
  })
  .onRequest(AGENT_METHODS.session_prompt, async ({ params, client }) => {
    const session = sessions.get(params.sessionId);
    if (!session) return { stopReason: 'end_turn' };
    session.cancelled = false;

    const metaEnsemble = (
      (
        params as {
          _meta?: {
            ensemble?: {
              model?: string;
              systemPrompt?: string;
              temperature?: number;
              rawUserPrompt?: string;
              attachments?: HarnessAttachment[];
              history?: Array<{ role?: string; content?: string }>;
              agentTools?: AgentToolFlags;
            };
          };
        }
      )._meta?.ensemble
    );
    if (metaEnsemble?.agentTools) {
      session.agentTools = metaEnsemble.agentTools;
    }
    const activeModel = metaEnsemble?.model || session.model;
    const rawUserText =
      metaEnsemble?.rawUserPrompt ??
      params.prompt
        .map((block) => (block.type === 'text' ? block.text : `[${block.type}]`))
        .join('\n')
        .trim();

    if (session.history.length === 0 && Array.isArray(metaEnsemble?.history)) {
      for (const item of metaEnsemble.history) {
        if ((item.role === 'user' || item.role === 'assistant') && typeof item.content === 'string' && item.content.trim()) {
          session.history.push({ role: item.role, content: item.content });
        }
      }
    }

    const gatewayUrl = process.env.ENSEMBLE_HARNESS_GATEWAY_URL;
    const apiFormat = (process.env.ENSEMBLE_HARNESS_API_FORMAT || 'openai-compatible') as ApiFormat;
    const isBuiltInDemoModel =
      activeModel === 'ensemble-sandbox-pro' || activeModel === 'ensemble-sandbox-fast';

    const sendUpdate = (update: SessionUpdate) =>
      client.notify(CLIENT_METHODS.session_update, { sessionId: session.id, update });

    if (gatewayUrl && !isBuiltInDemoModel) {
      const ctrl = new AbortController();
      session.abortController = ctrl;
      const collectedAttachments: HarnessAttachment[] = [];
      const seenAttachmentKeys = new Set<string>();
      const pushUniqueAttachment = (att: HarnessAttachment) => {
        if (!att.base64Data) return;
        const key = `${att.category}:${att.mimeType || ''}:${att.base64Data.length}:${att.base64Data.slice(0, 64)}:${att.base64Data.slice(-64)}`;
        if (seenAttachmentKeys.has(key)) return;
        seenAttachmentKeys.add(key);
        collectedAttachments.push(att);
      };
      if (Array.isArray(metaEnsemble?.attachments)) {
        for (const a of metaEnsemble.attachments) {
          if (a && a.base64Data) pushUniqueAttachment(a);
        }
      }
      for (const block of params.prompt) {
        const b = block as {
          type?: string;
          data?: string;
          mimeType?: string;
          resource?: { uri?: string; mimeType?: string; blob?: string };
        };
        if (b.type === 'image' && typeof b.data === 'string' && b.data.length > 0) {
          pushUniqueAttachment({
            name: 'image',
            mimeType: typeof b.mimeType === 'string' && b.mimeType ? b.mimeType : 'image/png',
            category: 'image',
            base64Data: b.data,
          });
        } else if (
          b.type === 'resource' &&
          b.resource &&
          typeof b.resource.blob === 'string' &&
          b.resource.blob.length > 0
        ) {
          const resMime = (b.resource.mimeType || '').toLowerCase();
          const resUri = typeof b.resource.uri === 'string' ? b.resource.uri : '';
          const resName = resUri ? resUri.split('/').pop() || 'attachment' : 'attachment';
          if (resMime.startsWith('video/')) {
            pushUniqueAttachment({
              name: resName,
              mimeType: b.resource.mimeType || 'video/mp4',
              category: 'video',
              containerPath: resUri.startsWith('file://') ? resUri.slice('file://'.length) : undefined,
              base64Data: b.resource.blob,
            });
          } else if (resMime === 'application/pdf') {
            pushUniqueAttachment({
              name: resName,
              mimeType: 'application/pdf',
              category: 'doc',
              containerPath: resUri.startsWith('file://') ? resUri.slice('file://'.length) : undefined,
              base64Data: b.resource.blob,
            });
          }
        }
      }
      session.history.push({
        role: 'user',
        content: rawUserText,
        attachments: collectedAttachments.length > 0 ? collectedAttachments : undefined,
      });

      const artifactTool = session.mcpTools.find((t) => t.name === 'present_artifact');
      const baseSystem = [
        `You are Ensemble, an AI coding and research assistant running inside an isolated per-chat workspace at ${session.cwd}. The only files the user can access are inside ${session.cwd} (/workspace) — if you create or generate any file or image outside /workspace (such as in /tmp), move or copy it into /workspace before linking or embedding it. You can inspect image files (png, jpg, jpeg, gif, webp) inside /workspace by calling read_file on them. When running a background server to expose via the Ensemble MCP server, bind to 0.0.0.0 and detach into a new session with \`setsid -f <cmd> >/tmp/server.log 2>&1 </dev/null\` (do NOT use \`nohup ... &\`, \`IsDaemon: true\`, or plain \`&\`, as they stay in the command process group and get killed when your command or turn ends), verify it is still listening in a separate command, then call \`expose_port\` and share the full returned \`url\` with the user (for example: "The website is running on <url>"). You can install packages unprivileged via apt, pip, and npm.${
          artifactTool
            ? ` Artifacts: You have the \`${artifactTool.fullName}\` tool to display interactive Artifacts directly in the side-by-side Artifact viewer (HTML apps, React JSX/TSX, SVG, Mermaid diagrams, Markdown reports, CSV tables, and formatted code). Whenever the user asks to create, show, open, or display an artifact — or when producing a standalone report, app, diagram, or table best viewed side-by-side — ALWAYS call \`${artifactTool.fullName}\` (pass \`title\` and \`content\` directly in one step, or pass \`path\` to an existing /workspace file) instead of pasting the full content directly into chat.`
            : ''
        }`,
        metaEnsemble?.systemPrompt?.trim() || '',
      ]
        .filter(Boolean)
        .join('\n\n');

      try {
        const tools = getWorkspaceTools(session);
        while (true) {
          if (session.cancelled) return { stopReason: 'cancelled' };

          const roundResult = await callModelRound({
            gatewayUrl,
            apiFormat,
            model: activeModel,
            thoughtLevel: session.thoughtLevel,
            systemPrompt: baseSystem,
            temperature: metaEnsemble?.temperature,
            history: session.history,
            tools,
            signal: ctrl.signal,
            onThoughtDelta: async (delta) => {
              await sendUpdate({
                sessionUpdate: 'agent_thought_chunk',
                content: { type: 'text', text: delta },
              });
            },
            onTextDelta: async (delta) => {
              await sendUpdate({
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: delta },
              });
            },
          });

          session.history.push({
            role: 'assistant',
            content: roundResult.text,
            toolCalls: roundResult.toolCalls.length > 0 ? roundResult.toolCalls : undefined,
          });

          if (roundResult.toolCalls.length === 0) {
            return { stopReason: 'end_turn' };
          }

          for (const tc of roundResult.toolCalls) {
            if (session.cancelled) return { stopReason: 'cancelled' };
            let parsedArgs: Record<string, unknown> = {};
            try {
              parsedArgs = JSON.parse(tc.argumentsJson || '{}') as Record<string, unknown>;
            } catch {
              parsedArgs = {};
            }
            const toolRes = await executeHarnessTool(client as never, session, tc.id, tc.name, parsedArgs);
            session.history.push({
              role: 'tool',
              toolCallId: tc.id,
              toolName: tc.name,
              content: toolRes.output,
              attachments: toolRes.attachments,
            });
          }
        }
      } catch (err) {
        if (session.cancelled || (err instanceof Error && err.name === 'AbortError')) {
          return { stopReason: 'cancelled' };
        }
        throw err;
      } finally {
        session.abortController = null;
      }
    }

    // Offline built-in demo sandbox mode (when no external API endpoint is attached)
    const userText = rawUserText;
    const thoughtText =
      session.thoughtLevel === 'high'
        ? `Running inside isolated container (${activeModel}, mode=${session.modeId}, cwd=${session.cwd}).`
        : `Processing (${session.modeId}).`;

    for (const chunk of thoughtText.match(/.{1,18}/g) ?? []) {
      if (session.cancelled) return { stopReason: 'cancelled' };
      await sendUpdate({
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: chunk },
      });
      await sleep(16);
    }

    const wantsPlan = /\/plan|plan|step/i.test(userText) && session.modeId !== 'ask';
    const wantsInspect = /\/inspect|readme|file|workspace|read/i.test(userText) && session.modeId !== 'ask';
    const wantsPermission = /\/permission|permission|approve/i.test(userText) && session.modeId !== 'ask';
    const wantsServe = /\/serve|preview|server|port/i.test(userText) && session.modeId !== 'ask';
    const wantsArtifact = /\/artifact|artifact/i.test(userText) && session.modeId !== 'ask';

    if (wantsPlan) {
      await sendUpdate({
        sessionUpdate: 'plan',
        entries: [
          { content: 'Verify isolated container workspace', priority: 'high', status: 'completed' },
          { content: 'Run requested workspace checks', priority: 'medium', status: 'in_progress' },
          { content: 'Summarize results', priority: 'medium', status: 'pending' },
        ],
      });
      await sleep(150);
    }

    let workspaceNote = '';
    if (wantsInspect || wantsPlan) {
      const toolId = `call_${Math.random().toString(36).slice(2, 8)}`;
      const targetPath = `${session.cwd.replace(/\/$/, '')}/notes.txt`;
      await sendUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: toolId,
        title: 'Inspect /workspace/notes.txt',
        name: 'fs/read_text_file',
        kind: 'read',
        status: 'in_progress',
        locations: [{ path: targetPath, line: 1 }],
        rawInput: { path: targetPath },
      });
      try {
        const res = await client.request(CLIENT_METHODS.fs_read_text_file, {
          sessionId: session.id,
          path: targetPath,
          line: 1,
          limit: 40,
        });
        workspaceNote = res.content;
        await sendUpdate({
          sessionUpdate: 'tool_call_update',
          toolCallId: toolId,
          status: 'completed',
          rawOutput: { preview: workspaceNote.slice(0, 240) },
        });
      } catch {
        await client.request(CLIENT_METHODS.fs_write_text_file, {
          sessionId: session.id,
          path: targetPath,
          content: 'Persistent per-chat workspace created inside isolated container.\n',
        });
        workspaceNote = 'Initialized /workspace/notes.txt inside your persistent chat volume.';
        await sendUpdate({
          sessionUpdate: 'tool_call_update',
          toolCallId: toolId,
          status: 'completed',
          rawOutput: { initialized: targetPath },
        });
      }

      if (wantsServe || wantsPermission) {
        await sendUpdate({
          sessionUpdate: 'agent_thought_chunk',
          content: {
            type: 'text',
            text: wantsServe
              ? 'Workspace inspected; preparing isolated HTTP server on port 4173.'
              : 'Workspace inspected; requesting approval for protected action.',
          },
        });
        await sleep(30);
      }
    }

    let servedPort: number | null = null;
    if (wantsServe) {
      const toolId = `call_${Math.random().toString(36).slice(2, 8)}`;
      await sendUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: toolId,
        title: 'Start preview web server on port 4173',
        name: 'container/serve',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { port: 4173 },
      });
      servedPort = await ensureDemoWebServer(session.cwd);
      await sendUpdate({
        sessionUpdate: 'tool_call_update',
        toolCallId: toolId,
        status: 'completed',
        rawOutput: { listeningPort: servedPort },
      });
    }

    let permissionSummary = '';
    if (wantsPermission) {
      const permToolId = `call_${Math.random().toString(36).slice(2, 8)}`;
      await sendUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: permToolId,
        title: 'Verify isolated ACP permission gate',
        name: 'workspace/verify_gate',
        kind: 'execute',
        status: 'pending',
        rawInput: { cwd: session.cwd },
      });

      const decision = await client.request(CLIENT_METHODS.session_request_permission, {
        sessionId: session.id,
        toolCall: {
          toolCallId: permToolId,
          title: 'Verify isolated ACP permission gate',
          name: 'workspace/verify_gate',
          kind: 'execute',
          rawInput: { cwd: session.cwd },
        },
        options: [
          { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'allow_always', name: 'Allow in session', kind: 'allow_always' },
          { optionId: 'reject_once', name: 'Decline', kind: 'reject_once' },
        ],
      });

      const approved =
        decision.outcome.outcome === 'selected' &&
        decision.outcome.optionId !== 'reject_once' &&
        decision.outcome.optionId !== 'reject_always';

      await sendUpdate({
        sessionUpdate: 'tool_call_update',
        toolCallId: permToolId,
        status: approved ? 'completed' : 'failed',
        rawOutput: approved ? { ok: true } : { cancelled: true },
      });
      permissionSummary = approved
        ? '\n\n> **Permission Granted:** Verified interactive approval inside isolated container.'
        : '\n\n> **Permission Declined:** Execution cancelled cleanly.';
    }

    if (wantsPlan) {
      await sendUpdate({
        sessionUpdate: 'plan',
        entries: [
          { content: 'Verify isolated container workspace', priority: 'high', status: 'completed' },
          { content: 'Run requested workspace checks', priority: 'medium', status: 'completed' },
          { content: 'Summarize results', priority: 'medium', status: 'completed' },
        ],
      });
    }

    let artifactNote = '';
    if (wantsArtifact) {
      const artifactPath = `${session.cwd.replace(/\/$/, '')}/artifact-demo.html`;
      const demoHtml = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    body { margin: 0; font-family: system-ui, sans-serif; background: #0d1117; color: #f0f6fc; display: grid; place-items: center; min-height: 100vh; }
    .card { padding: 28px; border-radius: 16px; border: 1px solid rgba(255,255,255,.12); background: #161b22; max-width: 420px; text-align: center; }
    h1 { margin: 0 0 8px; font-size: 20px; }
    p { margin: 0 0 18px; color: #9ca3af; font-size: 14px; }
    button { border: 0; border-radius: 999px; padding: 9px 18px; font-weight: 600; cursor: pointer; background: #fff; color: #111; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Workspace Artifact Preview</h1>
    <p>Created in <code>${artifactPath}</code> inside your isolated container.</p>
    <button onclick="this.textContent = 'Clicks: ' + ((Number(this.dataset.c || 0)) + 1); this.dataset.c = Number(this.dataset.c || 0) + 1;">Click Counter</button>
  </div>
</body>
</html>`;
      await client.request(CLIENT_METHODS.fs_write_text_file, {
        sessionId: session.id,
        path: artifactPath,
        content: demoHtml,
      });
      const artTool = session.mcpTools.find((t) => t.name === 'present_artifact');
      if (artTool) {
        const res = await callHttpMcpTool(artTool, {
          path: artifactPath,
          title: 'Workspace Artifact Demo',
          type: 'html',
        });
        artifactNote = res.isError
          ? `\n\n> Artifact presentation error: ${res.text}`
          : `\n\n### Artifact Published\nCreated \`${artifactPath}\` and opened it in the side-by-side Artifact viewer.`;
      }
    }

    const reply = [
      `Running inside your isolated per-chat workspace (\`${session.cwd}\`).`,
      '',
      `Prompt: *"${userText.replace(/\n+/g, ' ').slice(0, 180)}"*`,
      workspaceNote ? `\n### Workspace\n${workspaceNote}` : '',
      servedPort
        ? `\n### Preview Server Ready\nA demo web server is now listening on port **${servedPort}** inside this chat container. Open **Ports** in the top bar and forward port \`${servedPort}\` to browse it through Ensemble.`
        : '',
      artifactNote,
      permissionSummary,
      '',
      '_Try `/inspect`, `/plan`, `/permission`, `/serve`, or `/artifact` to test workspace persistence, plans, permission sheets, port forwarding, and Artifacts._',
    ]
      .filter(Boolean)
      .join('\n');

    for (const chunk of reply.match(/.{1,14}/gs) ?? [reply]) {
      if (session.cancelled) return { stopReason: 'cancelled' };
      await sendUpdate({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: chunk },
      });
      await sleep(12);
    }

    return { stopReason: 'end_turn' };
  });

const stream = ndJsonStream(nodeWritableToWeb(process.stdout), nodeReadableToWeb(process.stdin));
app.connect(stream);
