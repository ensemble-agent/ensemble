import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Response } from 'express';
import cors from 'cors';
import { WebSocketServer, type WebSocket } from 'ws';
import type {
  AntigravityAppArmorEnforcementResult,
  ChatAttachment,
  ChatMessage,
  Conversation,
  SiteSettings,
  WsClientMessage,
  WsServerMessage,
} from '../shared/types.js';
import {
  bulkDeleteModels,
  bulkUpdateModels,
  calculateDirBytesSafe,
  canUserAccessMcpServer,
  canUserAccessModel,
  consumeOneTimeShare,
  countAdmins,
  countUsers,
  createConversation,
  createPortForward,
  createSessionToken,
  createUser,
  defaultProjectRoot,
  deleteAgent,
  deleteAgentFile,
  deleteConversationArtifact,
  deleteCustomPrompt,
  deleteMcpServer,
  deleteModelEntry,
  deletePortForward,
  deleteProvider,
  deleteProviderAccount,
  deleteSkill,
  deleteUserConversation,
  deleteUserMcpCredential,
  deleteUserMessagesFrom,
  deleteUserProject,
  findEmptyUserConversation,
  getAgentById,
  getConversationArtifact,
  getConversationByContainerName,
  getConversationByShareToken,
  getConversationInternal,
  getCustomPromptById,
  getMcpServer,
  getModelEntry,
  getPortForwardById,
  getProvider,
  getProviderAccount,
  getSiteSettings,
  getSkillById,
  getUserByEmailOrUsername,
  attachMessageBranchMeta,
  createTurnMessages,
  ensureConversationBranchLinks,
  getActiveLeafIdForNewTurn,
  getUserById,
  getUserConversation,
  getUserMessage,
  getUserProject,
  getUserVoicePreferences,
  getUserWorkspaceDir,
  hasAppFlag,
  installMarketplaceMcpServer,
  isUserMcpInstalled,
  listAdminUsers,
  listAdminPrompts,
  listAdminSkills,
  listAllMcpServers,
  listAllModels,
  listAllPortForwards,
  listConversationArtifacts,
  listGlobalAgents,
  listMarketplaceMcpServers,
  listProviderAccounts,
  listProviders,
  listUserConversations,
  listUserHiddenModelIds,
  listUserMcpServers,
  listUserMessages,
  listUserModelsAndAgents,
  listUserOwnedAgents,
  listUserPortForwards,
  listUserProjects,
  listUserPrompts,
  listUserSkills,
  markConversationRead,
  resolveModelOrAgentForUser,
  saveAgentFile,
  saveMessage,
  searchUserConversations,
  setConversationActiveLeaf,
  setConversationShare,
  setUserHiddenModelIds,
  setUserModelHidden,
  setUserModelPermission,
  setUserSkillEnabled,
  switchConversationMessageBranch,
  touchConversationAccessed,
  uninstallMarketplaceMcpServer,
  updateConversation,
  updatePortForward,
  updateDeviceTransferLimits,
  updateSiteSettings,
  updateUserEmail,
  updateUserPassword,
  updateUserRole,
  updateUserVoicePreferences,
  upsertAgent,
  upsertConversationArtifact,
  upsertCustomPrompt,
  upsertMcpServer,
  upsertModelEntry,
  markModelIfEdited,
  resetModelToStock,
  upsertProject,
  upsertProvider,
  upsertProviderAccount,
  upsertSkill,
  upsertUserMcpCredential,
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
import { AcpManager, isDockerAvailable, mapContainerPathToHost, recordConversationContainerActivity } from './acp-manager.js';
import {
  cancelApiTurn,
  getActiveApiTurnMessage,
  isApiTurnRunning,
  listRunningApiConversationIdsForUser,
  runDirectApiTurn,
} from './api-runner.js';
import { refreshExpiredRateLimits } from './account-rotator.js';
import {
  clampPermissionPolicy,
  isPermissionPolicyAllowed,
  normalizePermissionPolicy,
  resolveEffectivePermissionSettings,
} from '../shared/permissions.js';
import { derivePermissionPolicyForMode } from '../shared/acp-modes.js';
import { handleHttpPortProxy, handleWsPortProxy } from './proxy.js';
import { handleEnsembleMcpHttp, inferArtifactTypeAndLanguage } from './ensemble-mcp.js';
import { executeWebScrapeTool, executeWebSearchTool } from './web-search/index.js';
import { browserManager } from './browser/manager.js';
import { handleBrowserWs } from './browser/cdp-ws.js';
import {
  prependReferencedChatsToPrompt,
  sanitizeReferencedChatIds,
  stripReferencedChatsBlock,
  type ReferencedChatContext,
} from '../shared/chat-references.js';
import { handleDeviceMcpHttp } from './device-mcp.js';
import { handleDeviceTransferHttp } from './device-transfer.js';
import {
  MAX_DEVICE_TRANSFER_BYTES,
  MIN_DEVICE_TRANSFER_BYTES,
} from '../shared/device-protocol.js';
import {
  completeMcpOAuthFlow,
  getMcpOAuthFlowForUser,
  handleCustomMcpHttp,
  isSafeOutboundUrl,
  isSafeUserMcpUrl,
  probeMcpServer,
  startMcpOAuthFlow,
} from './custom-mcp.js';
import {
  buildWorkspaceZip,
  classifyAttachmentCategory,
  createProjectDirectory,
  createWorkspaceDirectory,
  deleteProjectEntry,
  deleteWorkspaceEntry,
  detectMimeType,
  getWorkspaceGitDiff,
  getWorkspaceGitStatus,
  isAttachmentCategoryAttachedToContext,
  listProjectDirectory,
  listWorkspaceDirectory,
  readProjectFileContent,
  readWorkspaceFileContent,
  renameWorkspaceEntry,
  resolveProjectDownloadFile,
  resolveWorkspaceDownloadFile,
  searchWorkspaceFiles,
  uploadConversationAttachment,
  writeProjectTextFile,
  writeProjectUploadedFile,
  writeWorkspaceTextFile,
  writeWorkspaceUploadedFile,
} from './workspace-files.js';
import { sanitizeAttachmentWorkspacePath } from './attachments.js';
import { handleWorkspaceTerminalWs } from './workspace-terminal.js';
import { recordExternalOrigin, setConversationOrigin } from './public-url.js';
import { maybeGenerateConversationTitle } from './title-generator.js';
import { closeAllSocketServers, handleGatewayExpress } from './secret-gateway.js';
import { PromptQueueCoordinator, type QueuedPromptRequest } from './prompt-queue.js';
import {
  clearRuntimeContextUsage,
  compactConversationContext,
  computeConversationContextUsage,
  maybeAutoCompactConversation,
} from './context-manager.js';
import { scanConversationListeningPorts, validatePortExposable } from './port-scanner.js';
import { synthesizeSpeechWithSettings, transcribeAudioWithSettings } from './speech.js';
import {
  handleLiveVoiceWs,
  notifyLiveVoiceBroadcast,
  testLiveVoiceConnection,
} from './live-voice.js';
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
import {
  cancelAllDeviceCallsOnShutdown,
  getDeviceControlSettings,
  handleDeviceSocketClosed,
  handleDeviceWsMessage,
  listAllOnlineDevicesForAdmin,
  listUserDevices,
  onDeviceStateChange,
} from './device-bridge.js';

import { installProcessLogging, log, readRecentLogs, LOG_DIR } from './logger.js';
import { isTestedAgent } from './acp-registry-support.js';

installProcessLogging();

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
// Raw streaming device file transfers (before express.json so bodies stream untouched)
app.get('/api/device-transfers/:token', (req, res) => {
  void handleDeviceTransferHttp(req, res);
});
app.put('/api/device-transfers/:token', (req, res) => {
  void handleDeviceTransferHttp(req, res);
});
// Reverse Proxy for Container Port Forwarding (before express.json so raw request bodies stream untouched)
app.all('/p/:forwardId', handleHttpPortProxy);
app.all('/p/:forwardId/*splat', handleHttpPortProxy);
app.use(express.json({ limit: '4mb' }));
app.use('/api', (req: AuthedRequest, res, next) => {
  const started = Date.now();
  res.on('finish', () => {
    // Route templates only, so tokens embedded in URLs never reach the logs.
    const route = typeof req.route?.path === 'string' ? req.route.path : null;
    if (!route || route === '/api/client-logs') return;
    const status = res.statusCode;
    const adminRoute = route.startsWith('/api/admin');
    const adminChange = adminRoute && req.method !== 'GET' && status < 400;
    const level =
      status >= 500 ? 'error' : status === 403 || (status >= 400 && adminRoute) ? 'warn' : adminChange ? 'info' : 'debug';
    log(level, 'http', `${req.method} ${route} ${status}`, {
      userId: req.user?.id,
      target: adminRoute ? req.params?.id : undefined,
      ms: Date.now() - started,
    });
  });
  next();
});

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
  void handleEnsembleMcpHttp(req, res, broadcast, {
    onArtifactPresented: (convId, artifactId) =>
      acpManager.attachArtifactToActiveTurn(convId, artifactId),
    broadcastUser,
    onSubmitChatPrompt: async (input) => {
      await promptQueue.submit(
        {
          conversationId: input.conversationId,
          userId: input.userId,
          content: input.content,
          modelEntryId: input.modelEntryId,
          permissionPolicy: input.permissionPolicy,
          thinkingLevel: input.thinkingLevel,
        },
        input.deliveryMode
      );
    },
  });
});
internalIpcApp.all('/api/mcp/device', (req, res) => {
  void handleDeviceMcpHttp(req, res);
});
internalIpcApp.all('/api/mcp/custom/:serverId', (req, res) => {
  void handleCustomMcpHttp(req, res);
});
internalIpcApp.use((_req, res) => {
  res.status(404).json({ error: 'Not exposed on container IPC' });
});

const server = createServer(app);
const wss = new WebSocketServer({ noServer: true });
const adminAuthShellWss = new WebSocketServer({ noServer: true });
const workspaceTerminalWss = new WebSocketServer({ noServer: true });
const liveVoiceWss = new WebSocketServer({ noServer: true });
const browserWss = new WebSocketServer({ noServer: true });

interface WsClientState {
  userId: string;
  role: 'admin' | 'user';
  conversations: Set<string>;
  isAlive: boolean;
}

const wsClients = new Map<WebSocket, WsClientState>();

const wsHeartbeatTimer = setInterval(() => {
  for (const [ws, state] of wsClients.entries()) {
    if (!state.isAlive) {
      wsClients.delete(ws);
      ws.terminate();
      continue;
    }
    state.isAlive = false;
    try {
      ws.ping();
    } catch {
      wsClients.delete(ws);
      ws.terminate();
    }
  }
}, 25_000);
wsHeartbeatTimer.unref();

function logChatEvent(userId: string | undefined, msg: WsServerMessage): void {
  if (msg.type === 'turn_complete') {
    log(msg.error ? 'error' : 'info', 'chat', msg.error ? `Turn failed: ${msg.error}` : 'Turn finished', {
      userId,
      conversationId: msg.conversationId,
      stopReason: msg.stopReason,
    });
  } else if (msg.type === 'container_progress' && msg.progress.step === 'error') {
    log('error', 'container', `Workspace setup failed: ${msg.progress.label}`, {
      userId,
      conversationId: msg.conversationId,
    });
  } else if (msg.type === 'session_state' && msg.state.status === 'error' && msg.state.error) {
    log('error', 'session', msg.state.error, { userId, conversationId: msg.state.conversationId });
  }
}

function broadcast(conversationId: string, msg: WsServerMessage): void {
  const conv = getConversationInternal(conversationId);
  logChatEvent(conv?.userId, msg);
  const raw = JSON.stringify(msg);
  for (const [ws, clientState] of wsClients.entries()) {
    if (ws.readyState !== ws.OPEN) continue;
    // Strict tenant isolation: only deliver events for conversations owned by this user
    if (conv && conv.userId !== clientState.userId) continue;
    if (clientState.conversations.has(conversationId)) {
      ws.send(raw);
    }
  }
  notifyLiveVoiceBroadcast(conversationId, msg);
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

onDeviceStateChange((userId) => {
  broadcastUser(userId, {
    type: 'device_state',
    devices: listUserDevices(userId),
  });
});

const acpManager = new AcpManager(broadcast, internalIpcApp, broadcastUser);
acpManager.registerBusyChecker((conversationId) => isApiTurnRunning(conversationId));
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
      await acpManager
        .scanProviderModels(p.id)
        .then((r) => {
          if (r.error) log('warn', 'models', `Auto scan failed: ${r.error}`, { providerId: p.id });
        })
        .catch((err) => log('warn', 'models', `Auto scan failed: ${String(err)}`, { providerId: p.id }));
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
    browserEnabled: settings.browserEnabled,
    maxUploadSizeMb: settings.maxUploadSizeMb,
    modelPickerSplitByProvider: settings.modelPickerSplitByProvider,
    customAgentsEnabled: settings.customAgentsEnabled,
    customMcpEnabled: settings.customMcpEnabled,
    tasksEnabled: settings.tasksEnabled,
    customPromptsEnabled: settings.customPromptsEnabled,
    customSkillsEnabled: settings.customSkillsEnabled,
    projectsEnabled: settings.projectsEnabled,
    mcpMarketplaceEnabled: settings.mcpMarketplaceEnabled,
    userCustomMcpEnabled: settings.userCustomMcpEnabled,
    allowUserInternalMcpUrls: settings.allowUserInternalMcpUrls,
    contextIndicatorEnabled: settings.contextIndicatorEnabled,
    defaultContextWindowTokens: settings.defaultContextWindowTokens,
    autoCompactEnabled: settings.autoCompactEnabled,
    autoCompactThresholdPercent: settings.autoCompactThresholdPercent,
    voiceInputEnabled: settings.voiceInputEnabled,
    ttsEnabled: settings.ttsEnabled,
    sttMode: settings.sttMode,
    ttsMode: settings.ttsMode,
    liveVoiceEnabled: settings.liveVoiceEnabled,
    liveVoiceCameraEnabled: settings.liveVoiceCameraEnabled,
    draftsEnabled: settings.draftsEnabled,
    fileUploadsEnabled: settings.fileUploadsEnabled,
    chatSharingEnabled: settings.chatSharingEnabled,
    allowPublicChatSharing: settings.allowPublicChatSharing,
    chatCollaborationEnabled: settings.chatCollaborationEnabled,
    notificationsEnabled: settings.notificationsEnabled,
  });
});

// ---- Audio Speech-to-Text & Text-to-Speech ----
app.post(
  '/api/audio/transcribe',
  requireAuth,
  express.raw({ type: ['audio/*', 'application/octet-stream', 'video/webm'], limit: '26mb' }),
  async (req: AuthedRequest, res) => {
    try {
      let audioBuffer: Buffer;
      let mimeType =
        (typeof req.query.mimeType === 'string' && req.query.mimeType) ||
        (typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : 'audio/webm');
      const filename = typeof req.query.filename === 'string' ? req.query.filename : undefined;

      if (Buffer.isBuffer(req.body)) {
        audioBuffer = req.body;
      } else if (req.body && typeof req.body.audioBase64 === 'string') {
        audioBuffer = Buffer.from(req.body.audioBase64, 'base64');
        if (typeof req.body.mimeType === 'string') mimeType = req.body.mimeType;
      } else {
        res.status(400).json({ error: 'Audio payload is required' });
        return;
      }

      if (audioBuffer.length === 0) {
        res.status(400).json({ error: 'Recorded audio is empty' });
        return;
      }

      const result = await transcribeAudioWithSettings({
        audioBuffer,
        mimeType,
        filename,
        userId: req.user!.id,
      });
      res.json(result);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Transcription failed',
      });
    }
  }
);

app.post('/api/audio/speech', requireAuth, async (req: AuthedRequest, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text : '';
  if (!text.trim()) {
    res.status(400).json({ error: 'text is required' });
    return;
  }
  try {
    const { audioBuffer, contentType } = await synthesizeSpeechWithSettings({
      text,
      userId: req.user!.id,
    });
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'no-store');
    res.send(audioBuffer);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Text-to-Speech failed',
    });
  }
});

// ---- Per-User Voice / STT / TTS Preferences ----
app.get('/api/user/voice', requireAuth, (req: AuthedRequest, res) => {
  const prefs = getUserVoicePreferences(req.user!.id);
  const settings = getSiteSettings();
  res.json({
    prefs,
    serverDefaults: {
      voiceInputEnabled: settings.voiceInputEnabled,
      ttsEnabled: settings.ttsEnabled,
      sttMode: settings.sttMode,
      sttPreset: settings.sttPreset,
      sttModel: settings.sttModel,
      ttsMode: settings.ttsMode,
      ttsPreset: settings.ttsPreset,
      ttsModel: settings.ttsModel,
      ttsVoice: settings.ttsVoice,
    },
  });
});

app.put('/api/user/voice', requireAuth, (req: AuthedRequest, res) => {
  const body = req.body ?? {};
  const settings = getSiteSettings();
  const checkUrl = (raw: unknown, label: string): string | undefined => {
    if (raw === undefined) return undefined;
    const str = typeof raw === 'string' ? raw.trim() : '';
    if (!str) return '';
    const allowed = settings.allowUserInternalMcpUrls
      ? isSafeOutboundUrl(str)
      : isSafeUserMcpUrl(str);
    if (!allowed) {
      throw new Error(`Invalid ${label} base URL.`);
    }
    return str;
  };
  try {
    const sttBaseUrl = checkUrl(body.sttBaseUrl, 'STT');
    const ttsBaseUrl = checkUrl(body.ttsBaseUrl, 'TTS');
    const prefs = updateUserVoicePreferences(req.user!.id, {
      sttMode: body.sttMode,
      sttPreset: body.sttPreset,
      sttBaseUrl,
      sttModel: typeof body.sttModel === 'string' ? body.sttModel : undefined,
      sttApiKey: typeof body.sttApiKey === 'string' ? body.sttApiKey : undefined,
      clearSttApiKey: body.clearSttApiKey === true,
      ttsMode: body.ttsMode,
      ttsPreset: body.ttsPreset,
      ttsBaseUrl,
      ttsModel: typeof body.ttsModel === 'string' ? body.ttsModel : undefined,
      ttsVoice: typeof body.ttsVoice === 'string' ? body.ttsVoice : undefined,
      ttsApiKey: typeof body.ttsApiKey === 'string' ? body.ttsApiKey : undefined,
      clearTtsApiKey: body.clearTtsApiKey === true,
      ttsAutoPlay: typeof body.ttsAutoPlay === 'boolean' ? body.ttsAutoPlay : undefined,
      ttsRate: body.ttsRate !== undefined ? Number(body.ttsRate) : undefined,
    });
    res.json({ prefs });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid voice settings' });
  }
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
    log('warn', 'auth', 'Failed sign-in', { userId: found?.id, ip: req.ip });
    res.status(401).json({ error: 'Invalid credentials' });
    return;
  }
  const token = createSessionToken(found.id);
  setSessionCookie(res, token);
  log('info', 'auth', 'Signed in', { userId: found.id });
  const { passwordHash: _ignored, ...user } = found;
  res.json({ user });
});

app.post('/api/auth/logout', (req, res) => {
  clearSessionCookie(res, req.headers.cookie);
  res.json({ ok: true });
});

// ---- User Routes (authenticated & strictly scoped to req.user.id) ----
app.get('/api/models', requireAuth, (req: AuthedRequest, res) => {
  const includeHidden = req.query.includeHidden === '1' || req.query.includeHidden === 'true';
  const models = listUserModelsAndAgents(req.user!.id, req.user!.role, includeHidden);
  const hiddenIds = listUserHiddenModelIds(req.user!.id);
  res.json({ models, hiddenIds });
});

app.get('/api/models/:id/commands', requireAuth, async (req: AuthedRequest, res) => {
  const resolved = resolveModelOrAgentForUser(
    String(req.params.id),
    req.user!.id,
    req.user!.role
  );
  if (!resolved) {
    res.status(404).json({ error: 'Model not found' });
    return;
  }
  const commands =
    resolved.provider.cachedCommands && resolved.provider.cachedCommands.length > 0
      ? resolved.provider.cachedCommands
      : await acpManager.probeProviderCommands(resolved.provider.id);
  res.json({ commands });
});

app.get('/api/user/hidden-models', requireAuth, (req: AuthedRequest, res) => {
  res.json({ hiddenIds: listUserHiddenModelIds(req.user!.id) });
});

app.put('/api/user/hidden-models', requireAuth, (req: AuthedRequest, res) => {
  const raw = Array.isArray(req.body?.hiddenIds) ? req.body.hiddenIds : [];
  const hiddenIds = setUserHiddenModelIds(req.user!.id, raw);
  res.json({ hiddenIds });
});

app.post('/api/user/hidden-models/toggle', requireAuth, (req: AuthedRequest, res) => {
  const entryId = typeof req.body?.entryId === 'string' ? req.body.entryId.trim() : '';
  if (!entryId) {
    res.status(400).json({ error: 'entryId is required' });
    return;
  }
  const hidden = Boolean(req.body?.hidden);
  const hiddenIds = setUserModelHidden(req.user!.id, entryId, hidden);
  res.json({ hiddenIds });
});

app.put('/api/user/model-permissions', requireAuth, (req: AuthedRequest, res) => {
  const entryId = typeof req.body?.entryId === 'string' ? req.body.entryId.trim() : '';
  if (!entryId) {
    res.status(400).json({ error: 'entryId is required' });
    return;
  }
  const resolved = resolveModelOrAgentForUser(entryId, req.user!.id, req.user!.role);
  if (!resolved) {
    res.status(404).json({ error: 'Model or agent not found' });
    return;
  }
  const rawPolicy = req.body?.permissionPolicy;
  if (rawPolicy === null || rawPolicy === '' || rawPolicy === undefined) {
    setUserModelPermission(req.user!.id, entryId, null);
  } else {
    const norm = normalizePermissionPolicy(rawPolicy);
    if (!norm) {
      res.status(400).json({ error: 'Invalid permissionPolicy' });
      return;
    }
    if (!isPermissionPolicyAllowed(norm, resolved.maxPermissionPolicy)) {
      res.status(403).json({
        error: `This agent/model caps permissions at "${resolved.maxPermissionPolicy}".`,
      });
      return;
    }
    setUserModelPermission(req.user!.id, entryId, norm);
  }
  const updatedList = listUserModelsAndAgents(req.user!.id, req.user!.role, true);
  const entry = updatedList.find((m) => m.id === entryId) ?? null;
  res.json({ entry });
});

app.get('/api/conversations', requireAuth, (req: AuthedRequest, res) => {
  const conversations = listUserConversations(req.user!.id).map((c) => ({
    ...c,
    isRunning: isConversationRunning(c.id),
  }));
  res.json({ conversations });
});

app.get('/api/conversations/search', requireAuth, (req: AuthedRequest, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  const includeArchived = req.query.includeArchived === '1' || req.query.includeArchived === 'true';
  if (!q.trim()) {
    res.json({ results: [] });
    return;
  }
  const results = searchUserConversations(req.user!.id, q, {
    includeArchived,
    limit: 50,
  }).map((r) => ({
    ...r,
    conversation: {
      ...r.conversation,
      isRunning: isConversationRunning(r.conversation.id),
    },
  }));
  res.json({ results });
});

app.post('/api/conversations/:id/read', requireAuth, (req: AuthedRequest, res) => {
  const convId = String(req.params.id);
  const updated = markConversationRead(convId, req.user!.id);
  if (!updated) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  res.json({ conversation: { ...updated, isRunning: isConversationRunning(updated.id) } });
});

app.get('/api/conversations/:id/export', requireAuth, (req: AuthedRequest, res) => {
  const convId = String(req.params.id);
  const conv = getUserConversation(convId, req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  const format = req.query.format === 'json' ? 'json' : 'md';
  const messages = listUserMessages(conv.id, req.user!.id);
  const safeBase =
    (conv.title || 'chat')
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'chat';

  if (format === 'json') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeBase}.json"`);
    res.send(
      JSON.stringify(
        {
          id: conv.id,
          title: conv.title,
          modelEntryId: conv.modelEntryId,
          createdAt: conv.createdAt,
          updatedAt: conv.updatedAt,
          exportedAt: Date.now(),
          messages: messages.map((m) => ({
            id: m.id,
            role: m.role,
            content: m.content,
            thought: m.thought,
            modelDisplayName: m.modelDisplayName,
            createdAt: m.createdAt,
          })),
        },
        null,
        2
      )
    );
    return;
  }

  const lines: string[] = [
    `# ${conv.title || 'Chat Export'}`,
    '',
    `Exported: ${new Date().toISOString()}`,
    '',
    '---',
    '',
  ];
  for (const m of messages) {
    const label = m.role === 'user' ? 'User' : m.modelDisplayName || 'Assistant';
    const ts = new Date(m.createdAt).toLocaleString();
    lines.push(`## ${label} (${ts})`);
    lines.push('');
    lines.push(m.content || '');
    lines.push('');
  }
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${safeBase}.md"`);
  res.send(lines.join('\n'));
});

app.post('/api/conversations', requireAuth, (req: AuthedRequest, res) => {
  const models = listUserModelsAndAgents(req.user!.id, req.user!.role, false);
  const defaultModelId = models[0]?.id || 'model-ensemble-sandbox-pro';
  let requestedModel = defaultModelId;
  let resolvedTarget = resolveModelOrAgentForUser(
    defaultModelId,
    req.user!.id,
    req.user!.role
  );
  if (typeof req.body?.modelEntryId === 'string' && req.body.modelEntryId.trim()) {
    const resolved = resolveModelOrAgentForUser(
      req.body.modelEntryId,
      req.user!.id,
      req.user!.role
    );
    if (!resolved) {
      res.status(403).json({ error: 'Selected model is not accessible to your account.' });
      return;
    }
    requestedModel = req.body.modelEntryId.trim();
    resolvedTarget = resolved;
  }
  const explicitPolicy = normalizePermissionPolicy(req.body?.permissionPolicy);
  const requestedPolicy = clampPermissionPolicy(
    explicitPolicy ?? resolvedTarget?.defaultPermissionPolicy ?? 'ask',
    resolvedTarget?.maxPermissionPolicy
  );
  let requestedProjectId: string | null = null;
  if (typeof req.body?.projectId === 'string' && req.body.projectId.trim()) {
    const project = getUserProject(req.body.projectId.trim(), req.user!.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    requestedProjectId = project.id;
  }

  let nextMcpServerIds: string[] | null | undefined;
  if (req.body?.mcpServerIds !== undefined) {
    if (req.body.mcpServerIds === null) {
      nextMcpServerIds = null;
    } else if (Array.isArray(req.body.mcpServerIds)) {
      nextMcpServerIds = Array.from(
        new Set(
          (req.body.mcpServerIds as unknown[])
            .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
            .map((x) => x.trim())
        )
      );
    }
  }

  if (req.body?.reuseEmpty === true) {
    const emptyExisting = findEmptyUserConversation(req.user!.id, requestedProjectId);
    if (emptyExisting) {
      const synced =
        updateConversation(emptyExisting.id, req.user!.id, {
          modelEntryId: requestedModel,
          permissionPolicy: requestedPolicy,
          projectId: requestedProjectId,
        }) || emptyExisting;
      res.json({ conversation: synced, reused: true });
      return;
    }
  }

  const id = `conv_${Math.random().toString(36).slice(2, 10)}`;
  const conv = createConversation({
    id,
    userId: req.user!.id,
    projectId: requestedProjectId,
    title: typeof req.body?.title === 'string' ? req.body.title : 'New chat',
    modelEntryId: requestedModel,
    permissionPolicy: requestedPolicy,
    thinkingLevel: typeof req.body?.thinkingLevel === 'string' ? req.body.thinkingLevel : null,
    mcpServerIds: nextMcpServerIds ?? null,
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
  touchConversationAccessed(conv.id, req.user!.id);
  const messages = mergeActiveTurnMessage(conv.id, listUserMessages(conv.id, req.user!.id));
  const runtimeState = getEffectiveRuntimeState(conv.id, conv.containerStatus, conv.containerName);
  const forwards = listUserPortForwards(req.user!.id, conv.id);
  const artifacts = listConversationArtifacts(conv.id, req.user!.id).map((a) =>
    refreshArtifactFromWorkspace(a, req.user!.id)
  );
  const contextUsage = computeConversationContextUsage({
    conversationId: conv.id,
    userId: req.user!.id,
    userRole: req.user!.role,
  });
  res.json({
    conversation: { ...conv, isRunning: isConversationRunning(conv.id) },
    messages,
    runtimeState,
    forwards,
    artifacts,
    contextUsage,
  });
});

app.get('/api/context/preview', requireAuth, (req: AuthedRequest, res) => {
  const modelEntryId =
    typeof req.query.modelEntryId === 'string' ? req.query.modelEntryId : undefined;
  const projectId =
    typeof req.query.projectId === 'string' && req.query.projectId.trim()
      ? req.query.projectId.trim()
      : null;
  const rawMcp =
    typeof req.query.mcpServerIds === 'string' ? req.query.mcpServerIds.trim() : null;
  const mcpServerIds =
    rawMcp === '__default__' || rawMcp === null
      ? undefined
      : rawMcp === ''
        ? []
        : rawMcp.split(',').filter(Boolean);
  const usage = computeConversationContextUsage({
    userId: req.user!.id,
    userRole: req.user!.role,
    modelEntryId,
    projectId,
    mcpServerIds,
  });
  res.json({ usage });
});

app.get('/api/conversations/:id/context', requireAuth, (req: AuthedRequest, res) => {
  const convId = String(req.params.id);
  const conv = getUserConversation(convId, req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  const usage = computeConversationContextUsage({
    conversationId: conv.id,
    userId: req.user!.id,
    userRole: req.user!.role,
  });
  res.json({ usage });
});

app.post('/api/conversations/:id/compact', requireAuth, async (req: AuthedRequest, res) => {
  const convId = String(req.params.id);
  const conv = getUserConversation(convId, req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  if (isConversationRunning(conv.id)) {
    res.status(409).json({ error: 'Cannot compact context while a response is streaming.' });
    return;
  }
  const result = await compactConversationContext({
    conversationId: conv.id,
    userId: req.user!.id,
    userRole: req.user!.role,
    resetSession: (id, uid) => acpManager.resetConversationSession(id, uid),
    broadcast,
    force: true,
  });
  if (!result) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  res.json(result);
});

app.patch('/api/conversations/:id', requireAuth, async (req: AuthedRequest, res) => {
  const convId = String(req.params.id);
  let nextModelId: string | undefined;
  if (typeof req.body?.modelEntryId === 'string') {
    const resolved = resolveModelOrAgentForUser(
      req.body.modelEntryId,
      req.user!.id,
      req.user!.role
    );
    if (!resolved) {
      res.status(403).json({ error: 'Selected model is not accessible to your account.' });
      return;
    }
    nextModelId = req.body.modelEntryId.trim();
  }
  let nextProjectId: string | null | undefined;
  if (req.body?.projectId !== undefined) {
    if (req.body.projectId === null || req.body.projectId === '') {
      nextProjectId = null;
    } else if (typeof req.body.projectId === 'string') {
      const project = getUserProject(req.body.projectId.trim(), req.user!.id);
      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      nextProjectId = project.id;
    }
  }
  let nextMcpServerIds: string[] | null | undefined;
  if (req.body?.mcpServerIds !== undefined) {
    if (req.body.mcpServerIds === null) {
      nextMcpServerIds = null;
    } else if (Array.isArray(req.body.mcpServerIds)) {
      nextMcpServerIds = Array.from(
        new Set(
          (req.body.mcpServerIds as unknown[])
            .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
            .map((x) => x.trim())
        )
      );
    }
  }
  const existingConv = getUserConversation(convId, req.user!.id);
  if (!existingConv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  const mcpChanged =
    nextMcpServerIds !== undefined &&
    JSON.stringify(existingConv.mcpServerIds ?? null) !== JSON.stringify(nextMcpServerIds ?? null);

  const resolvedPrev = resolveModelOrAgentForUser(
    existingConv.modelEntryId,
    req.user!.id,
    req.user!.role
  );
  const effectiveModelId = nextModelId ?? existingConv.modelEntryId;
  const resolvedEffective = resolveModelOrAgentForUser(
    effectiveModelId,
    req.user!.id,
    req.user!.role
  );
  const modelChanged = Boolean(nextModelId && nextModelId !== existingConv.modelEntryId);
  const providerOrAccountChanged = Boolean(
    modelChanged &&
      (resolvedPrev?.provider.id !== resolvedEffective?.provider.id ||
        resolvedPrev?.modelEntry.accountId !== resolvedEffective?.modelEntry.accountId ||
        resolvedPrev?.agent?.id !== resolvedEffective?.agent?.id)
  );
  let nextPermissionPolicy = normalizePermissionPolicy(req.body?.permissionPolicy) ?? undefined;
  if (nextPermissionPolicy !== undefined) {
    nextPermissionPolicy = clampPermissionPolicy(
      nextPermissionPolicy,
      resolvedEffective?.maxPermissionPolicy
    );
  } else if (nextModelId && resolvedEffective) {
    nextPermissionPolicy = clampPermissionPolicy(
      existingConv.permissionPolicy,
      resolvedEffective.maxPermissionPolicy
    );
  }

  const updated = updateConversation(convId, req.user!.id, {
    projectId: nextProjectId,
    title: typeof req.body?.title === 'string' ? req.body.title : undefined,
    modelEntryId: nextModelId,
    permissionPolicy: nextPermissionPolicy,
    thinkingLevel:
      req.body?.thinkingLevel !== undefined ? req.body.thinkingLevel : undefined,
    mcpServerIds: nextMcpServerIds,
    ...(mcpChanged || providerOrAccountChanged ? { acpSessionId: null } : {}),
    pinned: typeof req.body?.pinned === 'boolean' ? req.body.pinned : undefined,
    archived: typeof req.body?.archived === 'boolean' ? req.body.archived : undefined,
    unreadCount:
      typeof req.body?.unreadCount === 'number' && Number.isFinite(req.body.unreadCount)
        ? Math.max(0, Math.round(req.body.unreadCount))
        : undefined,
  });
  if (!updated) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  if (mcpChanged || modelChanged) {
    clearRuntimeContextUsage(convId);
  }
  if (providerOrAccountChanged || mcpChanged) {
    await acpManager.resetConversationSession(convId, req.user!.id);
  }
  if (nextPermissionPolicy !== undefined) {
    acpManager.updateSessionPermissionPolicy(convId, updated.permissionPolicy);
  }
  if (updated) {
    broadcast(updated.id, { type: 'conversation_updated', conversation: updated });
    const usage = computeConversationContextUsage({
      conversationId: updated.id,
      userId: req.user!.id,
      userRole: req.user!.role,
    });
    broadcast(updated.id, { type: 'context_usage', conversationId: updated.id, usage });
  }
  res.json({ conversation: updated });
});

app.put('/api/conversations/:id/share', requireAuth, (req: AuthedRequest, res) => {
  const convId = String(req.params.id);
  const rawMode = req.body?.mode;
  if (rawMode !== 'public' && rawMode !== 'registered' && rawMode !== 'off') {
    res.status(400).json({ error: 'mode must be "public", "registered", or "off"' });
    return;
  }
  const mode = rawMode as 'public' | 'registered' | 'off';
  const settings = getSiteSettings();
  const existing = getUserConversation(convId, req.user!.id);
  if (!existing) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }

  let expiresAt: number | null | undefined;
  if (req.body?.expiresAt !== undefined) {
    if (req.body.expiresAt === null || req.body.expiresAt === '') {
      expiresAt = null;
    } else {
      const parsed = Number(req.body.expiresAt);
      if (!Number.isFinite(parsed)) {
        res.status(400).json({ error: 'expiresAt must be a valid timestamp or null' });
        return;
      }
      if (mode !== 'off' && parsed <= Date.now()) {
        res.status(400).json({ error: 'Expiration date must be in the future.' });
        return;
      }
      expiresAt = Math.round(parsed);
    }
  }

  let oneTime: boolean | undefined;
  if (req.body?.oneTime !== undefined) {
    oneTime = Boolean(req.body.oneTime);
  }
  if (mode !== 'off') {
    const effectiveOneTime =
      oneTime !== undefined ? oneTime : mode === 'public' ? Boolean(existing.shareOneTime) : false;
    if (effectiveOneTime && mode !== 'public') {
      res.status(400).json({ error: 'One-time links must use public access.' });
      return;
    }
    if (oneTime === undefined && mode === 'registered') {
      oneTime = false;
    }
    if (!settings.chatSharingEnabled) {
      res.status(403).json({ error: 'Chat sharing is disabled by the administrator.' });
      return;
    }
    if (mode === 'public' && !settings.allowPublicChatSharing) {
      res
        .status(403)
        .json({ error: 'Public share links are disabled. Only registered users can be given access.' });
      return;
    }
  }
  const updated = setConversationShare(convId, req.user!.id, mode, {
    expiresAt,
    oneTime,
  });
  if (!updated) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  broadcast(updated.id, { type: 'conversation_updated', conversation: updated });
  res.json({ conversation: updated });
});

app.get('/api/user/shared-links', requireAuth, (req: AuthedRequest, res) => {
  const shares = listUserConversations(req.user!.id).filter(
    (conv) => Boolean(conv.shareMode && conv.shareToken)
  );
  res.json({ shares });
});

function sanitizeSharedMessage(message: ChatMessage): ChatMessage {
  return {
    id: message.id,
    conversationId: '',
    userId: '',
    role: message.role,
    content: message.content,
    thought: message.thought,
    blocks: message.blocks,
    toolCalls: message.toolCalls,
    plan: message.plan,
    modelEntryId: message.modelEntryId,
    modelDisplayName: message.modelDisplayName,
    createdAt: message.createdAt,
  };
}

app.get('/api/shared/:token', (req: AuthedRequest, res) => {
  const token = String(req.params.token || '').trim();
  res.setHeader('Cache-Control', 'no-store');
  if (!token || token.length > 128) {
    res.status(404).json({ error: 'Shared chat not found' });
    return;
  }
  const settings = getSiteSettings();
  if (!settings.chatSharingEnabled) {
    res.status(404).json({ error: 'Shared chat not found' });
    return;
  }
  const conv = getConversationByShareToken(token);
  if (!conv || !conv.shareMode) {
    res.status(404).json({ error: 'Shared chat not found' });
    return;
  }
  if (conv.shareExpiresAt && Date.now() >= conv.shareExpiresAt) {
    res.status(404).json({ error: 'Shared chat not found' });
    return;
  }
  if (conv.shareMode === 'public' && !settings.allowPublicChatSharing) {
    res.status(404).json({ error: 'Shared chat not found' });
    return;
  }
  const viewer = authenticateCookieHeader(req.headers.cookie);
  if (conv.shareMode === 'registered') {
    if (!viewer) {
      res.status(401).json({
        error: 'Sign in to view this shared chat.',
        requiresAuth: true,
      });
      return;
    }
  }
  // One-time links are intended for external recipients and cannot be opened
  // while signed in to an Ensemble account. Do not reveal that it is one-time.
  if (conv.shareOneTime && viewer) {
    res.status(404).json({ error: 'Shared chat not found' });
    return;
  }
  const owner = getUserById(conv.userId);
  if (!owner) {
    res.status(404).json({ error: 'Shared chat not found' });
    return;
  }
  if (conv.shareOneTime) {
    if (!consumeOneTimeShare(conv.id, token)) {
      res.status(404).json({ error: 'Shared chat not found' });
      return;
    }
    const updated = getUserConversation(conv.id, conv.userId);
    if (updated) {
      broadcast(updated.id, { type: 'conversation_updated', conversation: updated });
    }
  }
  const messages = listUserMessages(conv.id, conv.userId).map(sanitizeSharedMessage);
  res.json({
    token,
    mode: conv.shareMode,
    title: conv.title,
    owner: { username: owner.username },
    createdAt: conv.createdAt,
    updatedAt: conv.updatedAt,
    messages,
  });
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
  await browserManager.stop(conv.id).catch(() => {});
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
  if (conv.compactedBeforeAt && createdAt <= conv.compactedBeforeAt) {
    updateConversation(conv.id, req.user!.id, {
      compactionSummary: null,
      compactedBeforeAt: null,
    });
  }
  clearRuntimeContextUsage(conv.id);
  await acpManager.resetConversationSession(conv.id, req.user!.id);
  const usage = computeConversationContextUsage({
    conversationId: conv.id,
    userId: req.user!.id,
    userRole: req.user!.role,
  });
  broadcast(conv.id, { type: 'context_usage', conversationId: conv.id, usage });
  res.json({ ok: true, messages: listUserMessages(conv.id, req.user!.id) });
});

app.post(
  '/api/conversations/:id/messages/:messageId/edit',
  requireAuth,
  async (req: AuthedRequest, res) => {
    const convId = String(req.params.id);
    const messageId = String(req.params.messageId);
    const conv = getUserConversation(convId, req.user!.id);
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }

    ensureConversationBranchLinks(conv.id, req.user!.id);
    const target = getUserMessage(conv.id, req.user!.id, messageId);
    if (!target || target.role !== 'user') {
      res.status(404).json({ error: 'User message not found' });
      return;
    }

    const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
    const hasExplicitAttachments = Array.isArray(req.body?.attachments);
    const rawAttachments = hasExplicitAttachments ? req.body.attachments : target.attachments;
    const sanitizedAttachments = sanitizeSubmittedAttachments(
      req.user!.id,
      conv.id,
      rawAttachments
    );
    if (!content && (!sanitizedAttachments || sanitizedAttachments.length === 0)) {
      res.status(400).json({ error: 'Edited message must include text or at least one attachment.' });
      return;
    }

    const requestedModelId =
      typeof req.body?.modelEntryId === 'string' && req.body.modelEntryId.trim()
        ? req.body.modelEntryId.trim()
        : conv.modelEntryId;
    const resolved = resolveModelOrAgentForUser(requestedModelId, req.user!.id, req.user!.role);
    if (!resolved) {
      res.status(403).json({ error: 'Selected model is not accessible to your account.' });
      return;
    }

    const explicitPolicy = normalizePermissionPolicy(req.body?.permissionPolicy);
    const effectivePolicy = clampPermissionPolicy(
      explicitPolicy ?? conv.permissionPolicy,
      resolved.maxPermissionPolicy
    );
    const effectiveThinking =
      req.body?.thinkingLevel !== undefined ? req.body.thinkingLevel : conv.thinkingLevel ?? null;

    await promptQueue.stop(conv.id);
    promptQueue.clearConversation(conv.id);
    cancelApiTurn(conv.id);

    const parentMessageId = target.parentId ?? null;
    updateConversation(conv.id, req.user!.id, {
      modelEntryId: requestedModelId,
      permissionPolicy: effectivePolicy,
      thinkingLevel: effectiveThinking,
    });
    touchConversationAccessed(conv.id, req.user!.id);
    setConversationActiveLeaf(conv.id, req.user!.id, parentMessageId);
    clearRuntimeContextUsage(conv.id);
    await acpManager.resetConversationSession(conv.id, req.user!.id);

    const remainingMessages = listUserMessages(conv.id, req.user!.id);
    // Avoid flashing an empty "New chat" screen when replacing the root message;
    // the new turn's user + assistant messages are created right after submit().
    if (remainingMessages.length > 0) {
      broadcast(conv.id, {
        type: 'messages_replaced',
        conversationId: conv.id,
        messages: remainingMessages,
      });
    }
    const usage = computeConversationContextUsage({
      conversationId: conv.id,
      userId: req.user!.id,
      userRole: req.user!.role,
      modelEntryId: requestedModelId,
    });
    broadcast(conv.id, { type: 'context_usage', conversationId: conv.id, usage });

    const submission = await promptQueue.submit(
      {
        conversationId: conv.id,
        userId: req.user!.id,
        content,
        attachments: sanitizedAttachments,
        modelEntryId: requestedModelId,
        permissionPolicy: effectivePolicy,
        thinkingLevel: effectiveThinking,
        parentMessageId,
      },
      'steer'
    );

    const responseMessages = listUserMessages(conv.id, req.user!.id);
    res.json({
      ok: true,
      parentMessageId,
      action: submission.action,
      item: submission.item,
      messages: responseMessages.length > 0 ? responseMessages : remainingMessages,
    });
  }
);

app.post(
  '/api/conversations/:id/messages/:messageId/switch',
  requireAuth,
  async (req: AuthedRequest, res) => {
    const convId = String(req.params.id);
    const messageId = String(req.params.messageId);
    const conv = getUserConversation(convId, req.user!.id);
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    if (isConversationRunning(conv.id)) {
      res.status(409).json({ error: 'Cannot switch prompt versions while a response is streaming.' });
      return;
    }
    const messages = switchConversationMessageBranch(conv.id, req.user!.id, messageId);
    if (!messages) {
      res.status(404).json({ error: 'Message not found' });
      return;
    }
    clearRuntimeContextUsage(conv.id);
    await acpManager.resetConversationSession(conv.id, req.user!.id);
    broadcast(conv.id, {
      type: 'messages_replaced',
      conversationId: conv.id,
      messages,
    });
    const usage = computeConversationContextUsage({
      conversationId: conv.id,
      userId: req.user!.id,
      userRole: req.user!.role,
    });
    broadcast(conv.id, { type: 'context_usage', conversationId: conv.id, usage });
    res.json({ ok: true, messages, usage });
  }
);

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

  const portCheck = await validatePortExposable(conv.id, req.user!.id, port);
  if (!portCheck.allowed) {
    res.status(403).json({
      error: portCheck.reason || `Port ${port} is an internal port and cannot be exposed.`,
    });
    return;
  }

  let containerName = conv.containerName || '';
  if (!containerName && isDockerAvailable()) {
    const resolved = resolveModelOrAgentForUser(conv.modelEntryId, req.user!.id, req.user!.role);
    const provider = resolved?.provider ?? getProvider('ensemble-sandbox');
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
    const lowerMime = info.mimeType.toLowerCase();
    const isSafeImage = lowerMime.startsWith('image/') && !lowerMime.includes('svg');
    const isSafeMedia = lowerMime.startsWith('video/') || lowerMime.startsWith('audio/');
    const isPdf = lowerMime === 'application/pdf';
    const safeInlineMime = isSafeImage || isSafeMedia || isPdf;
    res.setHeader('Content-Type', info.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (wantsInline && isPdf) {
      res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
    } else {
      res.setHeader('Content-Security-Policy', 'sandbox');
    }
    if (wantsInline && safeInlineMime) {
      res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(info.name)}"`);
    } else {
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(info.name)}"`);
    }
    res.sendFile(info.hostPath, { dotfiles: 'allow' });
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
  '/api/conversations/:id/attachments',
  requireAuth,
  express.raw({ type: ['application/octet-stream', '*/*'], limit: '205mb' }),
  (req: AuthedRequest, res) => {
    const settings = getSiteSettings();
    if (!settings.fileUploadsEnabled) {
      res.status(403).json({ error: 'File uploads are disabled by administrator' });
      return;
    }
    const conv = getUserConversation(String(req.params.id), req.user!.id);
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found' });
      return;
    }
    const filename = typeof req.query.filename === 'string' ? req.query.filename : '';
    const mimeType = typeof req.query.mimeType === 'string' ? req.query.mimeType : '';
    const payload = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!filename.trim()) {
      res.status(400).json({ error: 'filename query parameter is required' });
      return;
    }
    try {
      const attachment = uploadConversationAttachment({
        userId: req.user!.id,
        conversationId: conv.id,
        filename,
        mimeType,
        data: payload,
        maxBytes: settings.maxUploadSizeMb * 1024 * 1024,
      });
      recordConversationContainerActivity(conv.id);
      res.status(201).json({ attachment });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Attachment upload failed' });
    }
  }
);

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

app.post('/api/conversations/:id/files/rename', requireAuth, (req: AuthedRequest, res) => {
  if (!getSiteSettings().workspaceExplorerEnabled) {
    res.status(403).json({ error: 'Workspace explorer is disabled by administrator' });
    return;
  }
  const conv = getUserConversation(String(req.params.id), req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  const fromPath = typeof req.body?.from === 'string' ? req.body.from : '';
  const toPath = typeof req.body?.to === 'string' ? req.body.to : '';
  if (!fromPath || !toPath) {
    res.status(400).json({ error: 'from and to paths are required' });
    return;
  }
  try {
    const entry = renameWorkspaceEntry(req.user!.id, conv.id, fromPath, toPath);
    res.json({ entry });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to rename entry' });
  }
});

app.get('/api/conversations/:id/files/search', requireAuth, (req: AuthedRequest, res) => {
  if (!getSiteSettings().workspaceExplorerEnabled) {
    res.status(403).json({ error: 'Workspace explorer is disabled by administrator' });
    return;
  }
  const conv = getUserConversation(String(req.params.id), req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  const includeHidden = req.query.hidden === '1' || req.query.hidden === 'true';
  try {
    const results = searchWorkspaceFiles(req.user!.id, conv.id, q, { includeHidden });
    res.json({ results });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to search workspace' });
  }
});

app.get('/api/conversations/:id/files/zip', requireAuth, (req: AuthedRequest, res) => {
  if (!getSiteSettings().workspaceExplorerEnabled) {
    res.status(403).json({ error: 'Workspace explorer is disabled by administrator' });
    return;
  }
  const conv = getUserConversation(String(req.params.id), req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  const dirPath = typeof req.query.path === 'string' ? req.query.path : '';
  const includeHidden = req.query.hidden !== '0' && req.query.hidden !== 'false';
  try {
    const { name, buffer } = buildWorkspaceZip(req.user!.id, conv.id, dirPath, includeHidden);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(name)}"`);
    res.send(buffer);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create ZIP archive' });
  }
});

app.get('/api/conversations/:id/git/status', requireAuth, (req: AuthedRequest, res) => {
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
    const status = getWorkspaceGitStatus(req.user!.id, conv.id);
    res.json(status);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to read git status' });
  }
});

app.get('/api/conversations/:id/git/diff', requireAuth, (req: AuthedRequest, res) => {
  if (!getSiteSettings().workspaceExplorerEnabled) {
    res.status(403).json({ error: 'Workspace explorer is disabled by administrator' });
    return;
  }
  const conv = getUserConversation(String(req.params.id), req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  const filePath = typeof req.query.path === 'string' ? req.query.path : '';
  const staged = req.query.staged === '1' || req.query.staged === 'true';
  try {
    const result = getWorkspaceGitDiff(req.user!.id, conv.id, filePath, staged);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to read git diff' });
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

// ---- User Agents ("Your Agents" scoped to ownerUserId) ----
app.get('/api/agents', requireAuth, (req: AuthedRequest, res) => {
  res.json({
    agents: listUserOwnedAgents(req.user!.id),
    customAgentsEnabled: getSiteSettings().customAgentsEnabled,
  });
});

app.post('/api/agents', requireAuth, (req: AuthedRequest, res) => {
  if (!getSiteSettings().customAgentsEnabled && req.user!.role !== 'admin') {
    res.status(403).json({ error: 'Custom agents are disabled by administrator.' });
    return;
  }
  const body = req.body ?? {};
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const baseModelId = typeof body.baseModelId === 'string' ? body.baseModelId.trim() : '';
  if (!name || !baseModelId) {
    res.status(400).json({ error: 'name and baseModelId are required' });
    return;
  }
  const baseModel = getModelEntry(baseModelId);
  const provider = baseModel ? getProvider(baseModel.providerId) : null;
  if (!canUserAccessModel(req.user!.role, baseModel, provider)) {
    res.status(403).json({ error: 'Selected base model is not accessible to your account.' });
    return;
  }
  const basePerms = resolveEffectivePermissionSettings({
    providerDefault: provider?.defaultPermissionPolicy ?? null,
    providerMax: provider?.maxPermissionPolicy ?? null,
    modelDefault: baseModel?.defaultPermissionPolicy ?? null,
    modelMax: baseModel?.maxPermissionPolicy ?? null,
  });
  const requestedDefPerm = normalizePermissionPolicy(body.defaultPermissionPolicy);
  const agent = upsertAgent({
    ownerUserId: req.user!.id,
    isGlobal: false,
    accessScope: 'all',
    name,
    description: typeof body.description === 'string' ? body.description : '',
    iconKey: body.iconKey || 'agent',
    baseModelId,
    systemPrompt: typeof body.systemPrompt === 'string' ? body.systemPrompt : '',
    temperature:
      typeof body.temperature === 'number' && Number.isFinite(body.temperature)
        ? body.temperature
        : null,
    defaultThinkingLevel: body.defaultThinkingLevel || null,
    defaultPermissionPolicy: requestedDefPerm
      ? clampPermissionPolicy(requestedDefPerm, basePerms.maxPermissionPolicy)
      : null,
    enabledTools: body.enabledTools,
    enabled: body.enabled !== false,
  });
  res.json({ agent });
});

app.put('/api/agents/:id', requireAuth, (req: AuthedRequest, res) => {
  const agentId = String(req.params.id);
  const existing = getAgentById(agentId);
  if (!existing || existing.isGlobal || existing.ownerUserId !== req.user!.id) {
    res.status(404).json({ error: 'Agent not found' });
    return;
  }
  const body = req.body ?? {};
  const nextBaseId = typeof body.baseModelId === 'string' ? body.baseModelId.trim() : existing.baseModelId;
  const baseModel = getModelEntry(nextBaseId);
  const provider = baseModel ? getProvider(baseModel.providerId) : null;
  if (!canUserAccessModel(req.user!.role, baseModel, provider)) {
    res.status(403).json({ error: 'Selected base model is not accessible to your account.' });
    return;
  }
  const basePerms = resolveEffectivePermissionSettings({
    providerDefault: provider?.defaultPermissionPolicy ?? null,
    providerMax: provider?.maxPermissionPolicy ?? null,
    modelDefault: baseModel?.defaultPermissionPolicy ?? null,
    modelMax: baseModel?.maxPermissionPolicy ?? null,
  });
  let nextDefPerm = existing.defaultPermissionPolicy ?? null;
  if (body.defaultPermissionPolicy !== undefined) {
    const norm = normalizePermissionPolicy(body.defaultPermissionPolicy);
    nextDefPerm = norm ? clampPermissionPolicy(norm, basePerms.maxPermissionPolicy) : null;
  }
  const agent = upsertAgent({
    id: existing.id,
    ownerUserId: req.user!.id,
    isGlobal: false,
    accessScope: 'all',
    name: typeof body.name === 'string' ? body.name.trim() || existing.name : existing.name,
    description: typeof body.description === 'string' ? body.description : existing.description,
    iconKey: body.iconKey ?? existing.iconKey,
    baseModelId: nextBaseId,
    systemPrompt: typeof body.systemPrompt === 'string' ? body.systemPrompt : existing.systemPrompt,
    temperature:
      body.temperature !== undefined
        ? typeof body.temperature === 'number' && Number.isFinite(body.temperature)
          ? body.temperature
          : null
        : existing.temperature,
    defaultThinkingLevel:
      body.defaultThinkingLevel !== undefined
        ? body.defaultThinkingLevel
        : existing.defaultThinkingLevel,
    defaultPermissionPolicy: nextDefPerm,
    enabledTools: body.enabledTools ?? existing.enabledTools,
    enabled: body.enabled !== undefined ? Boolean(body.enabled) : existing.enabled,
  });
  res.json({ agent });
});

app.delete('/api/agents/:id', requireAuth, (req: AuthedRequest, res) => {
  const existing = getAgentById(String(req.params.id));
  if (!existing || existing.isGlobal || existing.ownerUserId !== req.user!.id) {
    res.status(404).json({ error: 'Agent not found' });
    return;
  }
  res.json({ ok: deleteAgent(existing.id) });
});

app.post(
  '/api/agents/:id/files',
  requireAuth,
  express.raw({ type: ['application/octet-stream', '*/*'], limit: '205mb' }),
  (req: AuthedRequest, res) => {
    const existing = getAgentById(String(req.params.id));
    if (!existing || existing.isGlobal || existing.ownerUserId !== req.user!.id) {
      res.status(404).json({ error: 'Agent not found' });
      return;
    }
    const maxBytes = getSiteSettings().maxUploadSizeMb * 1024 * 1024;
    const payload = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (payload.length > maxBytes) {
      res.status(413).json({ error: `File exceeds maximum upload limit (${getSiteSettings().maxUploadSizeMb} MB)` });
      return;
    }
    const filename = typeof req.query.filename === 'string' ? req.query.filename : 'file.txt';
    try {
      const file = saveAgentFile({
        agentId: existing.id,
        filename,
        mimeType: detectMimeType(filename),
        data: payload,
      });
      res.json({ file });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to upload agent file' });
    }
  }
);

app.delete('/api/agents/:id/files/:fileId', requireAuth, (req: AuthedRequest, res) => {
  const existing = getAgentById(String(req.params.id));
  if (!existing || existing.isGlobal || existing.ownerUserId !== req.user!.id) {
    res.status(404).json({ error: 'Agent not found' });
    return;
  }
  res.json({ ok: deleteAgentFile(String(req.params.fileId), existing.id) });
});

// ---- User Custom Prompts (personal to req.user.id + optionally server-wide admin prompts) ----
app.get('/api/prompts', requireAuth, (req: AuthedRequest, res) => {
  res.json({
    prompts: listUserPrompts(req.user!.id, req.user!.role),
    customPromptsEnabled: getSiteSettings().customPromptsEnabled,
  });
});

app.post('/api/prompts', requireAuth, (req: AuthedRequest, res) => {
  if (!getSiteSettings().customPromptsEnabled && req.user!.role !== 'admin') {
    res.status(403).json({ error: 'Custom prompts are disabled by administrator.' });
    return;
  }
  const body = req.body ?? {};
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const content = typeof body.content === 'string' ? body.content : '';
  if (!name || !content.trim()) {
    res.status(400).json({ error: 'name and content are required' });
    return;
  }
  if (typeof body.id === 'string' && body.id.trim()) {
    const existing = getCustomPromptById(body.id.trim());
    if (!existing || existing.isGlobal || existing.ownerUserId !== req.user!.id) {
      res.status(404).json({ error: 'Prompt not found' });
      return;
    }
  }
  const prompt = upsertCustomPrompt({
    id: typeof body.id === 'string' ? body.id : undefined,
    ownerUserId: req.user!.id,
    isGlobal: false,
    accessScope: 'all',
    name,
    slug: typeof body.slug === 'string' ? body.slug : undefined,
    description: typeof body.description === 'string' ? body.description : '',
    content,
    enabled: body.enabled !== false,
  });
  res.json({ prompt });
});

app.delete('/api/prompts/:id', requireAuth, (req: AuthedRequest, res) => {
  const existing = getCustomPromptById(String(req.params.id));
  if (!existing || existing.isGlobal || existing.ownerUserId !== req.user!.id) {
    res.status(404).json({ error: 'Prompt not found' });
    return;
  }
  res.json({ ok: deleteCustomPrompt(existing.id) });
});

// ---- User Skills (personal to req.user.id + optionally server-wide admin skills) ----
app.get('/api/skills', requireAuth, (req: AuthedRequest, res) => {
  res.json({
    skills: listUserSkills(req.user!.id, req.user!.role),
    customSkillsEnabled: getSiteSettings().customSkillsEnabled,
  });
});

app.post('/api/skills', requireAuth, (req: AuthedRequest, res) => {
  if (!getSiteSettings().customSkillsEnabled && req.user!.role !== 'admin') {
    res.status(403).json({ error: 'Custom skills are disabled by administrator.' });
    return;
  }
  const body = req.body ?? {};
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const instructions = typeof body.instructions === 'string' ? body.instructions : '';
  if (!name || !instructions.trim()) {
    res.status(400).json({ error: 'name and instructions are required' });
    return;
  }
  if (typeof body.id === 'string' && body.id.trim()) {
    const existing = getSkillById(body.id.trim());
    if (!existing || existing.isGlobal || existing.ownerUserId !== req.user!.id) {
      res.status(404).json({ error: 'Skill not found' });
      return;
    }
  }
  const skill = upsertSkill({
    id: typeof body.id === 'string' ? body.id : undefined,
    ownerUserId: req.user!.id,
    isGlobal: false,
    accessScope: 'all',
    name,
    slug: typeof body.slug === 'string' ? body.slug : undefined,
    description: typeof body.description === 'string' ? body.description : '',
    instructions,
    enabled: body.enabled !== false,
  });
  res.json({ skill });
});

app.put('/api/skills/:id/toggle', requireAuth, (req: AuthedRequest, res) => {
  const skill = getSkillById(String(req.params.id));
  if (
    !skill ||
    (!skill.isGlobal && skill.ownerUserId !== req.user!.id) ||
    (skill.isGlobal && (!skill.enabled || skill.accessScope === 'hidden' || (skill.accessScope === 'admin_only' && req.user!.role !== 'admin')))
  ) {
    res.status(404).json({ error: 'Skill not found' });
    return;
  }
  setUserSkillEnabled(req.user!.id, skill.id, Boolean(req.body?.enabled));
  res.json({ ok: true, skills: listUserSkills(req.user!.id, req.user!.role) });
});

app.delete('/api/skills/:id', requireAuth, (req: AuthedRequest, res) => {
  const existing = getSkillById(String(req.params.id));
  if (!existing || existing.isGlobal || existing.ownerUserId !== req.user!.id) {
    res.status(404).json({ error: 'Skill not found' });
    return;
  }
  res.json({ ok: deleteSkill(existing.id) });
});

// ---- User Projects / Folders (strictly scoped by req.user.id) ----
app.get('/api/projects', requireAuth, (req: AuthedRequest, res) => {
  res.json({
    projects: listUserProjects(req.user!.id),
    projectsEnabled: getSiteSettings().projectsEnabled,
  });
});

app.post('/api/projects', requireAuth, (req: AuthedRequest, res) => {
  if (!getSiteSettings().projectsEnabled && req.user!.role !== 'admin') {
    res.status(403).json({ error: 'Projects are disabled by administrator.' });
    return;
  }
  const body = req.body ?? {};
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) {
    res.status(400).json({ error: 'name is required' });
    return;
  }
  try {
    const project = upsertProject({
      id: typeof body.id === 'string' ? body.id : undefined,
      userId: req.user!.id,
      name,
      description: typeof body.description === 'string' ? body.description : '',
      instructions: typeof body.instructions === 'string' ? body.instructions : '',
    });
    res.json({ project });
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Project not found' });
  }
});

app.delete('/api/projects/:id', requireAuth, (req: AuthedRequest, res) => {
  const deleteChats = req.query.deleteChats === '1';
  const ok = deleteUserProject(String(req.params.id), req.user!.id, deleteChats);
  if (!ok) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  res.json({ ok: true });
});

app.get('/api/projects/:id/files', requireAuth, (req: AuthedRequest, res) => {
  const project = getUserProject(String(req.params.id), req.user!.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  try {
    const dirPath = typeof req.query.path === 'string' ? req.query.path : '';
    res.json(listProjectDirectory(req.user!.id, project.id, dirPath));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to list files' });
  }
});

app.get('/api/projects/:id/files/content', requireAuth, (req: AuthedRequest, res) => {
  const project = getUserProject(String(req.params.id), req.user!.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  try {
    const filePath = typeof req.query.path === 'string' ? req.query.path : '';
    res.json(readProjectFileContent(req.user!.id, project.id, filePath));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to read file' });
  }
});

app.get('/api/projects/:id/files/download', requireAuth, (req: AuthedRequest, res) => {
  const project = getUserProject(String(req.params.id), req.user!.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  try {
    const filePath = typeof req.query.path === 'string' ? req.query.path : '';
    const info = resolveProjectDownloadFile(req.user!.id, project.id, filePath);
    const wantsInline = req.query.inline === '1';
    const lowerMime = info.mimeType.toLowerCase();
    const isSafeImage = lowerMime.startsWith('image/') && !lowerMime.includes('svg');
    const isSafeMedia = lowerMime.startsWith('video/') || lowerMime.startsWith('audio/');
    const isPdf = lowerMime === 'application/pdf';
    const safeInlineMime = isSafeImage || isSafeMedia || isPdf;
    res.setHeader('Content-Type', info.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (wantsInline && isPdf) {
      res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
    } else {
      res.setHeader('Content-Security-Policy', 'sandbox');
    }
    if (wantsInline && safeInlineMime) {
      res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(info.name)}"`);
    } else {
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(info.name)}"`);
    }
    res.sendFile(info.hostPath, { dotfiles: 'allow' });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to download file' });
  }
});

app.put('/api/projects/:id/files/content', requireAuth, (req: AuthedRequest, res) => {
  const project = getUserProject(String(req.params.id), req.user!.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const filePath = typeof req.body?.path === 'string' ? req.body.path : '';
  const content = typeof req.body?.content === 'string' ? req.body.content : null;
  if (!filePath || content === null) {
    res.status(400).json({ error: 'path and string content are required' });
    return;
  }
  try {
    const entry = writeProjectTextFile(req.user!.id, project.id, filePath, content);
    res.json({ entry });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save file' });
  }
});

app.post('/api/projects/:id/files/mkdir', requireAuth, (req: AuthedRequest, res) => {
  const project = getUserProject(String(req.params.id), req.user!.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const dirPath = typeof req.body?.path === 'string' ? req.body.path : '';
  try {
    const entry = createProjectDirectory(req.user!.id, project.id, dirPath);
    res.json({ entry });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create folder' });
  }
});

app.post(
  '/api/projects/:id/files/upload',
  requireAuth,
  express.raw({ type: ['application/octet-stream', '*/*'], limit: '205mb' }),
  (req: AuthedRequest, res) => {
    const settings = getSiteSettings();
    const project = getUserProject(String(req.params.id), req.user!.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const targetDir = typeof req.query.dir === 'string' ? req.query.dir : '';
    const filename = typeof req.query.filename === 'string' ? req.query.filename : '';
    const payload = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    try {
      const entry = writeProjectUploadedFile(
        req.user!.id,
        project.id,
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

app.delete('/api/projects/:id/files', requireAuth, (req: AuthedRequest, res) => {
  const project = getUserProject(String(req.params.id), req.user!.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  try {
    const filePath = typeof req.query.path === 'string' ? req.query.path : '';
    res.json(deleteProjectEntry(req.user!.id, project.id, filePath));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to delete entry' });
  }
});

// ---- User Custom MCP Servers, Marketplace, Credentials & OAuth ----
app.get('/api/mcp/servers', requireAuth, (req: AuthedRequest, res) => {
  const settings = getSiteSettings();
  res.json({
    servers: listUserMcpServers(req.user!.id, req.user!.role),
    marketplace: listMarketplaceMcpServers(req.user!.id, req.user!.role),
    customMcpEnabled: settings.customMcpEnabled,
    mcpMarketplaceEnabled: settings.mcpMarketplaceEnabled,
    userCustomMcpEnabled: settings.userCustomMcpEnabled,
    allowUserInternalMcpUrls: settings.allowUserInternalMcpUrls,
    contextIndicatorEnabled: settings.contextIndicatorEnabled,
    defaultContextWindowTokens: settings.defaultContextWindowTokens,
    autoCompactEnabled: settings.autoCompactEnabled,
    autoCompactThresholdPercent: settings.autoCompactThresholdPercent,
    voiceInputEnabled: settings.voiceInputEnabled,
    ttsEnabled: settings.ttsEnabled,
    sttMode: settings.sttMode,
    ttsMode: settings.ttsMode,
    liveVoiceEnabled: settings.liveVoiceEnabled,
    liveVoiceCameraEnabled: settings.liveVoiceCameraEnabled,
    draftsEnabled: settings.draftsEnabled,
    fileUploadsEnabled: settings.fileUploadsEnabled,
    chatSharingEnabled: settings.chatSharingEnabled,
    allowPublicChatSharing: settings.allowPublicChatSharing,
    chatCollaborationEnabled: settings.chatCollaborationEnabled,
    notificationsEnabled: settings.notificationsEnabled,
  });
});

app.post('/api/mcp/marketplace/:id/install', requireAuth, (req: AuthedRequest, res) => {
  const settings = getSiteSettings();
  if (!settings.customMcpEnabled || !settings.mcpMarketplaceEnabled) {
    res.status(403).json({ error: 'MCP Marketplace is disabled by administrator.' });
    return;
  }
  const serverId = String(req.params.id);
  const server = getMcpServer(serverId, false);
  if (
    !server ||
    server.ownerUserId ||
    server.publishedToMarketplace === false ||
    !canUserAccessMcpServer(req.user!.role, server, req.user!.id)
  ) {
    res.status(404).json({ error: 'Marketplace MCP server not found' });
    return;
  }
  installMarketplaceMcpServer(req.user!.id, server.id);
  res.json({
    ok: true,
    servers: listUserMcpServers(req.user!.id, req.user!.role),
    marketplace: listMarketplaceMcpServers(req.user!.id, req.user!.role),
  });
});

app.delete('/api/mcp/marketplace/:id/install', requireAuth, (req: AuthedRequest, res) => {
  const serverId = String(req.params.id);
  uninstallMarketplaceMcpServer(req.user!.id, serverId);
  res.json({
    ok: true,
    servers: listUserMcpServers(req.user!.id, req.user!.role),
    marketplace: listMarketplaceMcpServers(req.user!.id, req.user!.role),
  });
});

app.post('/api/mcp/personal', requireAuth, (req: AuthedRequest, res) => {
  const settings = getSiteSettings();
  if ((!settings.customMcpEnabled || !settings.userCustomMcpEnabled) && req.user!.role !== 'admin') {
    res.status(403).json({ error: 'Personal MCP servers are disabled by administrator.' });
    return;
  }
  const body = req.body ?? {};
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const url = typeof body.url === 'string' ? body.url.trim() : '';
  const transport = body.transport === 'sse' ? 'sse' : 'http';
  if (!name || !url) {
    res.status(400).json({ error: 'name and remote HTTP/SSE url are required' });
    return;
  }
  const allowInternal = req.user!.role === 'admin' || settings.allowUserInternalMcpUrls;
  const urlValid = allowInternal ? isSafeOutboundUrl(url) : isSafeUserMcpUrl(url);
  if (!urlValid) {
    res.status(400).json({
      error: allowInternal
        ? 'URL must be a valid http:// or https:// MCP endpoint (cloud metadata and self-loopback ports are blocked).'
        : 'URL must be a public http:// or https:// endpoint (localhost and private LAN addresses are blocked unless enabled by an administrator).',
    });
    return;
  }
  if (typeof body.id === 'string' && body.id.trim()) {
    const existing = getMcpServer(body.id.trim(), false);
    if (!existing || existing.ownerUserId !== req.user!.id) {
      res.status(404).json({ error: 'Personal MCP server not found' });
      return;
    }
  }
  const bearerToken = typeof body.bearerToken === 'string' ? body.bearerToken.trim() : '';
  const hasBearer = bearerToken.length > 0;
  const server = upsertMcpServer({
    id: typeof body.id === 'string' ? body.id : undefined,
    ownerUserId: req.user!.id,
    publishedToMarketplace: false,
    name,
    description: typeof body.description === 'string' ? body.description.trim() : '',
    transport,
    url,
    headers:
      body.headers && typeof body.headers === 'object' ? (body.headers as Record<string, string>) : {},
    authMode: hasBearer ? 'pre_authenticated' : 'none',
    sharedSecret: hasBearer ? { bearerToken } : body.clearSecret ? null : undefined,
    accessScope: 'all',
    enabled: body.enabled !== false,
    defaultEnabled: true,
  });
  res.json({
    server,
    servers: listUserMcpServers(req.user!.id, req.user!.role),
  });
});

app.post('/api/mcp/personal/:id/test', requireAuth, async (req: AuthedRequest, res) => {
  const existing = getMcpServer(String(req.params.id), false);
  if (!existing || existing.ownerUserId !== req.user!.id) {
    res.status(404).json({ error: 'Personal MCP server not found' });
    return;
  }
  const result = await probeMcpServer(existing.id, req.user!.id);
  res.json({
    ...result,
    servers: listUserMcpServers(req.user!.id, req.user!.role),
  });
});

app.delete('/api/mcp/personal/:id', requireAuth, (req: AuthedRequest, res) => {
  const existing = getMcpServer(String(req.params.id), false);
  if (!existing || existing.ownerUserId !== req.user!.id) {
    res.status(404).json({ error: 'Personal MCP server not found' });
    return;
  }
  res.json({
    ok: deleteMcpServer(existing.id),
    servers: listUserMcpServers(req.user!.id, req.user!.role),
  });
});

app.put('/api/mcp/servers/:id/toggle', requireAuth, (req: AuthedRequest, res) => {
  const serverId = String(req.params.id);
  const server = getMcpServer(serverId, false);
  if (
    !canUserAccessMcpServer(req.user!.role, server, req.user!.id) ||
    (!server!.ownerUserId && !isUserMcpInstalled(req.user!.id, server!.id))
  ) {
    res.status(404).json({ error: 'MCP server not found' });
    return;
  }
  const enabled = Boolean(req.body?.enabled);
  upsertUserMcpCredential({
    userId: req.user!.id,
    serverId,
    disabled: !enabled,
  });
  res.json({ ok: true, servers: listUserMcpServers(req.user!.id, req.user!.role) });
});

app.post('/api/mcp/servers/:id/credentials', requireAuth, (req: AuthedRequest, res) => {
  const serverId = String(req.params.id);
  const server = getMcpServer(serverId, false);
  if (
    !canUserAccessMcpServer(req.user!.role, server, req.user!.id) ||
    (!server!.ownerUserId && !isUserMcpInstalled(req.user!.id, server!.id))
  ) {
    res.status(404).json({ error: 'MCP server not found' });
    return;
  }
  if (server!.authMode !== 'user_credentials') {
    res.status(400).json({ error: 'This MCP server does not use per-user credential setup.' });
    return;
  }
  const values =
    req.body?.values && typeof req.body.values === 'object'
      ? Object.fromEntries(
          Object.entries(req.body.values as Record<string, unknown>)
            .filter(([, v]) => typeof v === 'string' && v.trim().length > 0)
            .map(([k, v]) => [k, String(v).trim()])
        )
      : {};
  if (Object.keys(values).length === 0) {
    res.status(400).json({ error: 'At least one credential value is required.' });
    return;
  }
  const label =
    typeof req.body?.accountLabel === 'string' && req.body.accountLabel.trim()
      ? req.body.accountLabel.trim()
      : 'Configured';
  upsertUserMcpCredential({
    userId: req.user!.id,
    serverId,
    creds: { values, accountLabel: label },
    status: 'connected',
    accountLabel: label,
    disabled: false,
  });
  res.json({ ok: true, servers: listUserMcpServers(req.user!.id, req.user!.role) });
});

app.delete('/api/mcp/servers/:id/credentials', requireAuth, (req: AuthedRequest, res) => {
  const serverId = String(req.params.id);
  deleteUserMcpCredential(req.user!.id, serverId);
  res.json({ ok: true, servers: listUserMcpServers(req.user!.id, req.user!.role) });
});

app.post('/api/mcp/servers/:id/oauth/start', requireAuth, async (req: AuthedRequest, res) => {
  const serverId = String(req.params.id);
  const settings = getSiteSettings();
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host || `127.0.0.1:${PORT}`;
  const fallbackOrigin = `${Array.isArray(proto) ? proto[0] : String(proto).split(',')[0].trim()}://${Array.isArray(host) ? host[0] : host}`;
  const publicOrigin = (settings.publicBaseUrl || fallbackOrigin).replace(/\/+$/, '');
  try {
    const flow = await startMcpOAuthFlow({
      serverId,
      userId: req.user!.id,
      userRole: req.user!.role,
      publicOrigin,
    });
    res.json({ flow });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to start OAuth sign-in' });
  }
});

app.get('/api/mcp/oauth/flows/:flowId', requireAuth, (req: AuthedRequest, res) => {
  const flow = getMcpOAuthFlowForUser(String(req.params.flowId), req.user!.id);
  if (!flow) {
    res.status(404).json({ error: 'OAuth flow not found or expired' });
    return;
  }
  res.json({ flow });
});

app.post('/api/mcp/oauth/flows/:flowId/complete', requireAuth, async (req: AuthedRequest, res) => {
  try {
    const flow = await completeMcpOAuthFlow({
      flowId: String(req.params.flowId),
      code: typeof req.body?.code === 'string' ? req.body.code : undefined,
      callbackUrl: typeof req.body?.callbackUrl === 'string' ? req.body.callbackUrl : undefined,
      expectedUserId: req.user!.id,
    });
    res.json({ flow, servers: listUserMcpServers(req.user!.id, req.user!.role) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to complete OAuth sign-in' });
  }
});

app.get('/api/mcp/oauth/callback', async (req: AuthedRequest, res) => {
  const user = authenticateCookieHeader(req.headers.cookie);
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const errorParam = typeof req.query.error === 'string' ? req.query.error : '';

  if (!user) {
    res.status(401).type('html').send(`<!doctype html><html><body style="font-family:system-ui;background:#0f1115;color:#e5e7eb;display:grid;place-items:center;min-height:100vh;padding:24px"><div style="max-width:460px;border:1px solid #27272a;border-radius:16px;padding:24px;background:#18181b"><h2 style="margin:0 0 8px">Session Check Required</h2><p style="color:#a1a1aa;font-size:14px">Copy this browser address URL and paste it into the Ensemble MCP OAuth dialog to complete connection safely.</p></div></body></html>`);
    return;
  }

  try {
    const flow = await completeMcpOAuthFlow({
      state,
      code,
      errorParam,
      expectedUserId: user.id,
    });
    res.type('html').send(`<!doctype html><html><body style="font-family:system-ui;background:#0f1115;color:#e5e7eb;display:grid;place-items:center;min-height:100vh;padding:24px"><div style="max-width:460px;border:1px solid #27272a;border-radius:16px;padding:24px;background:#18181b"><h2 style="margin:0 0 8px;color:#34d399">Connected to ${flow.serverName.replace(/[<>&"]/g, '')}</h2><p style="color:#a1a1aa;font-size:14px">You can close this tab and return to Ensemble.</p><script>setTimeout(()=>window.close(),1200)</script></div></body></html>`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'OAuth error';
    res.status(400).type('html').send(`<!doctype html><html><body style="font-family:system-ui;background:#0f1115;color:#e5e7eb;display:grid;place-items:center;min-height:100vh;padding:24px"><div style="max-width:460px;border:1px solid #7f1d1d;border-radius:16px;padding:24px;background:#18181b"><h2 style="margin:0 0 8px;color:#fb7185">OAuth Sign-In Failed</h2><p style="color:#fca5a5;font-size:14px">${msg.replace(/[<>&"]/g, '')}</p></div></body></html>`);
  }
});

// ---- Admin Panel Endpoints ----
function validateAdminSettingsPatch(body: unknown): string | null {
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const rec = body as Record<string, unknown>;
    if (
      Object.prototype.hasOwnProperty.call(rec, 'allowAntigravityAppArmorUnconfined') &&
      typeof rec.allowAntigravityAppArmorUnconfined !== 'boolean'
    ) {
      return 'allowAntigravityAppArmorUnconfined must be a boolean';
    }
    if (
      Object.prototype.hasOwnProperty.call(rec, 'webSearchAllowPrivateUrls') &&
      typeof rec.webSearchAllowPrivateUrls !== 'boolean'
    ) {
      return 'webSearchAllowPrivateUrls must be a boolean';
    }
    if (
      Object.prototype.hasOwnProperty.call(rec, 'webSearchEnabled') &&
      typeof rec.webSearchEnabled !== 'boolean'
    ) {
      return 'webSearchEnabled must be a boolean';
    }
    if (
      Object.prototype.hasOwnProperty.call(rec, 'webSearchJinaFallbackEnabled') &&
      typeof rec.webSearchJinaFallbackEnabled !== 'boolean'
    ) {
      return 'webSearchJinaFallbackEnabled must be a boolean';
    }
    if (
      Object.prototype.hasOwnProperty.call(rec, 'browserEnabled') &&
      typeof rec.browserEnabled !== 'boolean'
    ) {
      return 'browserEnabled must be a boolean';
    }
    if (
      Object.prototype.hasOwnProperty.call(rec, 'browserAllowUnsafeCode') &&
      typeof rec.browserAllowUnsafeCode !== 'boolean'
    ) {
      return 'browserAllowUnsafeCode must be a boolean';
    }
    if (
      Object.prototype.hasOwnProperty.call(rec, 'browserAllowPrivateUrls') &&
      typeof rec.browserAllowPrivateUrls !== 'boolean'
    ) {
      return 'browserAllowPrivateUrls must be a boolean';
    }
  }
  return null;
}

async function applyAdminSettingsUpdate(req: AuthedRequest, res: Response): Promise<void> {
  const body = req.body ?? {};
  const validationError = validateAdminSettingsPatch(body);
  if (validationError) {
    res.status(400).json({ error: validationError });
    return;
  }
  const updated = updateSiteSettings(body);
  let enforcement: AntigravityAppArmorEnforcementResult | undefined;
  if (updated.allowAntigravityAppArmorUnconfined === false) {
    try {
      enforcement = await acpManager.enforceAntigravityAppArmorContainers();
      if (enforcement.failed.length > 0) {
        console.warn(
          '[admin] Antigravity AppArmor enforcement partial failure:',
          JSON.stringify({ settingsSaved: true, ...enforcement })
        );
      }
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      enforcement = { removed: [], failed: [{ target: 'enforcement', error }] };
      console.warn(
        '[admin] Antigravity AppArmor enforcement failed:',
        JSON.stringify({ settingsSaved: true, ...enforcement })
      );
    }
  }
  res.json({ settings: updated, ...(enforcement ? { enforcement } : {}) });
}

app.get('/api/admin/settings', requireAuth, requireAdmin, (_req, res) => {
  res.json({ settings: getSiteSettings() });
});

app.patch('/api/admin/settings', requireAuth, requireAdmin, (req, res) => {
  void applyAdminSettingsUpdate(req, res);
});

app.put('/api/admin/settings', requireAuth, requireAdmin, (req, res) => {
  void applyAdminSettingsUpdate(req, res);
});

app.get('/api/admin/devices', requireAuth, requireAdmin, (_req, res) => {
  const userDevices = listAllOnlineDevicesForAdmin().map(({ userId, devices }) => {
    const user = getUserById(userId);
    return {
      userId,
      username: user?.username ?? userId,
      email: user?.email ?? '',
      devices,
    };
  });
  res.json({
    settings: getDeviceControlSettings(),
    userDevices,
  });
});

app.put('/api/admin/devices/settings', requireAuth, requireAdmin, (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const patch: Partial<SiteSettings> = {};
  if (typeof body.enabled === 'boolean') patch.deviceControlEnabled = body.enabled;
  if (typeof body.deviceControlEnabled === 'boolean') {
    patch.deviceControlEnabled = body.deviceControlEnabled;
  }
  if (body.toolTimeoutMs !== undefined) patch.deviceToolTimeoutMs = Number(body.toolTimeoutMs);
  if (body.deviceToolTimeoutMs !== undefined) {
    patch.deviceToolTimeoutMs = Number(body.deviceToolTimeoutMs);
  }
  if (body.allowedTools !== undefined) {
    patch.deviceAllowedTools = Array.isArray(body.allowedTools) ? body.allowedTools : null;
  }
  if (body.deviceAllowedTools !== undefined) {
    patch.deviceAllowedTools = Array.isArray(body.deviceAllowedTools)
      ? body.deviceAllowedTools
      : null;
  }

  const transferPatch: {
    maxTransferUploadBytes?: number;
    maxTransferDownloadBytes?: number;
  } = {};
  for (const field of ['maxTransferUploadBytes', 'maxTransferDownloadBytes'] as const) {
    if (body[field] === undefined) continue;
    const rawVal = Number(body[field]);
    if (
      !Number.isFinite(rawVal) ||
      !Number.isInteger(rawVal) ||
      rawVal < MIN_DEVICE_TRANSFER_BYTES ||
      rawVal > MAX_DEVICE_TRANSFER_BYTES
    ) {
      res.status(400).json({
        error: `${field} must be an integer between ${MIN_DEVICE_TRANSFER_BYTES} (1 MB) and ${MAX_DEVICE_TRANSFER_BYTES} (2048 MB).`,
      });
      return;
    }
    transferPatch[field] = rawVal;
  }

  const updated = Object.keys(patch).length > 0 ? updateSiteSettings(patch) : getSiteSettings();
  if (Object.keys(transferPatch).length > 0) {
    updateDeviceTransferLimits(transferPatch);
  }
  res.json({
    settings: getDeviceControlSettings(),
    siteSettings: updated,
  });
});

app.post('/api/admin/live-voice/test', requireAuth, requireAdmin, async (_req, res) => {
  try {
    const result = await testLiveVoiceConnection();
    res.json(result);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Live Voice connection failed',
    });
  }
});

app.post('/api/admin/web-search/test', requireAuth, requireAdmin, async (req: AuthedRequest, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const mode = body.mode === 'scrape' ? 'scrape' : 'search';
    if (mode === 'scrape') {
      const url = typeof body.url === 'string' ? body.url.trim() : '';
      if (!url) {
        res.status(400).json({ error: 'url is required for scrape test.' });
        return;
      }
      const provider = typeof body.provider === 'string' ? body.provider.trim() : 'auto';
      const maxChars = body.maxChars === undefined ? 2000 : Number(body.maxChars);
      const result = await executeWebScrapeTool({
        userId: req.user!.id,
        args: { url, provider, maxChars },
      });
      res.json({ ok: true, mode: 'scrape', result });
      return;
    }

    const query = typeof body.query === 'string' ? body.query.trim() : '';
    if (!query) {
      res.status(400).json({ error: 'query is required for search test.' });
      return;
    }
    const provider = typeof body.provider === 'string' ? body.provider.trim() : 'auto';
    const limit = body.limit === undefined ? 5 : Number(body.limit);
    const result = await executeWebSearchTool({
      userId: req.user!.id,
      args: { query, provider, limit },
    });
    res.json({ ok: true, mode: 'search', result });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Web search test failed',
    });
  }
});

// ---- Per-Chat Browser (Playwright) Endpoints ----
app.get('/api/conversations/:id/browser', requireAuth, (req: AuthedRequest, res) => {
  const convId = String(req.params.id);
  const conv = getUserConversation(convId, req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  res.json({
    enabled: getSiteSettings().browserEnabled,
    state: browserManager.getState(conv.id),
  });
});

app.post('/api/conversations/:id/browser/start', requireAuth, async (req: AuthedRequest, res) => {
  const convId = String(req.params.id);
  const conv = getUserConversation(convId, req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  try {
    await browserManager.ensureStarted(conv.id, req.user!.id);
    res.json({ state: browserManager.getState(conv.id) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to start browser' });
  }
});

app.post('/api/conversations/:id/browser/stop', requireAuth, async (req: AuthedRequest, res) => {
  const convId = String(req.params.id);
  const conv = getUserConversation(convId, req.user!.id);
  if (!conv) {
    res.status(404).json({ error: 'Conversation not found' });
    return;
  }
  await browserManager.stop(conv.id);
  res.json({ state: browserManager.getState(conv.id) });
});

app.get('/api/admin/browser', requireAuth, requireAdmin, (_req, res) => {
  res.json({
    containers: browserManager.listActiveForAdmin(),
  });
});

app.post(
  '/api/admin/browser/:conversationId/stop',
  requireAuth,
  requireAdmin,
  async (req: AuthedRequest, res) => {
    const convId = String(req.params.conversationId);
    await browserManager.stop(convId);
    res.json({ ok: true, containers: browserManager.listActiveForAdmin() });
  }
);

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
  const existingBeforeSave = getProvider(id);
  const saved = upsertProvider({ ...body, id });
  if (
    !existingBeforeSave &&
    saved.kind === 'acp' &&
    saved.id !== 'ensemble-sandbox' &&
    listProviderAccounts(saved.id).length === 0 &&
    !hasAppFlag(`provider_account_deleted:${saved.id}`)
  ) {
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
  const result = await acpManager.scanProviderModels(providerId, {
    overwriteEdited: req.body?.overwriteEdited === true,
  });
  if (result.error) log('warn', 'models', `Scan failed: ${result.error}`, { providerId });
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
  const result = await acpManager.scanAccountModels(String(req.params.id), {
    overwriteEdited: req.body?.overwriteEdited === true,
  });
  if (result.error) log('warn', 'models', `Scan failed: ${result.error}`, { accountId: req.params.id });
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

// ---- Logs ----
const clientLogWindows = new Map<string, { start: number; count: number }>();

app.post('/api/client-logs', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.user!.id;
  const body = req.body ?? {};
  if (!Array.isArray(body.entries) || body.entries.length > 20) {
    res.status(400).json({ error: 'entries must be an array of at most 20 items' });
    return;
  }
  const now = Date.now();
  let window = clientLogWindows.get(userId);
  if (!window || now - window.start > 60_000) {
    window = { start: now, count: 0 };
    clientLogWindows.set(userId, window);
  }
  if (getSiteSettings().clientLogReportingEnabled) {
    const clip = (value: unknown, max: number) =>
      typeof value === 'string' ? value.slice(0, max) : undefined;
    for (const item of body.entries) {
      const message = clip(item?.message, 2000);
      if (!message || window.count >= 60) continue;
      window.count += 1;
      log(item.level === 'error' ? 'error' : 'warn', 'client', message, {
        userId,
        source: body.source === 'native' ? 'native' : 'web',
        platform: clip(body.platform, 40),
        appVersion: clip(body.appVersion, 40),
        context: clip(item.context, 4000),
      });
    }
  }
  res.status(204).end();
});

app.get('/api/admin/logs', requireAuth, requireAdmin, (req, res) => {
  const { level, q, limit } = req.query;
  res.json({
    directory: LOG_DIR,
    entries: readRecentLogs({
      level: level === 'info' || level === 'warn' || level === 'error' ? level : 'debug',
      query: typeof q === 'string' ? q : undefined,
      limit: Number(limit) || undefined,
    }),
  });
});

// ---- Admin ACP Registry & Account Auth Flows ----
app.get('/api/admin/registry', requireAuth, requireAdmin, async (req, res) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const agents = await listRegistryCatalog(q);
    res.json({
      agents: agents.map((agent) => ({ ...agent, tested: isTestedAgent(agent.id) })),
    });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to fetch ACP Registry' });
  }
});

app.post('/api/admin/registry/:agentId/install', requireAuth, requireAdmin, async (req, res) => {
  try {
    const provider = await installRegistryAgent(String(req.params.agentId));
    let account = listProviderAccounts(provider.id)[0] ?? null;
    if (!account && !hasAppFlag(`provider_account_deleted:${provider.id}`)) {
      account = upsertProviderAccount({
        id: `acc_${provider.id}_1`,
        providerId: provider.id,
        label: 'Primary Account',
        priority: 1,
      });
    }
    if (account) {
      try {
        const discovered = await discoverAccountAuth(account.id);
        account = discovered.account;
      } catch {
        // Initial auth probe is best-effort (agent may require login before responding cleanly)
      }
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
  const before = listAllModels().find(
    (m) => m.providerId === body.providerId && m.rawModelId === body.rawModelId
  );
  const saved = markModelIfEdited(before ?? null, upsertModelEntry(body));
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
    description: patch.description,
    accessScope: patch.accessScope,
    systemPrompt: patch.systemPrompt,
    temperature: patch.temperature,
    accountId: patch.accountId,
    thinkingLevels: patch.thinkingLevels,
    defaultThinkingLevel: patch.defaultThinkingLevel,
    contextWindowTokens: patch.contextWindowTokens,
    defaultPermissionPolicy: patch.defaultPermissionPolicy,
    maxPermissionPolicy: patch.maxPermissionPolicy,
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
  res.json({ model: markModelIfEdited(existing, saved) });
});

app.post('/api/admin/models/:id/reset', requireAuth, requireAdmin, async (req, res) => {
  const reset = resetModelToStock(String(req.params.id));
  if (!reset) {
    res.status(404).json({ error: 'Model not found' });
    return;
  }
  // Re-fetch what the provider reports (description, thinking levels); best effort.
  const scan = reset.accountId
    ? acpManager.scanAccountModels(reset.accountId)
    : acpManager.scanProviderModels(reset.providerId);
  await scan.catch(() => {});
  res.json({ model: getModelEntry(reset.id) });
});

app.delete('/api/admin/models/:id', requireAuth, requireAdmin, (req, res) => {
  res.json({ ok: deleteModelEntry(String(req.params.id)) });
});

app.get('/api/admin/containers', requireAuth, requireAdmin, (_req, res) => {
  res.json({ containers: acpManager.listManagedContainers() });
});

app.post('/api/admin/containers/:name/stop', requireAuth, requireAdmin, async (req, res) => {
  const containerName = String(req.params.name);
  const conv = getConversationByContainerName(containerName);
  if (conv) {
    await acpManager.endChatSession(conv.id, conv.userId);
    res.json({ ok: true });
    return;
  }
  const ok = await acpManager.stopContainerByName(containerName);
  res.json({ ok });
});

app.delete('/api/admin/containers/:name', requireAuth, requireAdmin, async (req, res) => {
  const ok = await acpManager.removeContainerByName(String(req.params.name));
  res.json({ ok });
});

app.post('/api/admin/containers/reap', requireAuth, requireAdmin, async (_req, res) => {
  const affected = await acpManager.reapExpiredContainers();
  res.json({ ok: true, affected, containers: acpManager.listManagedContainers() });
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
  await browserManager.stop(conv.id).catch(() => {});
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

// ---- Admin Custom MCP Servers & Global Agents ----
app.get('/api/admin/mcp/servers', requireAuth, requireAdmin, (_req, res) => {
  res.json({ servers: listAllMcpServers(false) });
});

app.post('/api/admin/mcp/servers', requireAuth, requireAdmin, (req, res) => {
  const body = req.body ?? {};
  if (typeof body.name !== 'string' || !body.name.trim()) {
    res.status(400).json({ error: 'name is required' });
    return;
  }
  const transport = body.transport === 'sse' || body.transport === 'stdio' ? body.transport : 'http';
  if (transport !== 'stdio') {
    const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
    if (!rawUrl || !isSafeOutboundUrl(rawUrl)) {
      res.status(400).json({
        error: 'A valid http:// or https:// URL is required for HTTP/SSE MCP servers.',
      });
      return;
    }
  }
  const server = upsertMcpServer({
    ...body,
    transport,
    ownerUserId: null,
  });
  res.json({ server });
});

app.put('/api/admin/mcp/servers/:id', requireAuth, requireAdmin, (req, res) => {
  const id = String(req.params.id);
  const existing = getMcpServer(id, false);
  if (!existing || existing.ownerUserId) {
    res.status(404).json({ error: 'MCP server not found' });
    return;
  }
  const nextTransport =
    req.body?.transport === 'sse' || req.body?.transport === 'stdio' || req.body?.transport === 'http'
      ? req.body.transport
      : existing.transport;
  if (nextTransport !== 'stdio') {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : existing.url ?? '';
    if (!rawUrl || !isSafeOutboundUrl(rawUrl)) {
      res.status(400).json({
        error: 'A valid http:// or https:// URL is required for HTTP/SSE MCP servers.',
      });
      return;
    }
  }
  const server = upsertMcpServer({
    ...existing,
    ...req.body,
    id,
    ownerUserId: null,
    name: req.body?.name ?? existing.name,
  });
  res.json({ server });
});

app.delete('/api/admin/mcp/servers/:id', requireAuth, requireAdmin, (req, res) => {
  const existing = getMcpServer(String(req.params.id), false);
  if (!existing || existing.ownerUserId) {
    res.status(404).json({ error: 'MCP server not found' });
    return;
  }
  res.json({ ok: deleteMcpServer(existing.id) });
});

app.post('/api/admin/mcp/servers/:id/test', requireAuth, requireAdmin, async (req: AuthedRequest, res) => {
  const id = String(req.params.id);
  const existing = getMcpServer(id, false);
  if (!existing || existing.ownerUserId) {
    res.status(404).json({ error: 'MCP server not found' });
    return;
  }
  const result = await probeMcpServer(id, req.user!.id);
  res.json({ ...result, server: getMcpServer(id, false) });
});

app.get('/api/admin/agents', requireAuth, requireAdmin, (_req, res) => {
  res.json({ agents: listGlobalAgents() });
});

app.post('/api/admin/agents', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
  const body = req.body ?? {};
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const baseModelId = typeof body.baseModelId === 'string' ? body.baseModelId.trim() : '';
  if (!name || !baseModelId) {
    res.status(400).json({ error: 'name and baseModelId are required' });
    return;
  }
  const baseModel = getModelEntry(baseModelId);
  if (!baseModel) {
    res.status(404).json({ error: 'Base model not found' });
    return;
  }
  const agent = upsertAgent({
    ownerUserId: req.user!.id,
    isGlobal: true,
    accessScope: body.accessScope ?? 'all',
    name,
    description: typeof body.description === 'string' ? body.description : '',
    iconKey: body.iconKey || 'agent',
    providerGroup: typeof body.providerGroup === 'string' ? body.providerGroup : null,
    baseModelId,
    systemPrompt: typeof body.systemPrompt === 'string' ? body.systemPrompt : '',
    temperature:
      typeof body.temperature === 'number' && Number.isFinite(body.temperature)
        ? body.temperature
        : null,
    defaultThinkingLevel: body.defaultThinkingLevel || null,
    defaultPermissionPolicy:
      body.defaultPermissionPolicy !== undefined ? body.defaultPermissionPolicy : null,
    maxPermissionPolicy:
      body.maxPermissionPolicy !== undefined ? body.maxPermissionPolicy : null,
    enabledTools: body.enabledTools,
    enabled: body.enabled !== false,
  });
  res.json({ agent });
});

app.put('/api/admin/agents/:id', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
  const id = String(req.params.id);
  const existing = getAgentById(id);
  if (!existing || !existing.isGlobal) {
    res.status(404).json({ error: 'Global agent not found' });
    return;
  }
  const body = req.body ?? {};
  const nextBaseId = typeof body.baseModelId === 'string' ? body.baseModelId.trim() : existing.baseModelId;
  if (!getModelEntry(nextBaseId)) {
    res.status(404).json({ error: 'Base model not found' });
    return;
  }
  const agent = upsertAgent({
    id: existing.id,
    ownerUserId: existing.ownerUserId,
    isGlobal: true,
    accessScope: body.accessScope ?? existing.accessScope,
    name: typeof body.name === 'string' ? body.name.trim() || existing.name : existing.name,
    description: typeof body.description === 'string' ? body.description : existing.description,
    iconKey: body.iconKey ?? existing.iconKey,
    providerGroup: body.providerGroup !== undefined ? body.providerGroup : existing.providerGroup,
    baseModelId: nextBaseId,
    systemPrompt: typeof body.systemPrompt === 'string' ? body.systemPrompt : existing.systemPrompt,
    temperature:
      body.temperature !== undefined
        ? typeof body.temperature === 'number' && Number.isFinite(body.temperature)
          ? body.temperature
          : null
        : existing.temperature,
    defaultThinkingLevel:
      body.defaultThinkingLevel !== undefined
        ? body.defaultThinkingLevel
        : existing.defaultThinkingLevel,
    defaultPermissionPolicy:
      body.defaultPermissionPolicy !== undefined
        ? body.defaultPermissionPolicy
        : existing.defaultPermissionPolicy ?? null,
    maxPermissionPolicy:
      body.maxPermissionPolicy !== undefined
        ? body.maxPermissionPolicy
        : existing.maxPermissionPolicy ?? null,
    enabledTools: body.enabledTools ?? existing.enabledTools,
    enabled: body.enabled !== undefined ? Boolean(body.enabled) : existing.enabled,
  });
  res.json({ agent });
});

app.delete('/api/admin/agents/:id', requireAuth, requireAdmin, (req, res) => {
  const existing = getAgentById(String(req.params.id));
  if (!existing || !existing.isGlobal) {
    res.status(404).json({ error: 'Global agent not found' });
    return;
  }
  res.json({ ok: deleteAgent(existing.id) });
});

// ---- Admin Custom Prompts ----
app.get('/api/admin/prompts', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
  res.json({ prompts: listAdminPrompts(req.user!.id) });
});

app.post('/api/admin/prompts', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
  const body = req.body ?? {};
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const content = typeof body.content === 'string' ? body.content : '';
  if (!name || !content.trim()) {
    res.status(400).json({ error: 'name and content are required' });
    return;
  }
  if (typeof body.id === 'string' && body.id.trim()) {
    const existing = getCustomPromptById(body.id.trim());
    if (!existing || (!existing.isGlobal && existing.ownerUserId !== req.user!.id)) {
      res.status(404).json({ error: 'Prompt not found' });
      return;
    }
  }
  const prompt = upsertCustomPrompt({
    id: typeof body.id === 'string' ? body.id : undefined,
    ownerUserId: req.user!.id,
    isGlobal: Boolean(body.isGlobal),
    accessScope: body.accessScope,
    name,
    slug: typeof body.slug === 'string' ? body.slug : undefined,
    description: typeof body.description === 'string' ? body.description : '',
    content,
    enabled: body.enabled !== false,
  });
  res.json({ prompt });
});

app.delete('/api/admin/prompts/:id', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
  const existing = getCustomPromptById(String(req.params.id));
  if (!existing || (!existing.isGlobal && existing.ownerUserId !== req.user!.id)) {
    res.status(404).json({ error: 'Prompt not found' });
    return;
  }
  res.json({ ok: deleteCustomPrompt(existing.id) });
});

// ---- Admin Skills ----
app.get('/api/admin/skills', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
  res.json({ skills: listAdminSkills(req.user!.id) });
});

app.post('/api/admin/skills', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
  const body = req.body ?? {};
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const instructions = typeof body.instructions === 'string' ? body.instructions : '';
  if (!name || !instructions.trim()) {
    res.status(400).json({ error: 'name and instructions are required' });
    return;
  }
  if (typeof body.id === 'string' && body.id.trim()) {
    const existing = getSkillById(body.id.trim());
    if (!existing || (!existing.isGlobal && existing.ownerUserId !== req.user!.id)) {
      res.status(404).json({ error: 'Skill not found' });
      return;
    }
  }
  const skill = upsertSkill({
    id: typeof body.id === 'string' ? body.id : undefined,
    ownerUserId: req.user!.id,
    isGlobal: Boolean(body.isGlobal),
    accessScope: body.accessScope,
    name,
    slug: typeof body.slug === 'string' ? body.slug : undefined,
    description: typeof body.description === 'string' ? body.description : '',
    instructions,
    enabled: body.enabled !== false,
  });
  res.json({ skill });
});

app.delete('/api/admin/skills/:id', requireAuth, requireAdmin, (req: AuthedRequest, res) => {
  const existing = getSkillById(String(req.params.id));
  if (!existing || (!existing.isGlobal && existing.ownerUserId !== req.user!.id)) {
    res.status(404).json({ error: 'Skill not found' });
    return;
  }
  res.json({ ok: deleteSkill(existing.id) });
});

app.post(
  '/api/admin/agents/:id/files',
  requireAuth,
  requireAdmin,
  express.raw({ type: ['application/octet-stream', '*/*'], limit: '205mb' }),
  (req, res) => {
    const existing = getAgentById(String(req.params.id));
    if (!existing || !existing.isGlobal) {
      res.status(404).json({ error: 'Global agent not found' });
      return;
    }
    const maxBytes = getSiteSettings().maxUploadSizeMb * 1024 * 1024;
    const payload = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (payload.length > maxBytes) {
      res.status(413).json({ error: `File exceeds maximum upload limit (${getSiteSettings().maxUploadSizeMb} MB)` });
      return;
    }
    const filename = typeof req.query.filename === 'string' ? req.query.filename : 'file.txt';
    try {
      const file = saveAgentFile({
        agentId: existing.id,
        filename,
        mimeType: detectMimeType(filename),
        data: payload,
      });
      res.json({ file });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to upload agent file' });
    }
  }
);

app.delete('/api/admin/agents/:id/files/:fileId', requireAuth, requireAdmin, (req, res) => {
  const existing = getAgentById(String(req.params.id));
  if (!existing || !existing.isGlobal) {
    res.status(404).json({ error: 'Global agent not found' });
    return;
  }
  res.json({ ok: deleteAgentFile(String(req.params.fileId), existing.id) });
});

// ---- User Custom Prompts (personal to req.user.id + optionally server-wide admin prompts) ----
app.get('/api/prompts', requireAuth, (req: AuthedRequest, res) => {
  res.json({
    prompts: listUserPrompts(req.user!.id, req.user!.role),
    customPromptsEnabled: getSiteSettings().customPromptsEnabled,
  });
});

app.post('/api/prompts', requireAuth, (req: AuthedRequest, res) => {
  if (!getSiteSettings().customPromptsEnabled && req.user!.role !== 'admin') {
    res.status(403).json({ error: 'Custom prompts are disabled by administrator.' });
    return;
  }
  const body = req.body ?? {};
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const content = typeof body.content === 'string' ? body.content : '';
  if (!name || !content.trim()) {
    res.status(400).json({ error: 'name and content are required' });
    return;
  }
  if (typeof body.id === 'string' && body.id.trim()) {
    const existing = getCustomPromptById(body.id.trim());
    if (!existing || existing.isGlobal || existing.ownerUserId !== req.user!.id) {
      res.status(404).json({ error: 'Prompt not found' });
      return;
    }
  }
  const prompt = upsertCustomPrompt({
    id: typeof body.id === 'string' ? body.id : undefined,
    ownerUserId: req.user!.id,
    isGlobal: false,
    accessScope: 'all',
    name,
    slug: typeof body.slug === 'string' ? body.slug : undefined,
    description: typeof body.description === 'string' ? body.description : '',
    content,
    enabled: body.enabled !== false,
  });
  res.json({ prompt });
});

app.delete('/api/prompts/:id', requireAuth, (req: AuthedRequest, res) => {
  const existing = getCustomPromptById(String(req.params.id));
  if (!existing || existing.isGlobal || existing.ownerUserId !== req.user!.id) {
    res.status(404).json({ error: 'Prompt not found' });
    return;
  }
  res.json({ ok: deleteCustomPrompt(existing.id) });
});

// ---- User Skills (personal to req.user.id + optionally server-wide admin skills) ----
app.get('/api/skills', requireAuth, (req: AuthedRequest, res) => {
  res.json({
    skills: listUserSkills(req.user!.id, req.user!.role),
    customSkillsEnabled: getSiteSettings().customSkillsEnabled,
  });
});

app.post('/api/skills', requireAuth, (req: AuthedRequest, res) => {
  if (!getSiteSettings().customSkillsEnabled && req.user!.role !== 'admin') {
    res.status(403).json({ error: 'Custom skills are disabled by administrator.' });
    return;
  }
  const body = req.body ?? {};
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const instructions = typeof body.instructions === 'string' ? body.instructions : '';
  if (!name || !instructions.trim()) {
    res.status(400).json({ error: 'name and instructions are required' });
    return;
  }
  if (typeof body.id === 'string' && body.id.trim()) {
    const existing = getSkillById(body.id.trim());
    if (!existing || existing.isGlobal || existing.ownerUserId !== req.user!.id) {
      res.status(404).json({ error: 'Skill not found' });
      return;
    }
  }
  const skill = upsertSkill({
    id: typeof body.id === 'string' ? body.id : undefined,
    ownerUserId: req.user!.id,
    isGlobal: false,
    accessScope: 'all',
    name,
    slug: typeof body.slug === 'string' ? body.slug : undefined,
    description: typeof body.description === 'string' ? body.description : '',
    instructions,
    enabled: body.enabled !== false,
  });
  res.json({ skill });
});

app.put('/api/skills/:id/toggle', requireAuth, (req: AuthedRequest, res) => {
  const skill = getSkillById(String(req.params.id));
  if (
    !skill ||
    (!skill.isGlobal && skill.ownerUserId !== req.user!.id) ||
    (skill.isGlobal && (!skill.enabled || skill.accessScope === 'hidden' || (skill.accessScope === 'admin_only' && req.user!.role !== 'admin')))
  ) {
    res.status(404).json({ error: 'Skill not found' });
    return;
  }
  setUserSkillEnabled(req.user!.id, skill.id, Boolean(req.body?.enabled));
  res.json({ ok: true, skills: listUserSkills(req.user!.id, req.user!.role) });
});

app.delete('/api/skills/:id', requireAuth, (req: AuthedRequest, res) => {
  const existing = getSkillById(String(req.params.id));
  if (!existing || existing.isGlobal || existing.ownerUserId !== req.user!.id) {
    res.status(404).json({ error: 'Skill not found' });
    return;
  }
  res.json({ ok: deleteSkill(existing.id) });
});

// ---- User Projects / Folders (strictly scoped by req.user.id) ----
app.get('/api/projects', requireAuth, (req: AuthedRequest, res) => {
  res.json({
    projects: listUserProjects(req.user!.id),
    projectsEnabled: getSiteSettings().projectsEnabled,
  });
});

app.post('/api/projects', requireAuth, (req: AuthedRequest, res) => {
  if (!getSiteSettings().projectsEnabled && req.user!.role !== 'admin') {
    res.status(403).json({ error: 'Projects are disabled by administrator.' });
    return;
  }
  const body = req.body ?? {};
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) {
    res.status(400).json({ error: 'name is required' });
    return;
  }
  try {
    const project = upsertProject({
      id: typeof body.id === 'string' ? body.id : undefined,
      userId: req.user!.id,
      name,
      description: typeof body.description === 'string' ? body.description : '',
      instructions: typeof body.instructions === 'string' ? body.instructions : '',
    });
    res.json({ project });
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Project not found' });
  }
});

app.delete('/api/projects/:id', requireAuth, (req: AuthedRequest, res) => {
  const deleteChats = req.query.deleteChats === '1';
  const ok = deleteUserProject(String(req.params.id), req.user!.id, deleteChats);
  if (!ok) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  res.json({ ok: true });
});

app.get('/api/projects/:id/files', requireAuth, (req: AuthedRequest, res) => {
  const project = getUserProject(String(req.params.id), req.user!.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  try {
    const dirPath = typeof req.query.path === 'string' ? req.query.path : '';
    res.json(listProjectDirectory(req.user!.id, project.id, dirPath));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to list files' });
  }
});

app.get('/api/projects/:id/files/content', requireAuth, (req: AuthedRequest, res) => {
  const project = getUserProject(String(req.params.id), req.user!.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  try {
    const filePath = typeof req.query.path === 'string' ? req.query.path : '';
    res.json(readProjectFileContent(req.user!.id, project.id, filePath));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to read file' });
  }
});

app.get('/api/projects/:id/files/download', requireAuth, (req: AuthedRequest, res) => {
  const project = getUserProject(String(req.params.id), req.user!.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  try {
    const filePath = typeof req.query.path === 'string' ? req.query.path : '';
    const info = resolveProjectDownloadFile(req.user!.id, project.id, filePath);
    const wantsInline = req.query.inline === '1';
    const lowerMime = info.mimeType.toLowerCase();
    const isSafeImage = lowerMime.startsWith('image/') && !lowerMime.includes('svg');
    const isSafeMedia = lowerMime.startsWith('video/') || lowerMime.startsWith('audio/');
    const isPdf = lowerMime === 'application/pdf';
    const safeInlineMime = isSafeImage || isSafeMedia || isPdf;
    res.setHeader('Content-Type', info.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (wantsInline && isPdf) {
      res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
    } else {
      res.setHeader('Content-Security-Policy', 'sandbox');
    }
    if (wantsInline && safeInlineMime) {
      res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(info.name)}"`);
    } else {
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(info.name)}"`);
    }
    res.sendFile(info.hostPath, { dotfiles: 'allow' });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to download file' });
  }
});

app.put('/api/projects/:id/files/content', requireAuth, (req: AuthedRequest, res) => {
  const project = getUserProject(String(req.params.id), req.user!.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const filePath = typeof req.body?.path === 'string' ? req.body.path : '';
  const content = typeof req.body?.content === 'string' ? req.body.content : null;
  if (!filePath || content === null) {
    res.status(400).json({ error: 'path and string content are required' });
    return;
  }
  try {
    const entry = writeProjectTextFile(req.user!.id, project.id, filePath, content);
    res.json({ entry });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save file' });
  }
});

app.post('/api/projects/:id/files/mkdir', requireAuth, (req: AuthedRequest, res) => {
  const project = getUserProject(String(req.params.id), req.user!.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const dirPath = typeof req.body?.path === 'string' ? req.body.path : '';
  try {
    const entry = createProjectDirectory(req.user!.id, project.id, dirPath);
    res.json({ entry });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create folder' });
  }
});

app.post(
  '/api/projects/:id/files/upload',
  requireAuth,
  express.raw({ type: ['application/octet-stream', '*/*'], limit: '205mb' }),
  (req: AuthedRequest, res) => {
    const settings = getSiteSettings();
    const project = getUserProject(String(req.params.id), req.user!.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const targetDir = typeof req.query.dir === 'string' ? req.query.dir : '';
    const filename = typeof req.query.filename === 'string' ? req.query.filename : '';
    const payload = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    try {
      const entry = writeProjectUploadedFile(
        req.user!.id,
        project.id,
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

app.delete('/api/projects/:id/files', requireAuth, (req: AuthedRequest, res) => {
  const project = getUserProject(String(req.params.id), req.user!.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  try {
    const filePath = typeof req.query.path === 'string' ? req.query.path : '';
    res.json(deleteProjectEntry(req.user!.id, project.id, filePath));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to delete entry' });
  }
});

// ---- Built-in Scoped Ensemble MCP Endpoint (HTTP Streamable JSON-RPC) ----
app.all('/api/mcp/ensemble', (req, res) => {
  void handleEnsembleMcpHttp(req, res, broadcast, {
    onArtifactPresented: (convId, artifactId) =>
      acpManager.attachArtifactToActiveTurn(convId, artifactId),
    broadcastUser,
    onSubmitChatPrompt: async (input) => {
      await promptQueue.submit(
        {
          conversationId: input.conversationId,
          userId: input.userId,
          content: input.content,
          modelEntryId: input.modelEntryId,
          permissionPolicy: input.permissionPolicy,
          thinkingLevel: input.thinkingLevel,
        },
        input.deliveryMode
      );
    },
  });
});

app.all('/api/mcp/device', (req, res) => {
  void handleDeviceMcpHttp(req, res);
});

app.all('/api/mcp/custom/:serverId', (req, res) => {
  void handleCustomMcpHttp(req, res);
});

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
    app.get('/share/:token', (_req, res) => {
      res.sendFile('index.html', { root: staticRoot });
    });
    app.get(/^(?!\/api|\/ws|\/p\/).*/, (_req, res) => {
      res.sendFile('index.html', { root: staticRoot });
    });
  }
}

app.use((err: unknown, req: express.Request, _res: express.Response, next: express.NextFunction) => {
  log('error', 'http', `Unhandled error: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`, {
    method: req.method,
  });
  next(err);
});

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
  if (url.startsWith('/ws/browser/')) {
    const user = authenticateCookieHeader(req.headers.cookie);
    if (!user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    const rawConvId = url.slice('/ws/browser/'.length).split('?')[0];
    const convId = decodeURIComponent(rawConvId || '');
    if (!convId || !getUserConversation(convId, user.id)) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
    browserWss.handleUpgrade(req, socket, head, (ws) => {
      void handleBrowserWs(req, ws, user, convId);
    });
    return;
  }
  if (url.startsWith('/ws/realtime')) {
    const origin = recordExternalOrigin(req);
    const user = authenticateCookieHeader(req.headers.cookie);
    if (!user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    liveVoiceWss.handleUpgrade(req, socket, head, (ws) => {
      void handleLiveVoiceWs(req, ws, user, origin, {
        broadcast,
        submitPrompt: (input) => promptQueue.submit(input, 'steer'),
        stopPrompt: (cid) => promptQueue.stop(cid),
        resolvePermission: (cid, reqId, optId, cancelled) =>
          acpManager.resolvePermission(cid, reqId, optId, cancelled),
        isRunning: (cid) => isConversationRunning(cid),
      });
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

function sanitizeSubmittedAttachments(
  userId: string,
  conversationId: string,
  rawAttachments: unknown
): ChatAttachment[] | undefined {
  if (!Array.isArray(rawAttachments) || rawAttachments.length === 0) return undefined;
  const settings = getSiteSettings();
  if (!settings.fileUploadsEnabled) return undefined;

  const workspaceHostDir = getUserWorkspaceDir(userId, conversationId);
  const sanitized: ChatAttachment[] = [];
  for (const raw of rawAttachments.slice(0, 20)) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    if (typeof item.workspacePath !== 'string') continue;
    let relPath: string;
    try {
      relPath = sanitizeAttachmentWorkspacePath(item.workspacePath);
    } catch {
      continue;
    }
    let hostPath: string;
    try {
      hostPath = mapContainerPathToHost('/workspace', workspaceHostDir, `/workspace/${relPath}`);
    } catch {
      continue;
    }
    if (!existsSync(hostPath)) continue;
    const st = statSync(hostPath);
    if (!st.isFile()) continue;

    const name = basename(relPath);
    const detected = detectMimeType(name).split(';')[0].trim();
    const fallbackMime =
      typeof item.mimeType === 'string' && item.mimeType.trim()
        ? item.mimeType.split(';')[0].trim()
        : 'application/octet-stream';
    const mimeType = detected !== 'application/octet-stream' ? detected : fallbackMime;
    const category = classifyAttachmentCategory(name, mimeType);
    sanitized.push({
      id:
        typeof item.id === 'string' && item.id.trim()
          ? item.id.trim().slice(0, 80)
          : `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name,
      workspacePath: relPath,
      mimeType,
      size: st.size,
      category,
      attachedToContext: isAttachmentCategoryAttachedToContext(category),
    });
  }
  return sanitized.length > 0 ? sanitized : undefined;
}

async function executePromptTurn(item: QueuedPromptRequest): Promise<void> {
  const conv = getUserConversation(item.conversationId, item.userId);
  if (!conv) return;

  const userRecord = getUserById(item.userId);
  const userRole = userRecord?.role ?? 'user';
  const resolved = resolveModelOrAgentForUser(
    item.modelEntryId || conv.modelEntryId,
    item.userId,
    userRole
  );
  if (!resolved) {
    broadcast(conv.id, {
      type: 'turn_complete',
      conversationId: conv.id,
      messageId: '',
      error: 'Selected model is currently unavailable or restricted for your account.',
    });
    return;
  }
  const { modelEntry, provider, agent } = resolved;
  const selectedEntryId = agent ? agent.id : modelEntry.id;

  const permissionPolicy = item.permissionPolicy || conv.permissionPolicy || 'ask';
  const thinkingLevel =
    item.thinkingLevel !== undefined
      ? item.thinkingLevel
      : conv.thinkingLevel ?? modelEntry.defaultThinkingLevel ?? null;
  const existingMessages = listUserMessages(conv.id, item.userId);
  const shouldUpdateTitle = existingMessages.length === 0 || conv.title === 'New chat';
  const fallbackAttachmentTitle =
    item.attachments && item.attachments.length > 0
      ? item.attachments.map((a) => a.name).join(', ').slice(0, 52)
      : '';
  const strippedTitleSource = stripReferencedChatsBlock(item.content);
  const autoTitle = shouldUpdateTitle
    ? strippedTitleSource.replace(/\s+/g, ' ').slice(0, 52) || fallbackAttachmentTitle || 'New chat'
    : conv.title;

  const updatedConv = updateConversation(conv.id, item.userId, {
    title: autoTitle,
    modelEntryId: selectedEntryId,
    permissionPolicy,
    thinkingLevel,
  });
  touchConversationAccessed(conv.id, item.userId);
  if (updatedConv) {
    broadcast(conv.id, { type: 'conversation_updated', conversation: updatedConv });
  }

  const now = Date.now();
  const seedUserMsg: ChatMessage = {
    id: `msg_u_${now}_${Math.random().toString(36).slice(2, 6)}`,
    conversationId: conv.id,
    userId: item.userId,
    role: 'user',
    content: item.content,
    attachments: item.attachments && item.attachments.length > 0 ? item.attachments : undefined,
    modelEntryId: selectedEntryId,
    modelDisplayName: modelEntry.displayName,
    createdAt: now,
  };
  const seedAssistantMsg: ChatMessage = {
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
    modelEntryId: selectedEntryId,
    modelDisplayName: modelEntry.displayName,
    isStreaming: true,
    parentId: seedUserMsg.id,
    createdAt: now + 1,
  };
  const { userMsg, assistantMsg } = createTurnMessages(
    conv.id,
    item.userId,
    seedUserMsg,
    seedAssistantMsg,
    item.parentMessageId
  );
  if (item.parentMessageId !== undefined) {
    // An edit or regenerate: clients must drop the old branch, even when it started at the first message.
    broadcast(conv.id, {
      type: 'messages_replaced',
      conversationId: conv.id,
      messages: listUserMessages(conv.id, item.userId),
    });
  } else {
    const userMsgWithBranch = attachMessageBranchMeta(conv.id, item.userId, userMsg);
    broadcast(conv.id, { type: 'message_created', message: userMsgWithBranch });
    broadcast(conv.id, { type: 'message_created', message: assistantMsg });
  }

  const triggerTitleGeneration = () => {
    const titleSeedText =
      item.content.trim() ||
      (item.attachments && item.attachments.length > 0
        ? `User attached files: ${item.attachments.map((a) => a.name).join(', ')}`
        : '');
    if (!shouldUpdateTitle || assistantMsg.error || !assistantMsg.content.trim() || !titleSeedText) return;
    void maybeGenerateConversationTitle({
      conversationId: conv.id,
      userId: item.userId,
      expectedProvisionalTitle: autoTitle,
      chatProvider: provider,
      chatModelEntry: modelEntry,
      userText: titleSeedText,
      assistantText: assistantMsg.content,
      broadcast,
    });
  };

  if (provider.kind === 'acp') {
    try {
      await acpManager.runPrompt({
        conversationId: conv.id,
        userId: item.userId,
        userRole,
        provider,
        modelEntry,
        agent,
        permissionPolicy,
        thinkingLevel,
        promptText: item.content,
        attachments: item.attachments,
        assistantMessage: assistantMsg,
      });
      triggerTitleGeneration();
      if (!assistantMsg.error && assistantMsg.stopReason !== 'cancelled') {
        await maybeAutoCompactConversation({
          conversationId: conv.id,
          userId: item.userId,
          userRole,
          resetSession: (id, uid) => acpManager.resetConversationSession(id, uid),
          broadcast,
        }).catch(() => {});
      }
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
    recordConversationContainerActivity(conv.id);
    try {
      await runDirectApiTurn({
        conversationId: conv.id,
        userId: item.userId,
        userRole,
        provider,
        modelEntry,
        agent,
        thinkingLevel,
        assistantMessage: assistantMsg,
        broadcast,
        userBroadcast: broadcastUser,
      });
    } finally {
      recordConversationContainerActivity(conv.id);
    }
    triggerTitleGeneration();
    if (!assistantMsg.error && assistantMsg.stopReason !== 'cancelled') {
      await maybeAutoCompactConversation({
        conversationId: conv.id,
        userId: item.userId,
        userRole,
        resetSession: (id, uid) => acpManager.resetConversationSession(id, uid),
        broadcast,
      }).catch(() => {});
    }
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
    isAlive: true,
  };
  wsClients.set(ws, clientState);
  ws.on('pong', () => {
    clientState.isAlive = true;
  });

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
  const userDevicesList = listUserDevices(user.id);
  if (userDevicesList.length > 0) {
    ws.send(
      JSON.stringify({
        type: 'device_state',
        devices: userDevicesList,
      } satisfies WsServerMessage)
    );
  }

  ws.on('message', async (raw) => {
    clientState.isAlive = true;
    let msg: WsClientMessage;
    try {
      msg = JSON.parse(raw.toString('utf8')) as WsClientMessage;
    } catch {
      return;
    }

    if (msg.type === 'ping') {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: 'pong' } satisfies WsServerMessage));
      }
      return;
    }

    if (handleDeviceWsMessage(ws, clientState, msg)) {
      return;
    }

    if (msg.type === 'subscribe') {
      const conv = getUserConversation(msg.conversationId, clientState.userId);
      if (!conv) return;
      clientState.conversations.add(conv.id);
      if (wsOrigin) setConversationOrigin(conv.id, wsOrigin);
      ws.send(
        JSON.stringify({
          type: 'conversation_running',
          conversationId: conv.id,
          running: isConversationRunning(conv.id),
        } satisfies WsServerMessage)
      );
      if ('lastKnownLeafId' in msg) {
        const currentLeafId = getActiveLeafIdForNewTurn(conv.id, clientState.userId);
        const clientLeafId =
          typeof msg.lastKnownLeafId === 'string' && msg.lastKnownLeafId.trim()
            ? msg.lastKnownLeafId.trim()
            : null;
        if (clientLeafId !== currentLeafId && ws.readyState === ws.OPEN) {
          ws.send(
            JSON.stringify({
              type: 'messages_replaced',
              conversationId: conv.id,
              messages: listUserMessages(conv.id, clientState.userId),
            } satisfies WsServerMessage)
          );
        }
      }
      const state = getEffectiveRuntimeState(conv.id, conv.containerStatus, conv.containerName);
      if (state) {
        ws.send(JSON.stringify({ type: 'session_state', state } satisfies WsServerMessage));
      }
      const liveMsg =
        acpManager.getActiveTurnMessage(conv.id) || getActiveApiTurnMessage(conv.id);
      if (liveMsg) {
        ws.send(JSON.stringify({ type: 'message_snapshot', message: liveMsg, replace: true } satisfies WsServerMessage));
      } else {
        const persisted = listUserMessages(conv.id, clientState.userId);
        const latest = persisted[persisted.length - 1];
        if (latest) {
          ws.send(
            JSON.stringify({
              type: 'message_snapshot',
              message: latest,
              replace: true,
            } satisfies WsServerMessage)
          );
        }
      }
      ws.send(
        JSON.stringify({
          type: 'queue_updated',
          conversationId: conv.id,
          queue: promptQueue.getQueue(conv.id),
        } satisfies WsServerMessage)
      );
      ws.send(
        JSON.stringify({
          type: 'context_usage',
          conversationId: conv.id,
          usage: computeConversationContextUsage({
            conversationId: conv.id,
            userId: clientState.userId,
            userRole: clientState.role,
          }),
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
      const resolvedForMode = resolveModelOrAgentForUser(
        conv.modelEntryId,
        clientState.userId,
        clientState.role
      );
      const impliedPolicy = derivePermissionPolicyForMode(msg.modeId, 'ask');
      if (
        impliedPolicy &&
        resolvedForMode &&
        !isPermissionPolicyAllowed(impliedPolicy, resolvedForMode.maxPermissionPolicy)
      ) {
        return;
      }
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
      const resolved = resolveModelOrAgentForUser(
        msg.modelEntryId,
        clientState.userId,
        clientState.role
      );
      if (!resolved) {
        ws.send(
          JSON.stringify({
            type: 'turn_complete',
            conversationId: msg.conversationId,
            messageId: '',
            error: 'Selected model is currently unavailable or restricted for your account.',
          } satisfies WsServerMessage)
        );
        return;
      }

      const explicitPolicy = normalizePermissionPolicy(msg.permissionPolicy);
      let conv = getUserConversation(msg.conversationId, clientState.userId);
      if (!conv) {
        conv = createConversation({
          id: msg.conversationId,
          userId: clientState.userId,
          modelEntryId: msg.modelEntryId,
          permissionPolicy: clampPermissionPolicy(
            explicitPolicy ?? resolved.defaultPermissionPolicy,
            resolved.maxPermissionPolicy
          ),
        });
      }
      clientState.conversations.add(conv.id);
      if (wsOrigin) setConversationOrigin(conv.id, wsOrigin);

      const attachments = sanitizeSubmittedAttachments(clientState.userId, conv.id, msg.attachments);
      if (!msg.content?.trim() && (!attachments || attachments.length === 0)) {
        return;
      }

      let promptContent = msg.content || '';
      const siteSettings = getSiteSettings();
      if (siteSettings.chatCollaborationEnabled && Array.isArray(msg.referencedConversationIds)) {
        const refIds = sanitizeReferencedChatIds(msg.referencedConversationIds, conv.id);
        if (refIds.length > 0) {
          const allUserModels = listUserModelsAndAgents(clientState.userId, clientState.role, true);
          const modelNames = new Map(allUserModels.map((m) => [m.id, m.displayName]));
          const refContexts: ReferencedChatContext[] = [];
          for (const refId of refIds) {
            const refConv = getUserConversation(refId, clientState.userId);
            if (!refConv) continue; // Strict tenant isolation
            const refMsgs = listUserMessages(refConv.id, clientState.userId);
            refContexts.push({
              id: refConv.id,
              title: refConv.title,
              modelDisplayName: modelNames.get(refConv.modelEntryId),
              totalMessages: refMsgs.length,
            });
          }
          promptContent = prependReferencedChatsToPrompt(promptContent, refContexts);
        }
      }

      const effectivePolicy = clampPermissionPolicy(
        explicitPolicy ?? conv.permissionPolicy ?? resolved.defaultPermissionPolicy,
        resolved.maxPermissionPolicy
      );

      await promptQueue.submit(
        {
          conversationId: conv.id,
          userId: clientState.userId,
          content: promptContent,
          attachments,
          modelEntryId: resolved.agent ? resolved.agent.id : resolved.modelEntry.id,
          permissionPolicy: effectivePolicy,
          thinkingLevel:
            msg.thinkingLevel ?? conv.thinkingLevel ?? resolved.modelEntry.defaultThinkingLevel ?? null,
        },
        msg.deliveryMode === 'queue' ? 'queue' : 'steer'
      );
    }
  });

  ws.on('close', () => {
    wsClients.delete(ws);
    handleDeviceSocketClosed(ws);
  });
});

process.on('SIGINT', async () => {
  log('info', 'server', 'Shutting down (SIGINT)');
  cancelAllDeviceCallsOnShutdown();
  acpManager.stopReaper();
  await acpManager.closeAll();
  await closeAllSocketServers();
  process.exit(0);
});
process.on('SIGTERM', async () => {
  log('info', 'server', 'Shutting down (SIGTERM)');
  cancelAllDeviceCallsOnShutdown();
  acpManager.stopReaper();
  await acpManager.closeAll();
  await closeAllSocketServers();
  process.exit(0);
});

server.listen(PORT, () => {
  browserManager.setBroadcaster(broadcast);
  void browserManager.cleanupOrphans();
  log('info', 'server', `Ensemble multi-user server listening on http://localhost:${PORT}`, { logDir: LOG_DIR });
});
