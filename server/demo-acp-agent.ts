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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
        version: '0.1.0',
      },
      agentCapabilities: {
        loadSession: false,
        promptCapabilities: {
          embeddedContext: true,
        },
      },
    };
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
              {
                name: 'inspect',
                description: 'Read a file via ACP fs/read_text_file in the workspace',
                input: { hint: 'README.md' },
              },
              {
                name: 'permission',
                description: 'Trigger an interactive ACP permission approval sheet',
              },
              {
                name: 'plan',
                description: 'Stream an ACP execution plan and multi-step tool run',
              },
            ],
          },
        });
      } catch {
        // ignore if connection closed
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
    if (!session) {
      return { configOptions: [] };
    }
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
    }
  })
  .onRequest(AGENT_METHODS.session_prompt, async ({ params, client }) => {
    const session = sessions.get(params.sessionId);
    if (!session) {
      return { stopReason: 'end_turn' };
    }
    session.cancelled = false;

    const userText = params.prompt
      .map((block) => (block.type === 'text' ? block.text : `[${block.type}]`))
      .join('\n')
      .trim();

    const sendUpdate = (update: SessionUpdate) =>
      client.notify(CLIENT_METHODS.session_update, {
        sessionId: session.id,
        update,
      });

    // 1. Stream thought chunks
    const thoughtText =
      session.thoughtLevel === 'high'
        ? `Analyzing prompt over ACP JSON-RPC 2.0 (${session.model}, mode=${session.modeId}, cwd=${session.cwd}). Checking whether workspace inspection or permission demonstration is requested.`
        : `Processing via ACP (${session.modeId}).`;

    for (const chunk of thoughtText.match(/.{1,18}/g) ?? []) {
      if (session.cancelled) return { stopReason: 'cancelled' };
      await sendUpdate({
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: chunk },
      });
      await sleep(18);
    }

    const wantsPlan = /\/plan|plan|architect|step/i.test(userText) && session.modeId !== 'ask';
    const wantsInspect = /\/inspect|readme|file|workspace|read/i.test(userText) && session.modeId !== 'ask';
    const wantsPermission = /\/permission|permission|approve|write|run|test/i.test(userText) && session.modeId !== 'ask';

    if (wantsPlan) {
      await sendUpdate({
        sessionUpdate: 'plan',
        entries: [
          { content: 'Verify ACP protocol capabilities & workspace context', priority: 'high', status: 'completed' },
          { content: 'Inspect workspace manifest via fs/read_text_file', priority: 'medium', status: 'in_progress' },
          { content: 'Synthesize architectural response', priority: 'medium', status: 'pending' },
        ],
      });
      await sleep(180);
    }

    let inspectedReadme = '';
    if (wantsInspect || wantsPlan) {
      const toolId = `call_${Math.random().toString(36).slice(2, 8)}`;
      const targetPath = `${session.cwd.replace(/\/$/, '')}/README.md`;
      await sendUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: toolId,
        title: 'Read README.md via ACP fs/read_text_file',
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
        inspectedReadme = res.content;
        await sendUpdate({
          sessionUpdate: 'tool_call_update',
          toolCallId: toolId,
          status: 'completed',
          rawOutput: { preview: inspectedReadme.slice(0, 240) },
        });
      } catch (err) {
        await sendUpdate({
          sessionUpdate: 'tool_call_update',
          toolCallId: toolId,
          status: 'failed',
          rawOutput: { error: err instanceof Error ? err.message : String(err) },
        });
      }
    }

    let permissionSummary = '';
    if (wantsPermission) {
      const permToolId = `call_${Math.random().toString(36).slice(2, 8)}`;
      await sendUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: permToolId,
        title: 'Simulated sensitive action (ACP permission gate)',
        name: 'workspace/verify_harness',
        kind: 'execute',
        status: 'pending',
        rawInput: { command: 'echo "Official ACP harness verified"', cwd: session.cwd },
      });

      const decision = await client.request(CLIENT_METHODS.session_request_permission, {
        sessionId: session.id,
        toolCall: {
          toolCallId: permToolId,
          title: 'Simulated sensitive action (ACP permission gate)',
          name: 'workspace/verify_harness',
          kind: 'execute',
          rawInput: { command: 'echo "Official ACP harness verified"', cwd: session.cwd },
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
        rawOutput: approved
          ? { stdout: 'Official ACP harness verified', exitCode: 0 }
          : { cancelled: true, reason: 'Permission declined by user' },
      });
      permissionSummary = approved
        ? '\n\n> **Permission Granted:** The ACP `session/request_permission` handshake succeeded cleanly.'
        : '\n\n> **Permission Declined:** The harness respected your refusal without executing the action.';
    }

    if (wantsPlan) {
      await sendUpdate({
        sessionUpdate: 'plan',
        entries: [
          { content: 'Verify ACP protocol capabilities & workspace context', priority: 'high', status: 'completed' },
          { content: 'Inspect workspace manifest via fs/read_text_file', priority: 'medium', status: 'completed' },
          { content: 'Synthesize architectural response', priority: 'medium', status: 'completed' },
        ],
      });
    }

    const reply = [
      `Connected to **Ensemble ACP Sandbox** over real \`stdio\` JSON-RPC 2.0 (\`PROTOCOL_VERSION=${PROTOCOL_VERSION}\`).`,
      '',
      `You asked: *"${userText.replace(/\n+/g, ' ').slice(0, 180)}"*`,
      '',
      '### Why Ensemble + ACP avoids account bans',
      '- **No token extraction or spoofing:** Official harnesses (`claude-agent-acp`, `codex-acp`, `opencode acp`, `gemini --acp`, `antigravity-acp`) run locally as subprocesses using their own sanctioned auth.',
      '- **Standardized UI capabilities:** Thoughts, plans, file reads, terminal calls, and permission prompts stream over `session/update` and `session/request_permission`.',
      inspectedReadme
        ? `\n### Workspace \`README.md\` snapshot\n\`\`\`markdown\n${inspectedReadme.trim()}\n\`\`\``
        : '',
      permissionSummary,
      '',
      '_Try `/inspect`, `/plan`, or `/permission` to trigger live ACP tool calls, plans, and interactive permission cards — or switch the top selector to any official ACP harness or LibreChat API endpoint._',
    ]
      .filter(Boolean)
      .join('\n');

    const chunks = reply.match(/.{1,14}/gs) ?? [reply];
    for (const chunk of chunks) {
      if (session.cancelled) {
        return { stopReason: 'cancelled' };
      }
      await sendUpdate({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: chunk },
      });
      await sleep(14);
    }

    return { stopReason: 'end_turn' };
  });

const stream = ndJsonStream(nodeWritableToWeb(process.stdout), nodeReadableToWeb(process.stdin));
app.connect(stream);
