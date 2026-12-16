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

interface DemoSession {
  id: string;
  cwd: string;
  modeId: string;
  model: string;
  thoughtLevel: string;
  cancelled: boolean;
}

const sessions = new Map<string, DemoSession>();
let demoWebServer: Server | null = null;
let demoAuthState: 'authenticated' | 'unauthenticated' = 'authenticated';
let demoAccountLabel = 'Sandbox Demo User';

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
      description: 'Sandbox model profile for testing ACP config updates',
      category: 'model',
      type: 'select',
      currentValue: session.model,
      options: [
        {
          value: 'ensemble-sandbox-pro',
          name: 'Ensemble Sandbox Pro',
          description: 'Full reasoning, plan & permission demo',
        },
        {
          value: 'ensemble-sandbox-fast',
          name: 'Ensemble Sandbox Fast',
          description: 'Quick low-latency ACP stream',
        },
      ],
    },
    {
      id: 'thought_level',
      name: 'Thinking',
      description: 'Controls streamed agent_thought_chunk verbosity',
      category: 'thought_level',
      type: 'select',
      currentValue: session.thoughtLevel,
      options: [
        { value: 'high', name: 'High' },
        { value: 'low', name: 'Low' },
      ],
    },
  ];
}

const app = agent({ name: 'Ensemble ACP Sandbox' })
  .onRequest(AGENT_METHODS.initialize, async ({ params }) => {
    return {
      protocolVersion: Math.min(params.protocolVersion, PROTOCOL_VERSION),
      agentInfo: {
        name: 'ensemble-sandbox-acp',
        title: 'Ensemble ACP Sandbox',
        version: '0.2.0',
      },
      agentCapabilities: {
        loadSession: false,
        promptCapabilities: { embeddedContext: true },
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
          ? [{ label: demoAccountLabel, description: 'Isolated ACP sandbox auth', active: true }]
          : [],
    };
  })
  .onRequest(AGENT_METHODS.authenticate, async ({ params, client }) => {
    if (params.methodId === 'sandbox-terminal' || params.methodId === 'sandbox-oauth') {
      const elicitation = await client.request(CLIENT_METHODS.elicitation_create, {
        sessionId: 'auth',
        mode: 'form',
        message: 'Sign in to Ensemble ACP Sandbox',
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
      demoAccountLabel = String(content.displayName || 'Sandbox Demo User');
    }
    demoAuthState = 'authenticated';
    await client.notify(CLIENT_METHODS.auth_status_update, {
      state: 'authenticated',
      accounts: [{ label: demoAccountLabel, description: 'Isolated ACP sandbox auth', active: true }],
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
    const session: DemoSession = {
      id,
      cwd: params.cwd,
      modeId: 'code',
      model: 'ensemble-sandbox-pro',
      thoughtLevel: 'high',
      cancelled: false,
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
          { id: 'code', name: 'Code', description: 'Read, plan, and request edits' },
          { id: 'architect', name: 'Architect', description: 'Design and review only' },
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
    if (session) session.cancelled = true;
  })
  .onRequest(AGENT_METHODS.session_prompt, async ({ params, client }) => {
    const session = sessions.get(params.sessionId);
    if (!session) return { stopReason: 'end_turn' };
    session.cancelled = false;

    const userText = params.prompt
      .map((block) => (block.type === 'text' ? block.text : `[${block.type}]`))
      .join('\n')
      .trim();

    const sendUpdate = (update: SessionUpdate) =>
      client.notify(CLIENT_METHODS.session_update, { sessionId: session.id, update });

    const thoughtText =
      session.thoughtLevel === 'high'
        ? `Running inside isolated container (${session.model}, mode=${session.modeId}, cwd=${session.cwd}).`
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

    const reply = [
      `Running inside your isolated per-chat workspace (\`${session.cwd}\`).`,
      '',
      `Prompt: *"${userText.replace(/\n+/g, ' ').slice(0, 180)}"*`,
      workspaceNote ? `\n### Workspace\n${workspaceNote}` : '',
      servedPort
        ? `\n### Preview Server Ready\nA demo web server is now listening on port **${servedPort}** inside this chat container. Open **Ports** in the top bar and forward port \`${servedPort}\` to browse it through Ensemble.`
        : '',
      permissionSummary,
      '',
      '_Try `/inspect`, `/plan`, `/permission`, or `/serve` to test workspace persistence, plans, permission sheets, and container port forwarding._',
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
