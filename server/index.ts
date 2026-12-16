import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ChatMessage, Conversation, WsClientMessage, WsServerMessage } from '../shared/types.js';
import {
  bulkDeleteModels,
  bulkUpdateModels,
  calculateDirBytesSafe,
  canUserAccessModel,
  countAdmins,
  countUsers,
  createConversation,
  createPortForward,
  createSessionToken,
  createUser,
  defaultProjectRoot,
  deleteConversationArtifact,
  deleteModelEntry,
  deletePortForward,
  deleteProvider,
  deleteProviderAccount,
  deleteUserConversation,
  deleteUserMessagesFrom,
  findEmptyUserConversation,
  getConversationArtifact,
  getConversationInternal,
  getModelEntry,
  getPortForwardById,
  getProvider,
  getProviderAccount,
  getSiteSettings,
  getUserByEmailOrUsername,
  getUserById,
  getUserConversation,
  getUserWorkspaceDir,
  listAdminUsers,
  listAllModels,
  listAllPortForwards,
  listConversationArtifacts,
  listProviderAccounts,
  listProviders,
  listUserConversations,
  listUserMessages,
  listUserModels,
  listUserPortForwards,
  saveMessage,
  updateConversation,
  updatePortForward,
  updateSiteSettings,
  updateUserEmail,
  updateUserPassword,
  updateUserRole,
  upsertConversationArtifact,
  upsertModelEntry,
  upsertProvider,
  upsertProviderAccount,
} from './db.js';
import {
  authenticateCookieHeader,
  authRateLimit,
  clearSessionCookie,
  hashPassword,
  requireAdmin,
  requireAuth,
  securityHeaders,
  setSessionCookie,
  verifyPassword,
  type AuthedRequest,
} from './auth.js';
import { AcpManager, isDockerAvailable } from './acp-manager.js';
import {
  cancelApiTurn,
  getActiveApiTurnMessage,
  isApiTurnRunning,
  listRunningApiConversationIdsForUser,
  runDirectApiTurn,
} from './api-runner.js';
import { refreshExpiredRateLimits } from './account-rotator.js';
import { handleHttpPortProxy, handleWsPortProxy } from './proxy.js';
import { handleEnsembleMcpHttp, inferArtifactTypeAndLanguage } from './ensemble-mcp.js';
import {
  createWorkspaceDirectory,
  deleteWorkspaceEntry,
  listWorkspaceDirectory,
  readWorkspaceFileContent,
  resolveWorkspaceDownloadFile,
  writeWorkspaceTextFile,
  writeWorkspaceUploadedFile,
} from './workspace-files.js';
import { handleWorkspaceTerminalWs } from './workspace-terminal.js';
import { recordExternalOrigin, setConversationOrigin } from './public-url.js';
import { maybeGenerateConversationTitle } from './title-generator.js';
import { closeAllSocketServers, handleGatewayExpress } from './secret-gateway.js';
import { PromptQueueCoordinator, type QueuedPromptRequest } from './prompt-queue.js';
import { scanConversationListeningPorts } from './port-scanner.js';
import {
  getColoredRegistryIconSvg,
  installRegistryAgent,
  isProviderInstalledOrCustom,
  listRegistryCatalog,
  uninstallRegistryAgent,
} from './acp-registry.js';
import {
  completeManualAccountAuth,
  discoverAccountAuth,
  getAuthFlow,
  logoutAccountAuth,
  relayLoopbackOAuthCallback,
  respondToAuthFlow,
  startAccountLoginFlow,
} from './acp-auth.js';
import { handleAdminAuthShellWs } from './acp-auth-shell.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 3001);

const app = express();
app.disable('x-powered-by');
app.use(securityHeaders);
app.use((req, _res, next) => {
  recordExternalOrigin(req);
  next();
});
app.use(
  cors({
    origin: true,
    credentials: true,
  })
);
// Internal secret-injecting LLM gateway (before express.json so raw streaming bodies pass through untouched)
app.all('/api/gateway/:token/:upstream', (req, res) => {
  void handleGatewayExpress(req, res);
});
app.all('/api/gateway/:token/:upstream/*splat', (req, res) => {
  void handleGatewayExpress(req, res);
});
app.use(express.json({ limit: '4mb' }));

// Dedicated minimal Express handler for per-container Unix socket IPC (ONLY MCP + Secret Gateway)
const internalIpcApp = express();
internalIpcApp.disable('x-powered-by');
internalIpcApp.all('/api/gateway/:token/:upstream', (req, res) => {
  void handleGatewayExpress(req, res);
});
internalIpcApp.all('/api/gateway/:token/:upstream/*splat', (req, res) => {
  void handleGatewayExpress(req, res);
});
internalIpcApp.use(express.json({ limit: '4mb' }));
internalIpcApp.all('/api/mcp/ensemble', (req, res) => {
  void handleEnsembleMcpHttp(req, res, broadcast, (convId, artifactId) =>
    acpManager.attachArtifactToActiveTurn(convId, artifactId)
  );
});
internalIpcApp.use((_req, res) => {
  res.status(404).json({ error: 'Not exposed on container IPC' });
});

const server = createServer(app);
const wss = new WebSocketServer({ noServer: true });
const adminAuthShellWss = new WebSocketServer({ noServer: true });
const workspaceTerminalWss = new WebSocketServer({ noServer: true });

interface WsClientState {
  userId: string;
  role: 'admin' | 'user';
  conversations: Set<string>;
}

const wsClients = new Map<WebSocket, WsClientState>();

function broadcast(conversationId: string, msg: WsServerMessage): void {
  const conv = getConversationInternal(conversationId);
  const raw = JSON.stringify(msg);
  for (const [ws, clientState] of wsClients.entries()) {
    if (ws.readyState !== ws.OPEN) continue;
    // Strict tenant isolation: only deliver events for conversations owned by this user
    if (conv && conv.userId !== clientState.userId) continue;
    if (clientState.conversations.has(conversationId)) {
      ws.send(raw);
    }
  }
}

function broadcastUser(userId: string, msg: WsServerMessage): void {
  const raw = JSON.stringify(msg);
  for (const [ws, clientState] of wsClients.entries()) {
    if (ws.readyState !== ws.OPEN) continue;
    if (clientState.userId === userId) {
      ws.send(raw);
    }
  }
}

const acpManager = new AcpManager(broadcast, internalIpcApp, broadcastUser);
acpManager.startReaper();

function isConversationRunning(conversationId: string): boolean {
  return acpManager.isConversationRunning(conversationId) || isApiTurnRunning(conversationId);
}

function mergeActiveTurnMessage(conversationId: string, messages: ChatMessage[]): ChatMessage[] {
  const liveMsg = acpManager.getActiveTurnMessage(conversationId) || getActiveApiTurnMessage(conversationId);
  if (!liveMsg) return messages;
  const idx = messages.findIndex((m) => m.id === liveMsg.id);
  if (idx >= 0) {
    const next = [...messages];
    next[idx] = liveMsg;
    return next;
  }
  return [...messages, liveMsg];
}

function getEffectiveRuntimeState(conversationId: string, containerStatus: Conversation['containerStatus'], containerName?: string | null) {
  const acpState = acpManager.getRuntimeState(conversationId);
  if (acpState) return acpState;
  if (isApiTurnRunning(conversationId)) {
    return {
      conversationId,
      status: 'streaming' as const,
      containerStatus,
      containerName: containerName ?? null,
    };
  }
  return null;
}

// Periodic background rate-limit recovery (switches back to Account 1 when limit resets)
const resetTimer = setInterval(() => {
  refreshExpiredRateLimits();
}, 30_000);
resetTimer.unref();

// Periodic automatic model scanner for providers with autoScanModels enabled
let lastAutoScanRun = 0;
const scanTimer = setInterval(async () => {
  const settings = getSiteSettings();
  if (settings.autoScanIntervalMinutes <= 0) return;
  const intervalMs = settings.autoScanIntervalMinutes * 60_000;
  if (Date.now() - lastAutoScanRun < intervalMs) return;
  lastAutoScanRun = Date.now();
  for (const p of listProviders()) {
    if (p.enabled && p.autoScanModels) {
      await acpManager.scanProviderModels(p.id).catch(() => {});
      upsertProvider({ id: p.id, name: p.name, kind: p.kind, lastScannedAt: Date.now() });
    }
  }
}, 60_000);
scanTimer.unref();

// ---- Health & Auth ----
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    projectRoot: defaultProjectRoot,
    dockerAvailable: isDockerAvailable(),
  });
});

app.get('/api/auth/status', (req: AuthedRequest, res) => {
  const user = authenticateCookieHeader(req.headers.cookie);
  const settings = getSiteSettings();
  res.json({
    user,
    hasUsers: countUsers() > 0,
    allowRegistration: settings.allowRegistration,
    portForwardingEnabled: settings.portForwardingEnabled,
    workspaceExplorerEnabled: settings.workspaceExplorerEnabled,
    artifactsEnabled: settings.artifactsEnabled,
    maxUploadSizeMb: settings.maxUploadSizeMb,
    modelPickerSplitByProvider: settings.modelPickerSplitByProvider,
  });
});

app.post('/api/auth/register', authRateLimit, (req, res) => {
  const { username, email, password } = req.body ?? {};
  if (typeof username !== 'string' || typeof email !== 'string' || typeof password !== 'string') {
    res.status(400).json({ error: 'username, email, and password are required' });
    return;
  }
  if (username.trim().length < 2 || password.length < 6 || !email.includes('@')) {
    res.status(400).json({ error: 'Invalid username, email, or password (min 6 chars)' });
    return;
  }

  const existingCount = countUsers();
  const settings = getSiteSettings();
  if (existingCount > 0 && !settings.allowRegistration) {
    res.status(403).json({ error: 'New user registration is disabled by the administrator.' });
    return;
  }

  if (getUserByEmailOrUsername(email) || getUserByEmailOrUsername(username)) {
    res.status(409).json({ error: 'An account with that username or email already exists.' });
    return;
  }

  const role = existingCount === 0 ? 'admin' : 'user';
  const user = createUser({
    username,
    email,
    passwordHash: hashPassword(password),
    role,
  });
  const token = createSessionToken(user.id);
  setSessionCookie(res, token);
  res.json({ user });
});

app.post('/api/auth/login', authRateLimit, (req, res) => {
  const { identifier, password } = req.body ?? {};
  if (typeof identifier !== 'string' || typeof password !== 'string') {
    res.status(400).json({ error: 'identifier and password are required' });
    return;
  }
  const found = getUserByEmailOrUsername(identifier);
  if (!found || !verifyPassword(password, found.passwordHash)) {
    res.status(401).json({ error: 'Invalid credentials' });
    return;
  }
  const token = createSessionToken(found.id);
  setSessionCookie(res, token);
  const { passwordHash: _ignored, ...user } = found;
  res.json({ user });
});

app.post('/api/auth/logout', (req, res) => {
  clearSessionCookie(res, req.headers.cookie);
  res.json({ ok: true });
});

// ---- User Routes (authenticated & strictly scoped to req.user.id) ----
app.get('/api/models', requireAuth, (req: AuthedRequest, res) => {
  res.json({ models: listUserModels(req.user!.role) });
});

app.get('/api/conversations', requireAuth, (req: AuthedRequest, res) => {
  const conversations = listUserConversations(req.user!.id).map((c) => ({
    ...c,
    isRunning: isConversationRunning(c.id),
  }));
  res.json({ conversations });
});

app.post('/api/conversations', requireAuth, (req: AuthedRequest, res) => {
  const models = listUserModels(req.user!.role);
  const defaultModelId = models[0]?.id || 'model-ensemble-sandbox-pro';
  let requestedModel = defaultModelId;
  if (typeof req.body?.modelEntryId === 'string' && req.body.modelEntryId.trim()) {
    const candidate = getModelEntry(req.body.modelEntryId);
    const provider = candidate ? getProvider(candidate.providerId) : null;
    if (!canUserAccessModel(req.user!.role, candidate, provider)) {
      res.status(403).json({ error: 'Selected model is not accessible to your account.' });
      return;
    }
    requestedModel = candidate!.id;
  }
  const requestedPolicy = req.body?.permissionPolicy || 'ask';

  if (req.body?.reuseEmpty === true) {
    const emptyExisting = findEmptyUserConversation(req.user!.id);
    if (emptyExisting) {
      const synced =
        updateConversation(emptyExisting.id, req.user!.id, {
          modelEntryId: requestedModel,
          permissionPolicy: requestedPolicy,
        }) || emptyExisting;
      res.json({ conversation: synced, reused: true });
      return;
    }
  }

  const id = `conv_${Math.random().toString(36).slice(2, 10)}`;
  const conv = createConversation({
    id,
    userId: req.user!.id,
    title: typeof req.body?.title === 'string' ? req.body.title : 'New chat',
    modelEntryId: requestedModel,
    permissionPolicy: requestedPolicy,
  });
  res.json({ conversation: conv, reused: false });
});

function refreshArtifactFromWorkspace(
  artifact: ReturnType<typeof listConversationArtifacts>[number],
  userId: string
) {
  try {
    const file = readWorkspaceFileContent(userId, artifact.conversationId, artifact.filePath);
    if (!file.isBinary && !file.tooLarge) {
      return { ...artifact, content: file.content };
    }
  } catch {
    // Keep saved snapshot if file was removed or unreadable
  }
  return artifact;
}

app.get('/api/conversations/:id', requireAuth, (req: AuthedRequest, res) => {
  const convId = String(req.params.id);
  const conv = getUserConversation(convId, req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  const messages = mergeActiveTurnMessage(conv.id, listUserMessages(conv.id, req.user!.id));
  const runtimeState = getEffectiveRuntimeState(conv.id, conv.containerStatus, conv.containerName);
  const forwards = listUserPortForwards(req.user!.id, conv.id);
  const artifacts = listConversationArtifacts(conv.id, req.user!.id).map((a) =>
    refreshArtifactFromWorkspace(a, req.user!.id)
  );
  res.json({
    conversation: { ...conv, isRunning: isConversationRunning(conv.id) },
    messages,
    runtimeState,
    forwards,
    artifacts,
  });
});

app.patch('/api/conversations/:id', requireAuth, (req: AuthedRequest, res) => {
  const convId = String(req.params.id);
  let nextModelId: string | undefined;
  if (typeof req.body?.modelEntryId === 'string') {
    const candidate = getModelEntry(req.body.modelEntryId);
    const provider = candidate ? getProvider(candidate.providerId) : null;
    if (!canUserAccessModel(req.user!.role, candidate, provider)) {
      res.status(403).json({ error: 'Selected model is not accessible to your account.' });
      return;
    }
    nextModelId = candidate!.id;
  }
  const updated = updateConversation(convId, req.user!.id, {
    title: typeof req.body?.title === 'string' ? req.body.title : undefined,
    modelEntryId: nextModelId,
    permissionPolicy: req.body?.permissionPolicy,
    thinkingLevel:
      req.body?.thinkingLevel !== undefined ? req.body.thinkingLevel : undefined,
    pinned: typeof req.body?.pinned === 'boolean' ? req.body.pinned : undefined,
  });
  if (!updated) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  broadcast(updated.id, { type: 'conversation_updated', conversation: updated });
  res.json({ conversation: updated });
});

app.post('/api/conversations/:id/end', requireAuth, async (req: AuthedRequest, res) => {
  const convId = String(req.params.id);
  const conv = getUserConversation(convId, req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  await promptQueue.stop(conv.id);
  promptQueue.clearConversation(conv.id);
  await acpManager.endChatSession(conv.id, req.user!.id);
  const updated = getUserConversation(conv.id, req.user!.id);
  res.json({ conversation: updated });
});

app.delete('/api/conversations/:id', requireAuth, async (req: AuthedRequest, res) => {
  const convId = String(req.params.id);
  const conv = getUserConversation(convId, req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  await promptQueue.stop(conv.id);
  promptQueue.clearConversation(conv.id);
  await acpManager.destroyConversationContainer(conv.id);
  cancelApiTurn(conv.id);
  deleteUserConversation(conv.id, req.user!.id);
  res.json({ ok: true });
});

app.post('/api/conversations/:id/truncate', requireAuth, async (req: AuthedRequest, res) => {
  const convId = String(req.params.id);
  const conv = getUserConversation(convId, req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  const createdAt = Number(req.body?.createdAt);
  if (!Number.isFinite(createdAt)) {
    res.status(400).json({ error: 'createdAt is required' });
    return;
  }
  await promptQueue.stop(conv.id);
  promptQueue.clearConversation(conv.id);
  cancelApiTurn(conv.id);
  deleteUserMessagesFrom(conv.id, req.user!.id, createdAt);
  await acpManager.resetConversationSession(conv.id, req.user!.id);
  res.json({ ok: true, messages: listUserMessages(conv.id, req.user!.id) });
});

// ---- User Port Forwarding ----
app.get('/api/conversations/:id/ports/scan', requireAuth, async (req: AuthedRequest, res) => {
  const convId = String(req.params.id);
  const conv = getUserConversation(convId, req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  const ports = await scanConversationListeningPorts(conv.id, req.user!.id);
  res.json({ ports });
});

app.get('/api/conversations/:id/forwards', requireAuth, (req: AuthedRequest, res) => {
  const convId = String(req.params.id);
  const conv = getUserConversation(convId, req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  res.json({ forwards: listUserPortForwards(req.user!.id, conv.id) });
});

app.post('/api/conversations/:id/forwards', requireAuth, async (req: AuthedRequest, res) => {
  const settings = getSiteSettings();
  if (!settings.portForwardingEnabled) {
    res.status(403).json({ error: 'Port forwarding is disabled by administrator' });
    return;
  }
  const convId = String(req.params.id);
  const conv = getUserConversation(convId, req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  const existing = listUserPortForwards(req.user!.id);
  if (existing.filter((f) => f.status === 'active').length >= settings.maxPortForwardsPerUser) {
    res.status(429).json({ error: `Maximum ${settings.maxPortForwardsPerUser} active port forwards reached` });
    return;
  }

  const port = Number(req.body?.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    res.status(400).json({ error: 'Valid port (1-65535) is required' });
    return;
  }

  let containerName = conv.containerName || '';
  if (!containerName && isDockerAvailable()) {
    const modelEntry = getModelEntry(conv.modelEntryId);
    const provider = modelEntry ? getProvider(modelEntry.providerId) : getProvider('ensemble-sandbox');
    if (provider) {
      const ensured = await acpManager.ensureChatContainer({
        conversationId: conv.id,
        userId: req.user!.id,
        provider,
        account: null,
      });
      containerName = ensured.containerName || '';
    }
  }

  const created = createPortForward({
    userId: req.user!.id,
    conversationId: conv.id,
    containerName,
    containerPort: port,
    label: typeof req.body?.label === 'string' ? req.body.label : undefined,
    publicAccess: Boolean(req.body?.publicAccess),
  });

  broadcast(conv.id, {
    type: 'forwards_updated',
    conversationId: conv.id,
    forwards: listUserPortForwards(req.user!.id, conv.id),
  });
  res.json({ forward: created });
});

app.patch('/api/forwards/:id', requireAuth, (req: AuthedRequest, res) => {
  const pf = getPortForwardById(String(req.params.id));
  if (!pf || (pf.userId !== req.user!.id && req.user!.role !== 'admin')) {
    res.status(404).json({ error: 'Port forward not found' });
    return;
  }
  const updated = updatePortForward(pf.id, {
    publicAccess: typeof req.body?.publicAccess === 'boolean' ? req.body.publicAccess : undefined,
    status: req.body?.status,
    label: typeof req.body?.label === 'string' ? req.body.label : undefined,
  });
  broadcast(pf.conversationId, {
    type: 'forwards_updated',
    conversationId: pf.conversationId,
    forwards: listUserPortForwards(pf.userId, pf.conversationId),
  });
  res.json({ forward: updated });
});

app.delete('/api/forwards/:id', requireAuth, (req: AuthedRequest, res) => {
  const pf = getPortForwardById(String(req.params.id));
  if (!pf || (pf.userId !== req.user!.id && req.user!.role !== 'admin')) {
    res.status(404).json({ error: 'Port forward not found' });
    return;
  }
  deletePortForward(pf.id);
  broadcast(pf.conversationId, {
    type: 'forwards_updated',
    conversationId: pf.conversationId,
    forwards: listUserPortForwards(pf.userId, pf.conversationId),
  });
  res.json({ ok: true });
});

// ---- User Workspace Files (strictly scoped to req.user.id + conversation workspace) ----
app.get('/api/conversations/:id/files', requireAuth, (req: AuthedRequest, res) => {
  if (!getSiteSettings().workspaceExplorerEnabled) {
    res.status(403).json({ error: 'Workspace explorer is disabled by administrator' });
    return;
  }
  const conv = getUserConversation(String(req.params.id), req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  try {
    const dirPath = typeof req.query.path === 'string' ? req.query.path : '';
    const listing = listWorkspaceDirectory(req.user!.id, conv.id, dirPath);
    res.json(listing);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to list files' });
  }
});

app.get('/api/conversations/:id/files/content', requireAuth, (req: AuthedRequest, res) => {
  if (!getSiteSettings().workspaceExplorerEnabled) {
    res.status(403).json({ error: 'Workspace explorer is disabled by administrator' });
    return;
  }
  const conv = getUserConversation(String(req.params.id), req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  try {
    const filePath = typeof req.query.path === 'string' ? req.query.path : '';
    const file = readWorkspaceFileContent(req.user!.id, conv.id, filePath);
    res.json(file);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to read file' });
  }
});

app.get('/api/conversations/:id/files/download', requireAuth, (req: AuthedRequest, res) => {
  if (!getSiteSettings().workspaceExplorerEnabled) {
    res.status(403).json({ error: 'Workspace explorer is disabled by administrator' });
    return;
  }
  const conv = getUserConversation(String(req.params.id), req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  try {
    const filePath = typeof req.query.path === 'string' ? req.query.path : '';
    const info = resolveWorkspaceDownloadFile(req.user!.id, conv.id, filePath);
    const wantsInline = req.query.inline === '1';
    const safeInlineMime = info.mimeType.startsWith('image/') && !info.mimeType.includes('svg');
    res.setHeader('Content-Type', info.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', 'sandbox');
    if (wantsInline && safeInlineMime) {
      res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(info.name)}"`);
    } else {
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(info.name)}"`);
    }
    res.sendFile(info.hostPath);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to download file' });
  }
});

app.put('/api/conversations/:id/files/content', requireAuth, (req: AuthedRequest, res) => {
  if (!getSiteSettings().workspaceExplorerEnabled) {
    res.status(403).json({ error: 'Workspace explorer is disabled by administrator' });
    return;
  }
  const conv = getUserConversation(String(req.params.id), req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  const filePath = typeof req.body?.path === 'string' ? req.body.path : '';
  const content = typeof req.body?.content === 'string' ? req.body.content : null;
  if (!filePath || content === null) {
    res.status(400).json({ error: 'path and string content are required' });
    return;
  }
  try {
    const entry = writeWorkspaceTextFile(req.user!.id, conv.id, filePath, content);
    res.json({ entry });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save file' });
  }
});

app.post('/api/conversations/:id/files/mkdir', requireAuth, (req: AuthedRequest, res) => {
  if (!getSiteSettings().workspaceExplorerEnabled) {
    res.status(403).json({ error: 'Workspace explorer is disabled by administrator' });
    return;
  }
  const conv = getUserConversation(String(req.params.id), req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  const dirPath = typeof req.body?.path === 'string' ? req.body.path : '';
  try {
    const entry = createWorkspaceDirectory(req.user!.id, conv.id, dirPath);
    res.json({ entry });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create folder' });
  }
});

app.post(
  '/api/conversations/:id/files/upload',
  requireAuth,
  express.raw({ type: ['application/octet-stream', '*/*'], limit: '205mb' }),
  (req: AuthedRequest, res) => {
    const settings = getSiteSettings();
    if (!settings.workspaceExplorerEnabled) {
      res.status(403).json({ error: 'Workspace explorer is disabled by administrator' });
      return;
    }
    const conv = getUserConversation(String(req.params.id), req.user!.id);
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    const targetDir = typeof req.query.dir === 'string' ? req.query.dir : '';
    const filename = typeof req.query.filename === 'string' ? req.query.filename : '';
    const payload = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    try {
      const entry = writeWorkspaceUploadedFile(
        req.user!.id,
        conv.id,
        targetDir,
        filename,
        payload,
        settings.maxUploadSizeMb * 1024 * 1024
      );
      res.json({ entry });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Upload failed' });
    }
  }
);

app.delete('/api/conversations/:id/files', requireAuth, (req: AuthedRequest, res) => {
  if (!getSiteSettings().workspaceExplorerEnabled) {
    res.status(403).json({ error: 'Workspace explorer is disabled by administrator' });
    return;
  }
  const conv = getUserConversation(String(req.params.id), req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  const targetPath = typeof req.query.path === 'string' ? req.query.path : '';
  try {
    const result = deleteWorkspaceEntry(req.user!.id, conv.id, targetPath);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to delete entry' });
  }
});

// ---- User Artifacts (backed by workspace files) ----
app.get('/api/conversations/:id/artifacts', requireAuth, (req: AuthedRequest, res) => {
  const conv = getUserConversation(String(req.params.id), req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  const artifacts = listConversationArtifacts(conv.id, req.user!.id).map((a) =>
    refreshArtifactFromWorkspace(a, req.user!.id)
  );
  res.json({ artifacts });
});

app.get('/api/conversations/:id/artifacts/:artifactId', requireAuth, (req: AuthedRequest, res) => {
  const conv = getUserConversation(String(req.params.id), req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  const found = getConversationArtifact(String(req.params.artifactId), conv.id, req.user!.id);
  if (!found) {
    res.status(404).json({ error: 'Artifact not found' });
    return;
  }
  res.json({ artifact: refreshArtifactFromWorkspace(found, req.user!.id) });
});

app.post('/api/conversations/:id/artifacts', requireAuth, (req: AuthedRequest, res) => {
  if (!getSiteSettings().artifactsEnabled) {
    res.status(403).json({ error: 'Artifacts are disabled by administrator' });
    return;
  }
  const conv = getUserConversation(String(req.params.id), req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  const rawPath = typeof req.body?.path === 'string' ? req.body.path.trim() : '';
  const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
  if (!rawPath) {
    res.status(400).json({ error: 'path is required' });
    return;
  }
  try {
    const file = readWorkspaceFileContent(req.user!.id, conv.id, rawPath);
    if (file.tooLarge || file.isBinary) {
      res.status(400).json({ error: 'Only text files up to 2 MB can be presented as artifacts' });
      return;
    }
    const { type, language } = inferArtifactTypeAndLanguage(
      file.path,
      typeof req.body?.type === 'string' ? req.body.type : undefined
    );
    const artifact = upsertConversationArtifact({
      conversationId: conv.id,
      userId: req.user!.id,
      title: title || file.name,
      filePath: `/workspace/${file.path}`,
      type,
      language,
      content: file.content,
    });
    broadcast(conv.id, {
      type: 'artifact_updated',
      conversationId: conv.id,
      messageId: artifact.messageId ?? null,
      artifact,
      focus: false,
    });
    res.json({ artifact });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create artifact' });
  }
});

app.delete('/api/conversations/:id/artifacts/:artifactId', requireAuth, (req: AuthedRequest, res) => {
  const conv = getUserConversation(String(req.params.id), req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  const ok = deleteConversationArtifact(String(req.params.artifactId), conv.id, req.user!.id);
  res.json({ ok });
});

// ---- Admin Panel Endpoints ----
app.get('/api/admin/settings', requireAuth, requireAdmin, (_req, res) => {
  res.json({ settings: getSiteSettings() });
});

app.patch('/api/admin/settings', requireAuth, requireAdmin, (req, res) => {
  const updated = updateSiteSettings(req.body ?? {});
  res.json({ settings: updated });
});

app.get('/api/admin/providers', requireAuth, requireAdmin, (_req, res) => {
  res.json({ providers: listProviders().filter(isProviderInstalledOrCustom) });
});

app.post('/api/admin/providers', requireAuth, requireAdmin, (req, res) => {
  const body = req.body ?? {};
  if (!body.name || !body.kind) {
    res.status(400).json({ error: 'name and kind are required' });
    return;
  }
  const id =
    body.id?.trim() ||
    `${body.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${Math.random().toString(36).slice(2, 6)}`;
  const saved = upsertProvider({ ...body, id });
  if (saved.kind === 'acp' && saved.id !== 'ensemble-sandbox' && listProviderAccounts(saved.id).length === 0) {
    upsertProviderAccount({
      id: `acc_${saved.id}_1`,
      providerId: saved.id,
      label: 'Primary Account',
      priority: 1,
    });
  }
  res.json({ provider: saved });
});

app.put('/api/admin/providers/:id', requireAuth, requireAdmin, (req, res) => {
  const providerId = String(req.params.id);
  const existing = getProvider(providerId);
  if (!existing) {
    res.status(404).json({ error: 'Provider not found' });
    return;
  }
  const saved = upsertProvider({
    ...existing,
    ...req.body,
    id: providerId,
    name: req.body.name ?? existing.name,
    kind: req.body.kind ?? existing.kind,
  });
  res.json({ provider: saved });
});

app.delete('/api/admin/providers/:id', requireAuth, requireAdmin, (req, res) => {
  const ok = deleteProvider(String(req.params.id));
  if (!ok) {
    res.status(400).json({ error: 'Cannot delete built-in or missing provider' });
    return;
  }
  res.json({ ok: true });
});

app.post('/api/admin/providers/:id/scan', requireAuth, requireAdmin, async (req, res) => {
  const providerId = String(req.params.id);
  const provider = getProvider(providerId);
  if (!provider) {
    res.status(404).json({ error: 'Provider not found' });
    return;
  }
  const result = await acpManager.scanProviderModels(providerId);
  upsertProvider({
    id: provider.id,
    name: provider.name,
    kind: provider.kind,
    lastScannedAt: Date.now(),
  });
  res.json(result);
});

app.get('/api/admin/accounts', requireAuth, requireAdmin, (req, res) => {
  const providerId = typeof req.query.providerId === 'string' ? req.query.providerId : undefined;
  refreshExpiredRateLimits(providerId);
  const installedIds = new Set(
    listProviders().filter(isProviderInstalledOrCustom).map((p) => p.id)
  );
  const accounts = listProviderAccounts(providerId, false).filter((a) =>
    installedIds.has(a.providerId)
  );
  res.json({ accounts });
});

app.post('/api/admin/accounts', requireAuth, requireAdmin, (req, res) => {
  const body = req.body ?? {};
  if (!body.providerId || !body.label) {
    res.status(400).json({ error: 'providerId and label are required' });
    return;
  }
  const id = body.id?.trim() || `acc_${Math.random().toString(36).slice(2, 10)}`;
  const saved = upsertProviderAccount({ ...body, id });
  res.json({ account: saved });
});

app.put('/api/admin/accounts/:id', requireAuth, requireAdmin, (req, res) => {
  const accId = String(req.params.id);
  const existing = getProviderAccount(accId, true);
  if (!existing) {
    res.status(404).json({ error: 'Account not found' });
    return;
  }
  const saved = upsertProviderAccount({
    ...existing,
    ...req.body,
    id: accId,
    providerId: existing.providerId,
    label: req.body.label ?? existing.label,
    apiKey: req.body.apiKey !== undefined && req.body.apiKey !== '' ? req.body.apiKey : existing.apiKey,
  });
  res.json({ account: saved });
});

app.post('/api/admin/accounts/:id/reset', requireAuth, requireAdmin, (req, res) => {
  const existing = getProviderAccount(String(req.params.id), true);
  if (!existing) {
    res.status(404).json({ error: 'Account not found' });
    return;
  }
  const saved = upsertProviderAccount({
    id: existing.id,
    providerId: existing.providerId,
    label: existing.label,
    status: 'active',
    rateLimitedUntil: null,
    lastError: null,
  });
  res.json({ account: saved });
});

app.post('/api/admin/accounts/:id/scan', requireAuth, requireAdmin, async (req, res) => {
  const result = await acpManager.scanAccountModels(String(req.params.id));
  res.json(result);
});

app.delete('/api/admin/accounts/:id', requireAuth, requireAdmin, (req, res) => {
  res.json({ ok: deleteProviderAccount(String(req.params.id)) });
});

// ---- ACP Registry Icons (same-origin colored SVGs) ----
app.get('/api/registry/icon/:agentId', async (req, res) => {
  try {
    const svg = await getColoredRegistryIconSvg(String(req.params.agentId));
    if (!svg) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(svg);
  } catch {
    res.status(502).end();
  }
});

// ---- Admin ACP Registry & Account Auth Flows ----
app.get('/api/admin/registry', requireAuth, requireAdmin, async (req, res) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const agents = await listRegistryCatalog(q);
    res.json({ agents });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to fetch ACP Registry' });
  }
});

app.post('/api/admin/registry/:agentId/install', requireAuth, requireAdmin, async (req, res) => {
  try {
    const provider = await installRegistryAgent(String(req.params.agentId));
    let account = listProviderAccounts(provider.id)[0];
    if (!account) {
      account = upsertProviderAccount({
        id: `acc_${provider.id}_1`,
        providerId: provider.id,
        label: 'Primary Account',
        priority: 1,
      });
    }
    try {
      const discovered = await discoverAccountAuth(account.id);
      account = discovered.account;
    } catch {
      // Initial auth probe is best-effort (agent may require login before responding cleanly)
    }
    const scan = await acpManager.scanProviderModels(provider.id).catch(() => ({ added: [] }));
    res.json({ provider, scannedModels: scan.added.length, account });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Install failed' });
  }
});

app.delete('/api/admin/registry/:providerId', requireAuth, requireAdmin, (req, res) => {
  uninstallRegistryAgent(String(req.params.providerId));
  res.json({ ok: true });
});

app.post('/api/admin/accounts/:id/auth/discover', requireAuth, requireAdmin, async (req, res) => {
  try {
    const result = await discoverAccountAuth(String(req.params.id));
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Auth probe failed' });
  }
});

app.post('/api/admin/accounts/:id/auth/login', requireAuth, requireAdmin, async (req, res) => {
  try {
    const methodId = typeof req.body?.methodId === 'string' ? req.body.methodId : undefined;
    const flow = await startAccountLoginFlow(String(req.params.id), methodId);
    res.json({ flow });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to start sign-in' });
  }
});

app.get('/api/admin/auth/flows/:flowId', requireAuth, requireAdmin, (req, res) => {
  const flow = getAuthFlow(String(req.params.flowId));
  if (!flow) {
    res.status(404).json({ error: 'Sign-in flow expired or not found' });
    return;
  }
  res.json({ flow });
});

app.post('/api/admin/auth/flows/:flowId/respond', requireAuth, requireAdmin, async (req, res) => {
  const flow = await respondToAuthFlow(String(req.params.flowId), {
    action: req.body?.action === 'decline' ? 'decline' : 'accept',
    values: req.body?.values,
    input: typeof req.body?.input === 'string' ? req.body.input : undefined,
    callbackUrl: typeof req.body?.callbackUrl === 'string' ? req.body.callbackUrl : undefined,
  });
  if (!flow) {
    res.status(404).json({ error: 'Sign-in flow expired or not found' });
    return;
  }
  res.json({ flow });
});

app.post('/api/admin/accounts/:id/auth/logout', requireAuth, requireAdmin, async (req, res) => {
  try {
    const account = await logoutAccountAuth(String(req.params.id));
    res.json({ account });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Logout failed' });
  }
});

app.post('/api/admin/accounts/:id/auth/complete-manual', requireAuth, requireAdmin, async (req, res) => {
  try {
    const account = await completeManualAccountAuth(String(req.params.id));
    res.json({ account });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save connection' });
  }
});

app.post('/api/admin/accounts/:id/auth/relay', requireAuth, requireAdmin, async (req, res) => {
  const callbackUrl = typeof req.body?.callbackUrl === 'string' ? req.body.callbackUrl.trim() : '';
  if (!callbackUrl) {
    res.status(400).json({ error: 'callbackUrl is required' });
    return;
  }
  try {
    const message = await relayLoopbackOAuthCallback(callbackUrl);
    if (!message) {
      res.status(400).json({ error: 'Only http://localhost:... or http://127.0.0.1:... URLs can be relayed' });
      return;
    }
    res.json({ ok: true, message });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Callback relay failed' });
  }
});

app.get('/api/admin/models', requireAuth, requireAdmin, (_req, res) => {
  res.json({ models: listAllModels() });
});

app.post('/api/admin/models', requireAuth, requireAdmin, (req, res) => {
  const body = req.body ?? {};
  if (!body.rawModelId || !body.providerId) {
    res.status(400).json({ error: 'rawModelId and providerId are required' });
    return;
  }
  const saved = upsertModelEntry(body);
  res.json({ model: saved });
});

app.patch('/api/admin/models/bulk', requireAuth, requireAdmin, (req, res) => {
  const modelIds = Array.isArray(req.body?.modelIds)
    ? req.body.modelIds.filter((id: unknown): id is string => typeof id === 'string')
    : [];
  if (modelIds.length === 0) {
    res.status(400).json({ error: 'modelIds array is required' });
    return;
  }
  if (req.body?.delete === true) {
    const deleted = bulkDeleteModels(modelIds);
    res.json({ deleted, models: [] });
    return;
  }
  const patch = req.body?.patch && typeof req.body.patch === 'object' ? req.body.patch : {};
  const updated = bulkUpdateModels(modelIds, {
    iconKey: patch.iconKey,
    providerGroup: patch.providerGroup,
    accessScope: patch.accessScope,
    systemPrompt: patch.systemPrompt,
    temperature: patch.temperature,
    accountId: patch.accountId,
    thinkingLevels: patch.thinkingLevels,
    defaultThinkingLevel: patch.defaultThinkingLevel,
  });
  res.json({ models: updated });
});

app.put('/api/admin/models/:id', requireAuth, requireAdmin, (req, res) => {
  const existing = getModelEntry(String(req.params.id));
  if (!existing) {
    res.status(404).json({ error: 'Model not found' });
    return;
  }
  const saved = upsertModelEntry({
    ...existing,
    ...req.body,
    id: existing.id,
    rawModelId: req.body.rawModelId ?? existing.rawModelId,
    providerId: req.body.providerId ?? existing.providerId,
  });
  res.json({ model: saved });
});

app.delete('/api/admin/models/:id', requireAuth, requireAdmin, (req, res) => {
  res.json({ ok: deleteModelEntry(String(req.params.id)) });
});

app.get('/api/admin/containers', requireAuth, requireAdmin, (_req, res) => {
  res.json({ containers: acpManager.listManagedContainers() });
});

app.post('/api/admin/containers/:name/stop', requireAuth, requireAdmin, async (req, res) => {
  const ok = await acpManager.stopContainerByName(String(req.params.name));
  res.json({ ok });
});

app.delete('/api/admin/containers/:name', requireAuth, requireAdmin, async (req, res) => {
  const ok = await acpManager.removeContainerByName(String(req.params.name));
  res.json({ ok });
});

app.get('/api/admin/forwards', requireAuth, requireAdmin, (_req, res) => {
  res.json({ forwards: listAllPortForwards() });
});

app.delete('/api/admin/forwards/:id', requireAuth, requireAdmin, (req, res) => {
  res.json({ ok: deletePortForward(String(req.params.id)) });
});

app.get('/api/admin/users', requireAuth, requireAdmin, (_req, res) => {
  res.json({ users: listAdminUsers() });
});

app.patch('/api/admin/users/:id', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
  const userId = String(req.params.id);
  const existing = getUserById(userId);
  if (!existing) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  let nextUser = existing;

  if (req.body?.role === 'admin' || req.body?.role === 'user') {
    if (existing.role === 'admin' && req.body.role === 'user' && countAdmins() <= 1) {
      res.status(400).json({ error: 'Cannot demote the last remaining administrator.' });
      return;
    }
    nextUser = updateUserRole(userId, req.body.role) || nextUser;
  }

  if (typeof req.body?.email === 'string') {
    const email = req.body.email.trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }
    const conflict = getUserByEmailOrUsername(email);
    if (conflict && conflict.id !== userId) {
      res.status(409).json({ error: 'Another account is already using that email address.' });
      return;
    }
    nextUser = updateUserEmail(userId, email) || nextUser;
  }

  let passwordReset = false;
  if (typeof req.body?.newPassword === 'string' && req.body.newPassword.length > 0) {
    if (req.body.newPassword.length < 6) {
      res.status(400).json({ error: 'New password must be at least 6 characters.' });
      return;
    }
    updateUserPassword(userId, hashPassword(req.body.newPassword));
    passwordReset = true;
  }

  const summary = listAdminUsers().find((u) => u.id === userId) || nextUser;
  res.json({ user: summary, passwordReset });
});

app.get('/api/admin/users/:id/chats', requireAuth, requireAdmin, (req, res) => {
  const userId = String(req.params.id);
  const targetUser = getUserById(userId);
  if (!targetUser) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  const chats = listUserConversations(userId).map((conv) => ({
    ...conv,
    isRunning: isConversationRunning(conv.id),
    diskUsageBytes: calculateDirBytesSafe(getUserWorkspaceDir(userId, conv.id)),
  }));
  res.json({ user: targetUser, chats });
});

app.get('/api/admin/users/:id/chats/:convId/messages', requireAuth, requireAdmin, (req, res) => {
  const userId = String(req.params.id);
  const convId = String(req.params.convId);
  const conv = getUserConversation(convId, userId);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found for this user' });
    return;
  }
  const messages = listUserMessages(convId, userId);
  const artifacts = listConversationArtifacts(convId, userId);
  res.json({ conversation: conv, messages, artifacts });
});

app.delete('/api/admin/users/:id/chats/:convId', requireAuth, requireAdmin, async (req, res) => {
  const userId = String(req.params.id);
  const convId = String(req.params.convId);
  const conv = getUserConversation(convId, userId);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found for this user' });
    return;
  }
  await promptQueue.stop(conv.id);
  promptQueue.clearConversation(conv.id);
  await acpManager.destroyConversationContainer(conv.id);
  cancelApiTurn(conv.id);
  deleteUserConversation(conv.id, userId);
  res.json({ ok: true });
});

app.get('/api/admin/users/:id/chats/:convId/files', requireAuth, requireAdmin, (req, res) => {
  const userId = String(req.params.id);
  const convId = String(req.params.convId);
  if (!getUserConversation(convId, userId)) {
    res.status(404).json({ error: 'Conversation not found for this user' });
    return;
  }
  try {
    const dirPath = typeof req.query.path === 'string' ? req.query.path : '';
    res.json(listWorkspaceDirectory(userId, convId, dirPath));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to list files' });
  }
});

app.get('/api/admin/users/:id/chats/:convId/files/content', requireAuth, requireAdmin, (req, res) => {
  const userId = String(req.params.id);
  const convId = String(req.params.convId);
  if (!getUserConversation(convId, userId)) {
    res.status(404).json({ error: 'Conversation not found for this user' });
    return;
  }
  try {
    const filePath = typeof req.query.path === 'string' ? req.query.path : '';
    res.json({ file: readWorkspaceFileContent(userId, convId, filePath) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to read file' });
  }
});

app.get('/api/admin/users/:id/chats/:convId/files/download', requireAuth, requireAdmin, (req, res) => {
  const userId = String(req.params.id);
  const convId = String(req.params.convId);
  if (!getUserConversation(convId, userId)) {
    res.status(404).json({ error: 'Conversation not found for this user' });
    return;
  }
  try {
    const filePath = typeof req.query.path === 'string' ? req.query.path : '';
    const { hostPath, name } = resolveWorkspaceDownloadFile(userId, convId, filePath);
    res.download(hostPath, name);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Download failed' });
  }
});

app.delete('/api/admin/users/:id/chats/:convId/files', requireAuth, requireAdmin, (req, res) => {
  const userId = String(req.params.id);
  const convId = String(req.params.convId);
  if (!getUserConversation(convId, userId)) {
    res.status(404).json({ error: 'Conversation not found for this user' });
    return;
  }
  try {
    const filePath = typeof req.query.path === 'string' ? req.query.path : '';
    deleteWorkspaceEntry(userId, convId, filePath);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Delete failed' });
  }
});

// ---- Built-in Scoped Ensemble MCP Endpoint (HTTP Streamable JSON-RPC) ----
app.all('/api/mcp/ensemble', (req, res) => {
  void handleEnsembleMcpHttp(req, res, broadcast, (convId, artifactId) =>
    acpManager.attachArtifactToActiveTurn(convId, artifactId)
  );
});

// ---- Reverse Proxy for Container Port Forwarding ----
app.all('/p/:forwardId', handleHttpPortProxy);
app.all('/p/:forwardId/*splat', handleHttpPortProxy);

app.get('/favicon.ico', (_req, res) => {
  const candidates = [
    resolve(__dirname, '../../public/icon.svg'),
    resolve(__dirname, '../public/icon.svg'),
    resolve(__dirname, '../icon.svg'),
  ];
  const iconPath = candidates.find((p) => existsSync(p));
  if (!iconPath) {
    res.status(404).end();
    return;
  }
  res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.send(readFileSync(iconPath, 'utf8'));
});

// ---- Production Static Assets ----
if (process.env.NODE_ENV === 'production') {
  const candidates = [
    resolve(__dirname, '..'),
    resolve(__dirname, '../..'),
    resolve(__dirname, '../../dist'),
  ];
  const staticRoot = candidates.find((dir) => existsSync(resolve(dir, 'index.html')));
  if (staticRoot) {
    app.use(express.static(staticRoot));
    app.get(/^(?!\/api|\/ws|\/p\/).*/, (_req, res) => {
      res.sendFile(resolve(staticRoot, 'index.html'));
    });
  }
}

// ---- HTTP Upgrade Routing (/ws vs /p/:forwardId) ----
server.on('upgrade', (req, socket, head) => {
  const url = req.url || '';
  if (url.startsWith('/p/')) {
    handleWsPortProxy(req, socket, head);
    return;
  }
  if (url.startsWith('/ws/admin/auth-shell')) {
    const user = authenticateCookieHeader(req.headers.cookie);
    if (!user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    if (user.role !== 'admin') {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    adminAuthShellWss.handleUpgrade(req, socket, head, (ws) => {
      handleAdminAuthShellWs(req, ws);
    });
    return;
  }
  if (url.startsWith('/ws/workspace-terminal')) {
    const user = authenticateCookieHeader(req.headers.cookie);
    if (!user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    workspaceTerminalWss.handleUpgrade(req, socket, head, (ws) => {
      void handleWorkspaceTerminalWs(req, ws, user, acpManager);
    });
    return;
  }
  if (url.startsWith('/ws')) {
    const origin = recordExternalOrigin(req);
    const user = authenticateCookieHeader(req.headers.cookie);
    if (!user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, user, origin);
    });
    return;
  }
  socket.destroy();
});

async function executePromptTurn(item: QueuedPromptRequest): Promise<void> {
  const conv = getUserConversation(item.conversationId, item.userId);
  if (!conv) return;

  const userRecord = getUserById(item.userId);
  const userRole = userRecord?.role ?? 'user';
  const modelEntry = getModelEntry(item.modelEntryId || conv.modelEntryId);
  const provider = modelEntry ? getProvider(modelEntry.providerId) : null;
  if (!modelEntry || !provider || !canUserAccessModel(userRole, modelEntry, provider)) {
    broadcast(conv.id, {
      type: 'turn_complete',
      conversationId: conv.id,
      messageId: '',
      error: 'Selected model is currently unavailable or restricted for your account.',
    });
    return;
  }

  const permissionPolicy = item.permissionPolicy || conv.permissionPolicy || 'ask';
  const thinkingLevel =
    item.thinkingLevel !== undefined
      ? item.thinkingLevel
      : conv.thinkingLevel ?? modelEntry.defaultThinkingLevel ?? null;
  const existingMessages = listUserMessages(conv.id, item.userId);
  const shouldUpdateTitle = existingMessages.length === 0 || conv.title === 'New chat';
  const autoTitle = shouldUpdateTitle
    ? item.content.trim().replace(/\s+/g, ' ').slice(0, 52) || 'New chat'
    : conv.title;

  const updatedConv = updateConversation(conv.id, item.userId, {
    title: autoTitle,
    modelEntryId: modelEntry.id,
    permissionPolicy,
    thinkingLevel,
  });
  if (updatedConv) {
    broadcast(conv.id, { type: 'conversation_updated', conversation: updatedConv });
  }

  const now = Date.now();
  const userMsg: ChatMessage = {
    id: `msg_u_${now}_${Math.random().toString(36).slice(2, 6)}`,
    conversationId: conv.id,
    userId: item.userId,
    role: 'user',
    content: item.content,
    modelEntryId: modelEntry.id,
    modelDisplayName: modelEntry.displayName,
    createdAt: now,
  };
  saveMessage(userMsg);
  broadcast(conv.id, { type: 'message_created', message: userMsg });

  const assistantMsg: ChatMessage = {
    id: `msg_a_${now + 1}_${Math.random().toString(36).slice(2, 6)}`,
    conversationId: conv.id,
    userId: item.userId,
    role: 'assistant',
    content: '',
    thought: '',
    toolCalls: [],
    plan: [],
    permissions: [],
    trace: [],
    modelEntryId: modelEntry.id,
    modelDisplayName: modelEntry.displayName,
    isStreaming: true,
    createdAt: now + 1,
  };
  saveMessage(assistantMsg);
  broadcast(conv.id, { type: 'message_created', message: assistantMsg });

  const triggerTitleGeneration = () => {
    if (!shouldUpdateTitle || assistantMsg.error || !assistantMsg.content.trim()) return;
    void maybeGenerateConversationTitle({
      conversationId: conv.id,
      userId: item.userId,
      expectedProvisionalTitle: autoTitle,
      chatProvider: provider,
      chatModelEntry: modelEntry,
      userText: item.content,
      assistantText: assistantMsg.content,
      broadcast,
    });
  };

  if (provider.kind === 'acp') {
    try {
      await acpManager.runPrompt({
        conversationId: conv.id,
        userId: item.userId,
        provider,
        modelEntry,
        permissionPolicy,
        thinkingLevel,
        promptText: item.content,
        assistantMessage: assistantMsg,
      });
      triggerTitleGeneration();
    } catch (err) {
      assistantMsg.error = err instanceof Error ? err.message : String(err);
      assistantMsg.isStreaming = false;
      saveMessage(assistantMsg);
      broadcast(conv.id, {
        type: 'turn_complete',
        conversationId: conv.id,
        messageId: assistantMsg.id,
        error: assistantMsg.error,
      });
    }
  } else {
    await runDirectApiTurn({
      conversationId: conv.id,
      userId: item.userId,
      provider,
      modelEntry,
      thinkingLevel,
      assistantMessage: assistantMsg,
      broadcast,
      userBroadcast: broadcastUser,
    });
    triggerTitleGeneration();
  }
}

const promptQueue = new PromptQueueCoordinator({
  runTurn: (item) => executePromptTurn(item),
  cancelActiveTurn: async (conversationId, forceReset) => {
    cancelApiTurn(conversationId);
    await acpManager.cancelTurn(conversationId);
    if (forceReset) {
      await acpManager.closeActiveAcpProcess(conversationId);
    }
  },
  onQueueUpdated: (conversationId, queue) => {
    broadcast(conversationId, {
      type: 'queue_updated',
      conversationId,
      queue,
    });
  },
});

wss.on('connection', (ws: WebSocket, user: { id: string; role: 'admin' | 'user' }, wsOrigin?: string | null) => {
  const clientState: WsClientState = {
    userId: user.id,
    role: user.role,
    conversations: new Set(),
  };
  wsClients.set(ws, clientState);

  const runningIds = new Set([
    ...acpManager.listRunningConversationIdsForUser(user.id),
    ...listRunningApiConversationIdsForUser(user.id),
  ]);
  for (const runningId of runningIds) {
    ws.send(
      JSON.stringify({
        type: 'conversation_running',
        conversationId: runningId,
        running: true,
      } satisfies WsServerMessage)
    );
  }

  ws.on('message', async (raw) => {
    let msg: WsClientMessage;
    try {
      msg = JSON.parse(raw.toString('utf8')) as WsClientMessage;
    } catch {
      return;
    }

    if (msg.type === 'subscribe') {
      const conv = getUserConversation(msg.conversationId, clientState.userId);
      if (!conv) return;
      clientState.conversations.add(conv.id);
      if (wsOrigin) setConversationOrigin(conv.id, wsOrigin);
      const state = getEffectiveRuntimeState(conv.id, conv.containerStatus, conv.containerName);
      if (state) {
        ws.send(JSON.stringify({ type: 'session_state', state } satisfies WsServerMessage));
      }
      const liveMsg =
        acpManager.getActiveTurnMessage(conv.id) || getActiveApiTurnMessage(conv.id);
      if (liveMsg) {
        ws.send(JSON.stringify({ type: 'message_snapshot', message: liveMsg } satisfies WsServerMessage));
      }
      ws.send(
        JSON.stringify({
          type: 'queue_updated',
          conversationId: conv.id,
          queue: promptQueue.getQueue(conv.id),
        } satisfies WsServerMessage)
      );
      return;
    }

    if (msg.type === 'resolve_permission') {
      const conv = getUserConversation(msg.conversationId, clientState.userId);
      if (!conv) return;
      acpManager.resolvePermission(conv.id, msg.requestId, msg.optionId, msg.cancelled);
      return;
    }

    if (msg.type === 'cancel_turn') {
      const conv = getUserConversation(msg.conversationId, clientState.userId);
      if (!conv) return;
      await promptQueue.stop(conv.id);
      return;
    }

    if (msg.type === 'cancel_queued_prompt') {
      const conv = getUserConversation(msg.conversationId, clientState.userId);
      if (!conv) return;
      promptQueue.cancelQueued(conv.id, msg.queueId);
      return;
    }

    if (msg.type === 'run_queued_prompt') {
      const conv = getUserConversation(msg.conversationId, clientState.userId);
      if (!conv) return;
      await promptQueue.runQueuedNow(conv.id, msg.queueId, msg.deliveryMode || 'steer');
      return;
    }

    if (msg.type === 'set_mode') {
      const conv = getUserConversation(msg.conversationId, clientState.userId);
      if (!conv) return;
      await acpManager.setMode(conv.id, msg.modeId).catch(() => {});
      return;
    }

    if (msg.type === 'set_thinking_level') {
      const conv = getUserConversation(msg.conversationId, clientState.userId);
      if (!conv) return;
      const updated = updateConversation(conv.id, clientState.userId, {
        thinkingLevel: msg.thinkingLevel,
      });
      if (updated) {
        broadcast(conv.id, { type: 'conversation_updated', conversation: updated });
      }
      await acpManager.setThinkingLevel(conv.id, msg.thinkingLevel).catch(() => {});
      return;
    }

    if (msg.type === 'end_chat') {
      const conv = getUserConversation(msg.conversationId, clientState.userId);
      if (!conv) return;
      await promptQueue.stop(conv.id);
      promptQueue.clearConversation(conv.id);
      await acpManager.endChatSession(conv.id, clientState.userId);
      return;
    }

    if (msg.type === 'send_prompt') {
      let conv = getUserConversation(msg.conversationId, clientState.userId);
      if (!conv) {
        conv = createConversation({
          id: msg.conversationId,
          userId: clientState.userId,
          modelEntryId: msg.modelEntryId,
          permissionPolicy: msg.permissionPolicy || 'ask',
        });
      }
      clientState.conversations.add(conv.id);
      if (wsOrigin) setConversationOrigin(conv.id, wsOrigin);

      const modelEntry = getModelEntry(msg.modelEntryId);
      const provider = modelEntry ? getProvider(modelEntry.providerId) : null;
      if (!modelEntry || !provider || !canUserAccessModel(clientState.role, modelEntry, provider)) {
        ws.send(
          JSON.stringify({
            type: 'turn_complete',
            conversationId: conv.id,
            messageId: '',
            error: 'Selected model is currently unavailable or restricted for your account.',
          } satisfies WsServerMessage)
        );
        return;
      }

      await promptQueue.submit(
        {
          conversationId: conv.id,
          userId: clientState.userId,
          content: msg.content,
          modelEntryId: modelEntry.id,
          permissionPolicy: msg.permissionPolicy || conv.permissionPolicy || 'ask',
          thinkingLevel:
            msg.thinkingLevel ?? conv.thinkingLevel ?? modelEntry.defaultThinkingLevel ?? null,
        },
        msg.deliveryMode === 'queue' ? 'queue' : 'steer'
      );
    }
  });

  ws.on('close', () => {
    wsClients.delete(ws);
  });
});

process.on('SIGINT', async () => {
  acpManager.stopReaper();
  await acpManager.closeAll();
  await closeAllSocketServers();
  process.exit(0);
});
process.on('SIGTERM', async () => {
  acpManager.stopReaper();
  await acpManager.closeAll();
  await closeAllSocketServers();
  process.exit(0);
});

server.listen(PORT, () => {
  console.log(`Ensemble multi-user server listening on http://localhost:${PORT}`);
});
