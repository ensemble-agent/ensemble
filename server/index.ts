import { createServer } from 'node:http';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ChatMessage, WsClientMessage, WsServerMessage } from '../shared/types.js';
import {
  createConversation,
  defaultProjectRoot,
  deleteConversation,
  deleteHarness,
  deleteMessagesFrom,
  getConversation,
  getHarness,
  listConversations,
  listHarnesses,
  listMessages,
  saveMessage,
  updateConversation,
  upsertHarness,
} from './db.js';
import { AcpManager } from './acp-manager.js';
import { cancelApiTurn, runDirectApiTurn } from './api-runner.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 3001);

const app = express();
app.use(cors());
app.use(express.json({ limit: '4mb' }));

const server = createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

const subscriptions = new Map<WebSocket, Set<string>>();

function broadcast(conversationId: string, msg: WsServerMessage): void {
  const raw = JSON.stringify(msg);
  for (const [ws, convIds] of subscriptions.entries()) {
    if (ws.readyState === ws.OPEN && (convIds.has(conversationId) || convIds.has('*'))) {
      ws.send(raw);
    }
  }
}

const acpManager = new AcpManager(broadcast);

// REST endpoints
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    projectRoot: defaultProjectRoot,
    dockerAvailable: acpManager.listManagedContainers !== undefined,
  });
});

app.get('/api/containers', (_req, res) => {
  res.json({ containers: acpManager.listManagedContainers() });
});

app.delete('/api/containers/:name', (req, res) => {
  const ok = acpManager.killManagedContainer(req.params.name);
  res.json({ ok });
});

app.get('/api/harnesses', (_req, res) => {
  res.json({ harnesses: listHarnesses() });
});

app.post('/api/harnesses', (req, res) => {
  const body = req.body;
  if (!body?.name || !body?.kind) {
    res.status(400).json({ error: 'name and kind are required' });
    return;
  }
  const id =
    body.id?.trim() ||
    `${body.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${Math.random().toString(36).slice(2, 6)}`;
  const saved = upsertHarness({ ...body, id });
  res.json({ harness: saved });
});

app.put('/api/harnesses/:id', (req, res) => {
  const existing = getHarness(req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'Harness not found' });
    return;
  }
  const saved = upsertHarness({
    ...existing,
    ...req.body,
    id: req.params.id,
    name: req.body.name ?? existing.name,
    kind: req.body.kind ?? existing.kind,
  });
  res.json({ harness: saved });
});

app.delete('/api/harnesses/:id', (req, res) => {
  const deleted = deleteHarness(req.params.id);
  if (!deleted) {
    res.status(400).json({ error: 'Cannot delete built-in or missing harness' });
    return;
  }
  res.json({ ok: true });
});

app.post('/api/harnesses/:id/probe', async (req, res) => {
  const harness = getHarness(req.params.id);
  if (!harness) {
    res.status(404).json({ error: 'Harness not found' });
    return;
  }
  const cwd = req.body?.cwd || harness.defaultCwd || defaultProjectRoot;
  const result = await acpManager.probeHarness(harness, cwd);
  res.json(result);
});

app.get('/api/conversations', (_req, res) => {
  res.json({ conversations: listConversations() });
});

app.post('/api/conversations', (req, res) => {
  const id = req.body?.id || `conv_${Math.random().toString(36).slice(2, 10)}`;
  const conv = createConversation({
    id,
    title: req.body?.title || 'New conversation',
    harnessId: req.body?.harnessId || 'ensemble-sandbox',
    modelId: req.body?.modelId ?? null,
    cwd: req.body?.cwd || defaultProjectRoot,
    permissionPolicy: req.body?.permissionPolicy || 'ask',
    systemPrompt: req.body?.systemPrompt ?? null,
  });
  res.json({ conversation: conv });
});

app.get('/api/conversations/:id', (req, res) => {
  const conv = getConversation(req.params.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  const messages = listMessages(conv.id);
  const runtimeState = acpManager.getRuntimeState(conv.id);
  res.json({ conversation: conv, messages, runtimeState });
});

app.patch('/api/conversations/:id', async (req, res) => {
  const existing = getConversation(req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  const updated = updateConversation(req.params.id, req.body);
  if (
    updated &&
    (updated.harnessId !== existing.harnessId || updated.cwd !== existing.cwd)
  ) {
    await acpManager.closeSession(updated.id);
  }
  if (updated) {
    broadcast(updated.id, { type: 'conversation_updated', conversation: updated });
  }
  res.json({ conversation: updated });
});

app.delete('/api/conversations/:id', async (req, res) => {
  await acpManager.closeSession(req.params.id);
  cancelApiTurn(req.params.id);
  const ok = deleteConversation(req.params.id);
  res.json({ ok });
});

app.post('/api/conversations/:id/truncate', (req, res) => {
  const createdAt = Number(req.body?.createdAt);
  if (!Number.isFinite(createdAt)) {
    res.status(400).json({ error: 'createdAt is required' });
    return;
  }
  deleteMessagesFrom(req.params.id, createdAt);
  res.json({ ok: true, messages: listMessages(req.params.id) });
});

app.get('/api/fs/dirs', (req, res) => {
  const target = typeof req.query.path === 'string' && req.query.path ? req.query.path : defaultProjectRoot;
  const abs = resolve(target);
  if (!existsSync(abs)) {
    res.status(404).json({ error: 'Path does not exist' });
    return;
  }
  try {
    const entries = readdirSync(abs, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .map((d) => ({ name: d.name, path: resolve(abs, d.name) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    res.json({ current: abs, parent: dirname(abs), entries });
  } catch (err) {
    res.status(403).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Production static files
if (process.env.NODE_ENV === 'production') {
  const candidates = [
    resolve(__dirname, '..'),
    resolve(__dirname, '../..'),
    resolve(__dirname, '../../dist'),
  ];
  const staticRoot = candidates.find((dir) => existsSync(resolve(dir, 'index.html')));
  if (staticRoot) {
    app.use(express.static(staticRoot));
    app.get(/^(?!\/api|\/ws).*/, (_req, res) => {
      res.sendFile(resolve(staticRoot, 'index.html'));
    });
  }
}

// WebSocket handling
wss.on('connection', (ws) => {
  subscriptions.set(ws, new Set());

  ws.on('message', async (raw) => {
    let msg: WsClientMessage;
    try {
      msg = JSON.parse(raw.toString('utf8')) as WsClientMessage;
    } catch {
      return;
    }

    if (msg.type === 'subscribe') {
      const set = subscriptions.get(ws);
      if (set) {
        set.add(msg.conversationId);
      }
      const state = acpManager.getRuntimeState(msg.conversationId);
      if (state) {
        ws.send(JSON.stringify({ type: 'session_state', state } satisfies WsServerMessage));
      }
      return;
    }

    if (msg.type === 'init_session') {
      const harness = getHarness(msg.harnessId);
      const conv = getConversation(msg.conversationId);
      if (!harness || !conv || harness.kind !== 'acp') return;
      try {
        await acpManager.ensureSession(
          conv.id,
          harness,
          msg.cwd || conv.cwd || defaultProjectRoot,
          conv.permissionPolicy
        );
      } catch (err) {
        broadcast(conv.id, {
          type: 'session_state',
          state: {
            conversationId: conv.id,
            harnessId: harness.id,
            status: 'error',
            error: err instanceof Error ? err.message : String(err),
          },
        });
      }
      return;
    }

    if (msg.type === 'resolve_permission') {
      acpManager.resolvePermission(msg.conversationId, msg.requestId, msg.optionId, msg.cancelled);
      return;
    }

    if (msg.type === 'cancel_turn') {
      await acpManager.cancelTurn(msg.conversationId);
      cancelApiTurn(msg.conversationId);
      return;
    }

    if (msg.type === 'set_mode') {
      await acpManager.setMode(msg.conversationId, msg.modeId).catch(() => {});
      return;
    }

    if (msg.type === 'set_config_option') {
      await acpManager.setConfigOption(msg.conversationId, msg.configId, msg.value).catch(() => {});
      return;
    }

    if (msg.type === 'send_prompt') {
      const set = subscriptions.get(ws);
      if (set) set.add(msg.conversationId);

      let conv = getConversation(msg.conversationId);
      if (!conv) {
        conv = createConversation({
          id: msg.conversationId,
          harnessId: msg.harnessId,
          modelId: msg.modelId ?? null,
          cwd: msg.cwd || defaultProjectRoot,
          permissionPolicy: msg.permissionPolicy || 'ask',
          systemPrompt: msg.systemPrompt ?? null,
        });
      }

      const harness = getHarness(msg.harnessId);
      if (!harness) {
        return;
      }

      const cwd = msg.cwd || conv.cwd || defaultProjectRoot;
      const permissionPolicy = msg.permissionPolicy || conv.permissionPolicy || 'ask';

      const existingMessages = listMessages(conv.id);
      const shouldUpdateTitle = existingMessages.length === 0 || conv.title === 'New conversation';
      const autoTitle = shouldUpdateTitle
        ? msg.content.trim().replace(/\s+/g, ' ').slice(0, 52) || 'New conversation'
        : conv.title;

      const updatedConv = updateConversation(conv.id, {
        title: autoTitle,
        harnessId: harness.id,
        modelId: msg.modelId !== undefined ? msg.modelId : conv.modelId,
        cwd,
        permissionPolicy,
        systemPrompt: msg.systemPrompt !== undefined ? msg.systemPrompt : conv.systemPrompt,
      });
      if (updatedConv) {
        broadcast(conv.id, { type: 'conversation_updated', conversation: updatedConv });
      }

      const now = Date.now();
      const userMsg: ChatMessage = {
        id: `msg_u_${now}_${Math.random().toString(36).slice(2, 6)}`,
        conversationId: conv.id,
        role: 'user',
        content: msg.content,
        harnessId: harness.id,
        modelId: msg.modelId ?? undefined,
        createdAt: now,
      };
      saveMessage(userMsg);
      broadcast(conv.id, { type: 'message_created', message: userMsg });

      const assistantMsg: ChatMessage = {
        id: `msg_a_${now + 1}_${Math.random().toString(36).slice(2, 6)}`,
        conversationId: conv.id,
        role: 'assistant',
        content: '',
        thought: '',
        toolCalls: [],
        plan: [],
        permissions: [],
        trace: [],
        harnessId: harness.id,
        modelId: msg.modelId ?? harness.defaultModel ?? undefined,
        isStreaming: true,
        createdAt: now + 1,
      };
      saveMessage(assistantMsg);
      broadcast(conv.id, { type: 'message_created', message: assistantMsg });

      if (harness.kind === 'acp') {
        acpManager
          .runPrompt({
            conversationId: conv.id,
            harness,
            cwd,
            permissionPolicy,
            promptText: msg.content,
            assistantMessage: assistantMsg,
          })
          .catch((err) => {
            assistantMsg.error = err instanceof Error ? err.message : String(err);
            assistantMsg.isStreaming = false;
            saveMessage(assistantMsg);
            broadcast(conv.id, {
              type: 'turn_complete',
              conversationId: conv.id,
              messageId: assistantMsg.id,
              error: assistantMsg.error,
            });
          });
      } else {
        const modelId = msg.modelId || harness.defaultModel || harness.models?.[0] || 'gpt-4o';
        runDirectApiTurn({
          conversationId: conv.id,
          harness,
          modelId,
          systemPrompt: updatedConv?.systemPrompt,
          assistantMessage: assistantMsg,
          broadcast,
        });
      }
    }
  });

  ws.on('close', () => {
    subscriptions.delete(ws);
  });
});

process.on('SIGINT', async () => {
  await acpManager.closeAll();
  process.exit(0);
});
process.on('SIGTERM', async () => {
  await acpManager.closeAll();
  process.exit(0);
});

server.listen(PORT, () => {
  console.log(`Ensemble API & ACP bridge listening on http://localhost:${PORT}`);
});
