import {
  formatModelDisplayName,
  inferModelIcon,
} from '../../shared/model-providers';
import type {
  AcpAuthAccountInfo,
  AcpAuthFlowState,
  AcpAuthMethodInfo,
  AcpAuthState,
  AcpCommandInfo,
  AcpRegistryAgent,
  AdminUserSummary,
  AdminBrowserContainerInfo,
  AgentConfig,
  AgentFileInfo,
  AgentToolsConfig,
  AntigravityAppArmorEnforcementResult,
  ArtifactItem,
  ArtifactType,
  BrowserSessionState,
  ChatAttachment,
  ChatMessage,
  ChatShareMode,
  Conversation,
  ConversationContextUsage,
  ConversationSearchResult,
  CustomPrompt,
  CustomSkill,
  DetectedContainerPort,
  ManagedContainerInfo,
  McpMarketplaceItem,
  McpOAuthFlowState,
  McpServerConfig,
  McpToolSummary,
  ModelAccessScope,
  ModelEntry,
  ModelIconKey,
  PermissionPolicy,
  PortForward,
  Project,
  ProviderAccount,
  ProviderConfig,
  SessionRuntimeState,
  SharedChatPayload,
  SiteSettings,
  SpeechEngineMode,
  ThinkingLevel,
  UserMcpServerView,
  UserModelOption,
  UserPublic,
  UserRole,
  UserVoicePreferences,
  WorkspaceFileEntry,
  WorkspaceGitDiffResult,
  WorkspaceGitStatus,
  WorkspaceSearchResult,
  LogEntry,
  LogLevel,
} from '../../shared/types';
import { reportClientLog } from './clientLogs';

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    if (res.status >= 500) {
      reportClientLog('error', `${init?.method ?? 'GET'} ${url.split('?')[0]} failed: ${res.status}`);
    }
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `Request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

// ---- Auth ----
export function fetchAuthStatus(): Promise<{
  user: UserPublic | null;
  hasUsers: boolean;
  allowRegistration: boolean;
  portForwardingEnabled: boolean;
  workspaceExplorerEnabled: boolean;
  artifactsEnabled: boolean;
  browserEnabled?: boolean;
  maxUploadSizeMb: number;
  modelPickerSplitByProvider: boolean;
  customAgentsEnabled?: boolean;
  customMcpEnabled?: boolean;
  tasksEnabled?: boolean;
  customPromptsEnabled?: boolean;
  customSkillsEnabled?: boolean;
  projectsEnabled?: boolean;
  mcpMarketplaceEnabled?: boolean;
  userCustomMcpEnabled?: boolean;
  allowUserInternalMcpUrls?: boolean;
  contextIndicatorEnabled?: boolean;
  defaultContextWindowTokens?: number;
  autoCompactEnabled?: boolean;
  autoCompactThresholdPercent?: number;
  voiceInputEnabled?: boolean;
  ttsEnabled?: boolean;
  sttMode?: SpeechEngineMode;
  ttsMode?: SpeechEngineMode;
  liveVoiceEnabled?: boolean;
  liveVoiceCameraEnabled?: boolean;
  draftsEnabled?: boolean;
  fileUploadsEnabled?: boolean;
  chatSharingEnabled?: boolean;
  allowPublicChatSharing?: boolean;
  chatCollaborationEnabled?: boolean;
  notificationsEnabled?: boolean;
}> {
  return apiFetch('/api/auth/status');
}

export async function transcribeAudioBlob(blob: Blob): Promise<string> {
  const mimeType = blob.type || 'audio/webm';
  const cleanMime = mimeType.split(';')[0].trim().toLowerCase();
  const ext = cleanMime.includes('wav')
    ? 'wav'
    : cleanMime.includes('mpeg') || cleanMime.includes('mp3')
      ? 'mp3'
      : cleanMime.includes('mp4') || cleanMime.includes('m4a')
        ? 'm4a'
        : cleanMime.includes('ogg')
          ? 'ogg'
          : cleanMime.includes('flac')
            ? 'flac'
            : 'webm';
  const res = await fetch(
    `/api/audio/transcribe?mimeType=${encodeURIComponent(mimeType)}&filename=${encodeURIComponent(`recording.${ext}`)}`,
    {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/octet-stream',
      },
      body: blob,
    }
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `Transcription failed (${res.status})`);
  }
  const data = (await res.json()) as { text?: string };
  return data.text ?? '';
}

export async function synthesizeSpeechAudio(text: string): Promise<Blob> {
  const res = await fetch('/api/audio/speech', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `Text-to-Speech failed (${res.status})`);
  }
  return res.blob();
}

export function registerAccount(input: {
  username: string;
  email: string;
  password: string;
}): Promise<{ user: UserPublic }> {
  return apiFetch('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function loginAccount(input: {
  identifier: string;
  password: string;
}): Promise<{ user: UserPublic }> {
  return apiFetch('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function logoutAccount(): Promise<{ ok: boolean }> {
  return apiFetch('/api/auth/logout', { method: 'POST' });
}

// ---- User Models, Visibility, Agents & MCP Connections ----
export async function fetchUserModels(includeHidden = false): Promise<UserModelOption[]> {
  const qs = includeHidden ? '?includeHidden=1' : '';
  const data = await apiFetch<{ models: UserModelOption[] }>(`/api/models${qs}`);
  return data.models;
}

export function fetchModelCommands(modelId: string): Promise<{ commands: AcpCommandInfo[] }> {
  return apiFetch(`/api/models/${encodeURIComponent(modelId)}/commands`);
}

export async function toggleUserHiddenModel(
  entryId: string,
  hidden: boolean
): Promise<string[]> {
  const data = await apiFetch<{ hiddenIds: string[] }>('/api/user/hidden-models/toggle', {
    method: 'POST',
    body: JSON.stringify({ entryId, hidden }),
  });
  return data.hiddenIds;
}

export async function saveUserHiddenModels(hiddenIds: string[]): Promise<string[]> {
  const data = await apiFetch<{ hiddenIds: string[] }>('/api/user/hidden-models', {
    method: 'PUT',
    body: JSON.stringify({ hiddenIds }),
  });
  return data.hiddenIds;
}

export async function saveUserModelPermission(
  entryId: string,
  permissionPolicy: PermissionPolicy | null
): Promise<UserModelOption | null> {
  const data = await apiFetch<{ entry: UserModelOption | null }>('/api/user/model-permissions', {
    method: 'PUT',
    body: JSON.stringify({ entryId, permissionPolicy }),
  });
  return data.entry;
}

export async function fetchUserAgents(): Promise<{
  agents: AgentConfig[];
  customAgentsEnabled: boolean;
}> {
  return apiFetch('/api/agents');
}

export async function saveUserAgent(input: {
  id?: string;
  name: string;
  description?: string;
  iconKey?: ModelIconKey;
  baseModelId: string;
  systemPrompt?: string;
  temperature?: number | null;
  defaultThinkingLevel?: ThinkingLevel | null;
  defaultPermissionPolicy?: PermissionPolicy | null;
  enabledTools?: AgentToolsConfig;
  enabled?: boolean;
}): Promise<AgentConfig> {
  const url = input.id ? `/api/agents/${encodeURIComponent(input.id)}` : '/api/agents';
  const method = input.id ? 'PUT' : 'POST';
  const data = await apiFetch<{ agent: AgentConfig }>(url, {
    method,
    body: JSON.stringify(input),
  });
  return data.agent;
}

export function deleteUserAgent(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/agents/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function uploadUserAgentFile(agentId: string, file: File): Promise<AgentFileInfo> {
  const res = await fetch(
    `/api/agents/${encodeURIComponent(agentId)}/files?filename=${encodeURIComponent(file.name)}`,
    {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    }
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `Upload failed (${res.status})`);
  }
  const data = (await res.json()) as { file: AgentFileInfo };
  return data.file;
}

export function deleteUserAgentFile(agentId: string, fileId: string): Promise<{ ok: boolean }> {
  return apiFetch(
    `/api/agents/${encodeURIComponent(agentId)}/files/${encodeURIComponent(fileId)}`,
    { method: 'DELETE' }
  );
}

export async function fetchUserMcpServers(): Promise<{
  servers: UserMcpServerView[];
  marketplace: McpMarketplaceItem[];
  customMcpEnabled: boolean;
  mcpMarketplaceEnabled: boolean;
  userCustomMcpEnabled: boolean;
  allowUserInternalMcpUrls?: boolean;
}> {
  return apiFetch('/api/mcp/servers');
}

export async function installMarketplaceMcpServer(serverId: string): Promise<{
  servers: UserMcpServerView[];
  marketplace: McpMarketplaceItem[];
}> {
  return apiFetch(`/api/mcp/marketplace/${encodeURIComponent(serverId)}/install`, {
    method: 'POST',
  });
}

export async function uninstallMarketplaceMcpServer(serverId: string): Promise<{
  servers: UserMcpServerView[];
  marketplace: McpMarketplaceItem[];
}> {
  return apiFetch(`/api/mcp/marketplace/${encodeURIComponent(serverId)}/install`, {
    method: 'DELETE',
  });
}

export async function saveUserPersonalMcpServer(input: {
  id?: string;
  name: string;
  description?: string;
  transport: 'http' | 'sse';
  url: string;
  bearerToken?: string;
  clearSecret?: boolean;
  enabled?: boolean;
}): Promise<{ server: McpServerConfig; servers: UserMcpServerView[] }> {
  return apiFetch('/api/mcp/personal', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function testUserPersonalMcpServer(serverId: string): Promise<{
  ok: boolean;
  tools: McpToolSummary[];
  error?: string;
  servers: UserMcpServerView[];
}> {
  return apiFetch(`/api/mcp/personal/${encodeURIComponent(serverId)}/test`, {
    method: 'POST',
  });
}

export async function deleteUserPersonalMcpServer(serverId: string): Promise<{
  ok: boolean;
  servers: UserMcpServerView[];
}> {
  return apiFetch(`/api/mcp/personal/${encodeURIComponent(serverId)}`, {
    method: 'DELETE',
  });
}

export async function toggleUserMcpServer(
  serverId: string,
  enabled: boolean
): Promise<UserMcpServerView[]> {
  const data = await apiFetch<{ servers: UserMcpServerView[] }>(
    `/api/mcp/servers/${encodeURIComponent(serverId)}/toggle`,
    { method: 'PUT', body: JSON.stringify({ enabled }) }
  );
  return data.servers;
}

export async function saveUserMcpCredentials(
  serverId: string,
  values: Record<string, string>,
  accountLabel?: string
): Promise<UserMcpServerView[]> {
  const data = await apiFetch<{ servers: UserMcpServerView[] }>(
    `/api/mcp/servers/${encodeURIComponent(serverId)}/credentials`,
    { method: 'POST', body: JSON.stringify({ values, accountLabel }) }
  );
  return data.servers;
}

export async function disconnectUserMcpServer(serverId: string): Promise<UserMcpServerView[]> {
  const data = await apiFetch<{ servers: UserMcpServerView[] }>(
    `/api/mcp/servers/${encodeURIComponent(serverId)}/credentials`,
    { method: 'DELETE' }
  );
  return data.servers;
}

export async function startUserMcpOAuth(serverId: string): Promise<McpOAuthFlowState> {
  const data = await apiFetch<{ flow: McpOAuthFlowState }>(
    `/api/mcp/servers/${encodeURIComponent(serverId)}/oauth/start`,
    { method: 'POST' }
  );
  return data.flow;
}

export async function pollUserMcpOAuth(flowId: string): Promise<McpOAuthFlowState> {
  const data = await apiFetch<{ flow: McpOAuthFlowState }>(
    `/api/mcp/oauth/flows/${encodeURIComponent(flowId)}`
  );
  return data.flow;
}

export async function completeUserMcpOAuth(
  flowId: string,
  payload: { code?: string; callbackUrl?: string }
): Promise<{ flow: McpOAuthFlowState; servers: UserMcpServerView[] }> {
  return apiFetch(`/api/mcp/oauth/flows/${encodeURIComponent(flowId)}/complete`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchConversations(): Promise<Conversation[]> {
  const data = await apiFetch<{ conversations: Conversation[] }>('/api/conversations');
  return data.conversations;
}

export async function createConversation(input?: {
  modelEntryId?: string;
  permissionPolicy?: PermissionPolicy;
  thinkingLevel?: ThinkingLevel | null;
  projectId?: string | null;
  mcpServerIds?: string[] | null;
  reuseEmpty?: boolean;
}): Promise<Conversation> {
  const data = await apiFetch<{ conversation: Conversation }>('/api/conversations', {
    method: 'POST',
    body: JSON.stringify(input ?? {}),
  });
  return data.conversation;
}

export function fetchConversationDetail(id: string): Promise<{
  conversation: Conversation;
  messages: ChatMessage[];
  runtimeState: SessionRuntimeState | null;
  forwards: PortForward[];
  artifacts: ArtifactItem[];
  contextUsage?: ConversationContextUsage | null;
}> {
  return apiFetch(`/api/conversations/${id}`);
}

export async function fetchContextPreview(params: {
  modelEntryId?: string;
  projectId?: string | null;
  mcpServerIds?: string[] | null;
}): Promise<ConversationContextUsage> {
  const qs = new URLSearchParams();
  if (params.modelEntryId) qs.set('modelEntryId', params.modelEntryId);
  if (params.projectId) qs.set('projectId', params.projectId);
  if (params.mcpServerIds === null || params.mcpServerIds === undefined) {
    qs.set('mcpServerIds', '__default__');
  } else {
    qs.set('mcpServerIds', params.mcpServerIds.join(','));
  }
  const data = await apiFetch<{ usage: ConversationContextUsage }>(
    `/api/context/preview?${qs.toString()}`
  );
  return data.usage;
}

export async function fetchConversationContext(
  conversationId: string
): Promise<ConversationContextUsage> {
  const data = await apiFetch<{ usage: ConversationContextUsage }>(
    `/api/conversations/${encodeURIComponent(conversationId)}/context`
  );
  return data.usage;
}

export async function compactConversation(conversationId: string): Promise<{
  compacted: boolean;
  conversation: Conversation;
  usage: ConversationContextUsage;
}> {
  return apiFetch(`/api/conversations/${encodeURIComponent(conversationId)}/compact`, {
    method: 'POST',
  });
}

export async function patchConversation(
  id: string,
  patch: Partial<
    Pick<
      Conversation,
      | 'title'
      | 'modelEntryId'
      | 'permissionPolicy'
      | 'thinkingLevel'
      | 'pinned'
      | 'archived'
      | 'unreadCount'
      | 'projectId'
      | 'mcpServerIds'
    >
  >
): Promise<Conversation> {
  const data = await apiFetch<{ conversation: Conversation }>(`/api/conversations/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  return data.conversation;
}

export async function searchConversations(
  query: string,
  includeArchived = false
): Promise<ConversationSearchResult[]> {
  const qs = new URLSearchParams({ q: query });
  if (includeArchived) qs.set('includeArchived', '1');
  const data = await apiFetch<{ results: ConversationSearchResult[] }>(
    `/api/conversations/search?${qs.toString()}`
  );
  return data.results;
}

export async function markConversationRead(id: string): Promise<Conversation> {
  const data = await apiFetch<{ conversation: Conversation }>(
    `/api/conversations/${encodeURIComponent(id)}/read`,
    { method: 'POST' }
  );
  return data.conversation;
}

export function conversationExportUrl(id: string, format: 'md' | 'json'): string {
  return `/api/conversations/${encodeURIComponent(id)}/export?format=${format}`;
}

export async function endChatSession(id: string): Promise<Conversation> {
  const data = await apiFetch<{ conversation: Conversation }>(`/api/conversations/${id}/end`, {
    method: 'POST',
  });
  return data.conversation;
}

export function removeConversation(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/conversations/${id}`, { method: 'DELETE' });
}

export async function updateConversationShare(
  id: string,
  mode: ChatShareMode | 'off',
  options?: { expiresAt?: number | null; oneTime?: boolean }
): Promise<Conversation> {
  const body: Record<string, unknown> = { mode };
  if (options?.expiresAt !== undefined) body.expiresAt = options.expiresAt;
  if (options?.oneTime !== undefined) body.oneTime = options.oneTime;
  const data = await apiFetch<{ conversation: Conversation }>(
    `/api/conversations/${encodeURIComponent(id)}/share`,
    {
      method: 'PUT',
      body: JSON.stringify(body),
    }
  );
  return data.conversation;
}

export async function fetchUserSharedLinks(): Promise<Conversation[]> {
  const data = await apiFetch<{ shares: Conversation[] }>('/api/user/shared-links');
  return data.shares;
}

export class SharedChatError extends Error {
  status: number;
  requiresAuth: boolean;
  constructor(message: string, status: number, requiresAuth = false) {
    super(message);
    this.name = 'SharedChatError';
    this.status = status;
    this.requiresAuth = requiresAuth;
  }
}

export async function fetchSharedChat(token: string): Promise<SharedChatPayload> {
  const res = await fetch(`/api/shared/${encodeURIComponent(token)}`, {
    credentials: 'include',
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as {
      error?: string;
      requiresAuth?: boolean;
    };
    throw new SharedChatError(
      err.error || `Request failed (${res.status})`,
      res.status,
      Boolean(err.requiresAuth)
    );
  }
  return res.json() as Promise<SharedChatPayload>;
}

export async function truncateConversationMessages(
  id: string,
  createdAt: number
): Promise<ChatMessage[]> {
  const data = await apiFetch<{ messages: ChatMessage[] }>(`/api/conversations/${id}/truncate`, {
    method: 'POST',
    body: JSON.stringify({ createdAt }),
  });
  return data.messages;
}

export async function editConversationMessage(
  conversationId: string,
  messageId: string,
  payload: {
    content: string;
    attachments?: ChatAttachment[];
    modelEntryId?: string;
    permissionPolicy?: PermissionPolicy;
    thinkingLevel?: ThinkingLevel | null;
  }
): Promise<{ ok: boolean; messages: ChatMessage[]; parentMessageId: string | null }> {
  return apiFetch<{ ok: boolean; messages: ChatMessage[]; parentMessageId: string | null }>(
    `/api/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/edit`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
}

export async function switchConversationMessageVersion(
  conversationId: string,
  messageId: string
): Promise<{ ok: boolean; messages: ChatMessage[]; usage?: ConversationContextUsage }> {
  return apiFetch<{ ok: boolean; messages: ChatMessage[]; usage?: ConversationContextUsage }>(
    `/api/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/switch`,
    {
      method: 'POST',
    }
  );
}

// ---- Port Forwarding ----
export async function scanConversationPorts(conversationId: string): Promise<DetectedContainerPort[]> {
  const data = await apiFetch<{ ports: DetectedContainerPort[] }>(
    `/api/conversations/${encodeURIComponent(conversationId)}/ports/scan`
  );
  return data.ports;
}

export async function createPortForward(
  conversationId: string,
  input: { port: number; label?: string; publicAccess?: boolean }
): Promise<PortForward> {
  const data = await apiFetch<{ forward: PortForward }>(
    `/api/conversations/${conversationId}/forwards`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    }
  );
  return data.forward;
}

export async function updatePortForward(
  id: string,
  patch: Partial<Pick<PortForward, 'publicAccess' | 'label' | 'status'>>
): Promise<PortForward> {
  const data = await apiFetch<{ forward: PortForward }>(`/api/forwards/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  return data.forward;
}

export function deletePortForward(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/forwards/${id}`, { method: 'DELETE' });
}

// ---- Workspace Files & Artifacts ----
export function fetchWorkspaceFiles(
  conversationId: string,
  path = ''
): Promise<{ path: string; entries: WorkspaceFileEntry[] }> {
  return apiFetch(
    `/api/conversations/${encodeURIComponent(conversationId)}/files?path=${encodeURIComponent(path)}`
  );
}

export function fetchWorkspaceFileContent(
  conversationId: string,
  path: string
): Promise<{
  path: string;
  name: string;
  size: number;
  modifiedAt: number;
  mimeType: string;
  isBinary: boolean;
  tooLarge: boolean;
  content: string;
}> {
  return apiFetch(
    `/api/conversations/${encodeURIComponent(conversationId)}/files/content?path=${encodeURIComponent(path)}`
  );
}

export function saveWorkspaceFileContent(
  conversationId: string,
  path: string,
  content: string
): Promise<{ entry: WorkspaceFileEntry }> {
  return apiFetch(`/api/conversations/${encodeURIComponent(conversationId)}/files/content`, {
    method: 'PUT',
    body: JSON.stringify({ path, content }),
  });
}

export function createWorkspaceFolder(
  conversationId: string,
  path: string
): Promise<{ entry: WorkspaceFileEntry }> {
  return apiFetch(`/api/conversations/${encodeURIComponent(conversationId)}/files/mkdir`, {
    method: 'POST',
    body: JSON.stringify({ path }),
  });
}

export async function uploadWorkspaceFile(
  conversationId: string,
  dir: string,
  file: File
): Promise<{ entry: WorkspaceFileEntry }> {
  const res = await fetch(
    `/api/conversations/${encodeURIComponent(conversationId)}/files/upload?dir=${encodeURIComponent(
      dir
    )}&filename=${encodeURIComponent(file.name)}`,
    {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/octet-stream',
      },
      body: file,
    }
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `Upload failed (${res.status})`);
  }
  return res.json() as Promise<{ entry: WorkspaceFileEntry }>;
}

export async function uploadConversationAttachment(
  conversationId: string,
  file: File
): Promise<{ attachment: ChatAttachment }> {
  const res = await fetch(
    `/api/conversations/${encodeURIComponent(conversationId)}/attachments?filename=${encodeURIComponent(
      file.name
    )}&mimeType=${encodeURIComponent(file.type || '')}`,
    {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/octet-stream',
      },
      body: file,
    }
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `Attachment upload failed (${res.status})`);
  }
  return res.json() as Promise<{ attachment: ChatAttachment }>;
}

export function deleteWorkspaceFile(
  conversationId: string,
  path: string
): Promise<{ ok: boolean; deletedPath: string }> {
  return apiFetch(
    `/api/conversations/${encodeURIComponent(conversationId)}/files?path=${encodeURIComponent(path)}`,
    { method: 'DELETE' }
  );
}

export function workspaceDownloadUrl(conversationId: string, path: string, inline = false): string {
  return `/api/conversations/${encodeURIComponent(conversationId)}/files/download?path=${encodeURIComponent(
    path
  )}${inline ? '&inline=1' : ''}`;
}

export async function fetchArtifactDetail(
  conversationId: string,
  artifactId: string
): Promise<ArtifactItem> {
  const data = await apiFetch<{ artifact: ArtifactItem }>(
    `/api/conversations/${encodeURIComponent(conversationId)}/artifacts/${encodeURIComponent(artifactId)}`
  );
  return data.artifact;
}

export async function presentWorkspaceArtifact(
  conversationId: string,
  input: { path: string; title?: string; type?: ArtifactType }
): Promise<ArtifactItem> {
  const data = await apiFetch<{ artifact: ArtifactItem }>(
    `/api/conversations/${encodeURIComponent(conversationId)}/artifacts`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    }
  );
  return data.artifact;
}

export function deleteArtifact(conversationId: string, artifactId: string): Promise<{ ok: boolean }> {
  return apiFetch(
    `/api/conversations/${encodeURIComponent(conversationId)}/artifacts/${encodeURIComponent(artifactId)}`,
    { method: 'DELETE' }
  );
}

// ---- Admin APIs ----
export async function adminFetchSettings(): Promise<SiteSettings> {
  const data = await apiFetch<{ settings: SiteSettings }>('/api/admin/settings');
  return data.settings;
}

export async function adminUpdateSettings(patch: Partial<SiteSettings>): Promise<{
  settings: SiteSettings;
  enforcement?: AntigravityAppArmorEnforcementResult;
}> {
  return apiFetch<{
    settings: SiteSettings;
    enforcement?: AntigravityAppArmorEnforcementResult;
  }>('/api/admin/settings', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function adminTestLiveVoice(): Promise<{
  ok: boolean;
  endpoint: string;
  model: string;
}> {
  return apiFetch('/api/admin/live-voice/test', { method: 'POST' });
}

export async function adminFetchProviders(): Promise<ProviderConfig[]> {
  const data = await apiFetch<{ providers: ProviderConfig[] }>('/api/admin/providers');
  return data.providers;
}

export async function adminSaveProvider(
  provider: Partial<ProviderConfig> & { name: string; kind: ProviderConfig['kind'] }
): Promise<ProviderConfig> {
  const isUpdate = Boolean(provider.id);
  const data = await apiFetch<{ provider: ProviderConfig }>(
    isUpdate ? `/api/admin/providers/${provider.id}` : '/api/admin/providers',
    {
      method: isUpdate ? 'PUT' : 'POST',
      body: JSON.stringify(provider),
    }
  );
  return data.provider;
}

export function adminDeleteProvider(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/admin/providers/${id}`, { method: 'DELETE' });
}

export function adminScanProviderModels(
  id: string,
  overwriteEdited = false
): Promise<{ added: ModelEntry[]; error?: string }> {
  return apiFetch(`/api/admin/providers/${id}/scan`, {
    method: 'POST',
    body: JSON.stringify({ overwriteEdited }),
  });
}

export function adminResetModel(id: string): Promise<{ model: ModelEntry }> {
  return apiFetch(`/api/admin/models/${encodeURIComponent(id)}/reset`, { method: 'POST' });
}

export function adminFetchLogs(opts: {
  level: LogLevel;
  query: string;
}): Promise<{ directory: string; entries: LogEntry[] }> {
  const params = new URLSearchParams({ level: opts.level, q: opts.query, limit: '300' });
  return apiFetch(`/api/admin/logs?${params}`);
}

export async function adminFetchAccounts(providerId?: string): Promise<ProviderAccount[]> {
  const url = providerId
    ? `/api/admin/accounts?providerId=${encodeURIComponent(providerId)}`
    : '/api/admin/accounts';
  const data = await apiFetch<{ accounts: ProviderAccount[] }>(url);
  return data.accounts;
}

export async function adminSaveAccount(
  account: Partial<ProviderAccount> & { providerId: string; label: string }
): Promise<ProviderAccount> {
  const isUpdate = Boolean(account.id);
  const data = await apiFetch<{ account: ProviderAccount }>(
    isUpdate ? `/api/admin/accounts/${account.id}` : '/api/admin/accounts',
    {
      method: isUpdate ? 'PUT' : 'POST',
      body: JSON.stringify(account),
    }
  );
  return data.account;
}

export async function adminResetAccount(id: string): Promise<ProviderAccount> {
  const data = await apiFetch<{ account: ProviderAccount }>(`/api/admin/accounts/${id}/reset`, {
    method: 'POST',
  });
  return data.account;
}

export function adminDeleteAccount(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/admin/accounts/${id}`, { method: 'DELETE' });
}

export function adminScanAccountModels(
  accountId: string
): Promise<{ added: ModelEntry[]; error?: string }> {
  return apiFetch(`/api/admin/accounts/${encodeURIComponent(accountId)}/scan`, {
    method: 'POST',
  });
}

export async function adminFetchModels(): Promise<ModelEntry[]> {
  const data = await apiFetch<{ models: ModelEntry[] }>('/api/admin/models');
  return data.models;
}

export async function adminSaveModel(
  model: Partial<Omit<ModelEntry, 'description'>> & {
    rawModelId: string;
    providerId: string;
    description?: string | null;
  }
): Promise<ModelEntry> {
  const isUpdate = Boolean(model.id);
  const data = await apiFetch<{ model: ModelEntry }>(
    isUpdate ? `/api/admin/models/${model.id}` : '/api/admin/models',
    {
      method: isUpdate ? 'PUT' : 'POST',
      body: JSON.stringify(model),
    }
  );
  return data.model;
}

export function adminDeleteModel(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/admin/models/${id}`, { method: 'DELETE' });
}

export async function adminBulkUpdateModels(
  modelIds: string[],
  patch: {
    iconKey?: ModelIconKey;
    providerGroup?: string | null;
    description?: string | null;
    accessScope?: ModelAccessScope;
    systemPrompt?: string | null;
    temperature?: number | null;
    accountId?: string | null;
    thinkingLevels?: ThinkingLevel[] | null;
    defaultThinkingLevel?: ThinkingLevel | null;
    contextWindowTokens?: number | null;
    defaultPermissionPolicy?: PermissionPolicy | null;
    maxPermissionPolicy?: PermissionPolicy | null;
  }
): Promise<ModelEntry[]> {
  const data = await apiFetch<{ models: ModelEntry[] }>('/api/admin/models/bulk', {
    method: 'PATCH',
    body: JSON.stringify({ modelIds, patch }),
  });
  return data.models;
}

export async function adminBulkDeleteModels(modelIds: string[]): Promise<number> {
  const data = await apiFetch<{ deleted: number }>('/api/admin/models/bulk', {
    method: 'PATCH',
    body: JSON.stringify({ modelIds, delete: true }),
  });
  return data.deleted;
}

export async function adminFetchContainers(): Promise<ManagedContainerInfo[]> {
  const data = await apiFetch<{ containers: ManagedContainerInfo[] }>('/api/admin/containers');
  return data.containers;
}

export function adminStopContainer(name: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/admin/containers/${encodeURIComponent(name)}/stop`, { method: 'POST' });
}

export function adminRemoveContainer(name: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/admin/containers/${encodeURIComponent(name)}`, { method: 'DELETE' });
}

export function adminReapContainers(): Promise<{
  ok: boolean;
  affected: number;
  containers: ManagedContainerInfo[];
}> {
  return apiFetch('/api/admin/containers/reap', { method: 'POST' });
}

export async function adminFetchForwards(): Promise<PortForward[]> {
  const data = await apiFetch<{ forwards: PortForward[] }>('/api/admin/forwards');
  return data.forwards;
}

export function adminDeleteForward(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/admin/forwards/${id}`, { method: 'DELETE' });
}

export async function adminFetchUsers(): Promise<AdminUserSummary[]> {
  const data = await apiFetch<{ users: AdminUserSummary[] }>('/api/admin/users');
  return data.users;
}

export async function adminUpdateUser(
  id: string,
  payload: { role?: UserRole; email?: string; newPassword?: string }
): Promise<{ user: AdminUserSummary; passwordReset: boolean }> {
  return apiFetch(`/api/admin/users/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function adminUpdateUserRole(id: string, role: UserRole): Promise<AdminUserSummary> {
  const data = await adminUpdateUser(id, { role });
  return data.user;
}

export interface AdminUserChatSummary extends Conversation {
  diskUsageBytes: number;
}

export async function adminFetchUserChats(
  userId: string
): Promise<{ user: UserPublic; chats: AdminUserChatSummary[] }> {
  return apiFetch(`/api/admin/users/${encodeURIComponent(userId)}/chats`);
}

export async function adminFetchUserChatMessages(
  userId: string,
  convId: string
): Promise<{ conversation: Conversation; messages: ChatMessage[]; artifacts: ArtifactItem[] }> {
  return apiFetch(
    `/api/admin/users/${encodeURIComponent(userId)}/chats/${encodeURIComponent(convId)}/messages`
  );
}

export async function adminDeleteUserChat(userId: string, convId: string): Promise<{ ok: boolean }> {
  return apiFetch(
    `/api/admin/users/${encodeURIComponent(userId)}/chats/${encodeURIComponent(convId)}`,
    { method: 'DELETE' }
  );
}

export async function adminFetchUserChatFiles(
  userId: string,
  convId: string,
  dirPath = ''
): Promise<{ path: string; entries: WorkspaceFileEntry[] }> {
  return apiFetch(
    `/api/admin/users/${encodeURIComponent(userId)}/chats/${encodeURIComponent(convId)}/files?path=${encodeURIComponent(
      dirPath
    )}`
  );
}

export async function adminFetchUserChatFileContent(
  userId: string,
  convId: string,
  filePath: string
): Promise<{
  file: {
    path: string;
    name: string;
    size: number;
    mimeType: string;
    isBinary: boolean;
    tooLarge: boolean;
    content: string;
  };
}> {
  return apiFetch(
    `/api/admin/users/${encodeURIComponent(userId)}/chats/${encodeURIComponent(convId)}/files/content?path=${encodeURIComponent(
      filePath
    )}`
  );
}

export async function adminDeleteUserChatFile(
  userId: string,
  convId: string,
  filePath: string
): Promise<{ ok: boolean }> {
  return apiFetch(
    `/api/admin/users/${encodeURIComponent(userId)}/chats/${encodeURIComponent(convId)}/files?path=${encodeURIComponent(
      filePath
    )}`,
    { method: 'DELETE' }
  );
}

export function adminUserChatFileDownloadUrl(
  userId: string,
  convId: string,
  filePath: string
): string {
  return `/api/admin/users/${encodeURIComponent(userId)}/chats/${encodeURIComponent(convId)}/files/download?path=${encodeURIComponent(
    filePath
  )}`;
}

// ---- Admin ACP Registry & Account Auth ----
export async function adminFetchRegistry(query = ''): Promise<AcpRegistryAgent[]> {
  const url = query
    ? `/api/admin/registry?q=${encodeURIComponent(query)}`
    : '/api/admin/registry';
  const data = await apiFetch<{ agents: AcpRegistryAgent[] }>(url);
  return data.agents;
}

export function adminInstallRegistryAgent(
  agentId: string
): Promise<{ provider: ProviderConfig; scannedModels: number; account?: ProviderAccount }> {
  return apiFetch(`/api/admin/registry/${encodeURIComponent(agentId)}/install`, {
    method: 'POST',
  });
}

export function adminUninstallRegistryAgent(providerId: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/admin/registry/${encodeURIComponent(providerId)}`, {
    method: 'DELETE',
  });
}

export function adminDiscoverAccountAuth(accountId: string): Promise<{
  account: ProviderAccount;
  authState: AcpAuthState;
  authMethods: AcpAuthMethodInfo[];
  authAccounts: AcpAuthAccountInfo[];
}> {
  return apiFetch(`/api/admin/accounts/${encodeURIComponent(accountId)}/auth/discover`, {
    method: 'POST',
  });
}

export async function adminStartAccountLogin(
  accountId: string,
  methodId?: string
): Promise<AcpAuthFlowState> {
  const data = await apiFetch<{ flow: AcpAuthFlowState }>(
    `/api/admin/accounts/${encodeURIComponent(accountId)}/auth/login`,
    {
      method: 'POST',
      body: JSON.stringify({ methodId }),
    }
  );
  return data.flow;
}

export async function adminPollAuthFlow(flowId: string): Promise<AcpAuthFlowState> {
  const data = await apiFetch<{ flow: AcpAuthFlowState }>(
    `/api/admin/auth/flows/${encodeURIComponent(flowId)}`
  );
  return data.flow;
}

export async function adminRespondAuthFlow(
  flowId: string,
  payload: {
    action: 'accept' | 'decline';
    values?: Record<string, unknown>;
    input?: string;
    callbackUrl?: string;
  }
): Promise<AcpAuthFlowState> {
  const data = await apiFetch<{ flow: AcpAuthFlowState }>(
    `/api/admin/auth/flows/${encodeURIComponent(flowId)}/respond`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
  return data.flow;
}

export async function adminLogoutAccount(accountId: string): Promise<ProviderAccount> {
  const data = await apiFetch<{ account: ProviderAccount }>(
    `/api/admin/accounts/${encodeURIComponent(accountId)}/auth/logout`,
    { method: 'POST' }
  );
  return data.account;
}

export async function adminCompleteManualAccountAuth(accountId: string): Promise<ProviderAccount> {
  const data = await apiFetch<{ account: ProviderAccount }>(
    `/api/admin/accounts/${encodeURIComponent(accountId)}/auth/complete-manual`,
    { method: 'POST' }
  );
  return data.account;
}

export async function adminRelayAccountOAuthCallback(
  accountId: string,
  callbackUrl: string
): Promise<{ ok: boolean; message: string }> {
  return apiFetch(`/api/admin/accounts/${encodeURIComponent(accountId)}/auth/relay`, {
    method: 'POST',
    body: JSON.stringify({ callbackUrl }),
  });
}

// ---- Admin Custom MCP Servers & Global Agents ----
export async function adminFetchMcpServers(): Promise<McpServerConfig[]> {
  const data = await apiFetch<{ servers: McpServerConfig[] }>('/api/admin/mcp/servers');
  return data.servers;
}

export async function adminSaveMcpServer(
  input: Partial<McpServerConfig> & { name: string }
): Promise<McpServerConfig> {
  const url = input.id
    ? `/api/admin/mcp/servers/${encodeURIComponent(input.id)}`
    : '/api/admin/mcp/servers';
  const method = input.id ? 'PUT' : 'POST';
  const data = await apiFetch<{ server: McpServerConfig }>(url, {
    method,
    body: JSON.stringify(input),
  });
  return data.server;
}

export function adminDeleteMcpServer(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/admin/mcp/servers/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function adminTestMcpServer(
  id: string
): Promise<{ ok: boolean; tools: McpToolSummary[]; error?: string; server: McpServerConfig }> {
  return apiFetch(`/api/admin/mcp/servers/${encodeURIComponent(id)}/test`, { method: 'POST' });
}

export async function adminFetchAgents(): Promise<AgentConfig[]> {
  const data = await apiFetch<{ agents: AgentConfig[] }>('/api/admin/agents');
  return data.agents;
}

export async function adminSaveAgent(input: {
  id?: string;
  name: string;
  description?: string;
  iconKey?: ModelIconKey;
  providerGroup?: string | null;
  accessScope?: ModelAccessScope;
  baseModelId: string;
  systemPrompt?: string;
  temperature?: number | null;
  defaultThinkingLevel?: ThinkingLevel | null;
  defaultPermissionPolicy?: PermissionPolicy | null;
  maxPermissionPolicy?: PermissionPolicy | null;
  enabledTools?: AgentToolsConfig;
  enabled?: boolean;
}): Promise<AgentConfig> {
  const url = input.id ? `/api/admin/agents/${encodeURIComponent(input.id)}` : '/api/admin/agents';
  const method = input.id ? 'PUT' : 'POST';
  const data = await apiFetch<{ agent: AgentConfig }>(url, {
    method,
    body: JSON.stringify(input),
  });
  return data.agent;
}

export function adminDeleteAgent(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/admin/agents/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function adminUploadAgentFile(agentId: string, file: File): Promise<AgentFileInfo> {
  const res = await fetch(
    `/api/admin/agents/${encodeURIComponent(agentId)}/files?filename=${encodeURIComponent(file.name)}`,
    {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    }
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `Upload failed (${res.status})`);
  }
  const data = (await res.json()) as { file: AgentFileInfo };
  return data.file;
}

export function adminDeleteAgentFile(agentId: string, fileId: string): Promise<{ ok: boolean }> {
  return apiFetch(
    `/api/admin/agents/${encodeURIComponent(agentId)}/files/${encodeURIComponent(fileId)}`,
    { method: 'DELETE' }
  );
}

// ---- Custom Prompts ----
export function fetchUserPrompts(): Promise<{
  prompts: CustomPrompt[];
  customPromptsEnabled: boolean;
}> {
  return apiFetch('/api/prompts');
}

export async function saveUserPrompt(input: {
  id?: string;
  name: string;
  slug?: string;
  description?: string;
  content: string;
  enabled?: boolean;
}): Promise<CustomPrompt> {
  const data = await apiFetch<{ prompt: CustomPrompt }>('/api/prompts', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return data.prompt;
}

export function deleteUserPrompt(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/prompts/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function adminFetchPrompts(): Promise<CustomPrompt[]> {
  const data = await apiFetch<{ prompts: CustomPrompt[] }>('/api/admin/prompts');
  return data.prompts;
}

export async function adminSavePrompt(input: {
  id?: string;
  isGlobal?: boolean;
  accessScope?: ModelAccessScope;
  name: string;
  slug?: string;
  description?: string;
  content: string;
  enabled?: boolean;
}): Promise<CustomPrompt> {
  const data = await apiFetch<{ prompt: CustomPrompt }>('/api/admin/prompts', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return data.prompt;
}

export function adminDeletePrompt(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/admin/prompts/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

// ---- Skills ----
export function fetchUserSkills(): Promise<{
  skills: CustomSkill[];
  customSkillsEnabled: boolean;
}> {
  return apiFetch('/api/skills');
}

export async function saveUserSkill(input: {
  id?: string;
  name: string;
  slug?: string;
  description?: string;
  instructions: string;
  enabled?: boolean;
}): Promise<CustomSkill> {
  const data = await apiFetch<{ skill: CustomSkill }>('/api/skills', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return data.skill;
}

export async function toggleUserSkill(id: string, enabled: boolean): Promise<CustomSkill[]> {
  const data = await apiFetch<{ skills: CustomSkill[] }>(`/api/skills/${encodeURIComponent(id)}/toggle`, {
    method: 'PUT',
    body: JSON.stringify({ enabled }),
  });
  return data.skills;
}

export function deleteUserSkill(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/skills/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function adminFetchSkills(): Promise<CustomSkill[]> {
  const data = await apiFetch<{ skills: CustomSkill[] }>('/api/admin/skills');
  return data.skills;
}

export async function adminSaveSkill(input: {
  id?: string;
  isGlobal?: boolean;
  accessScope?: ModelAccessScope;
  name: string;
  slug?: string;
  description?: string;
  instructions: string;
  enabled?: boolean;
}): Promise<CustomSkill> {
  const data = await apiFetch<{ skill: CustomSkill }>('/api/admin/skills', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return data.skill;
}

export function adminDeleteSkill(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/admin/skills/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

// ---- Projects / Folders ----
export function fetchProjects(): Promise<{
  projects: Project[];
  projectsEnabled: boolean;
}> {
  return apiFetch('/api/projects');
}

export async function saveProject(input: {
  id?: string;
  name: string;
  description?: string;
  instructions?: string;
}): Promise<Project> {
  const data = await apiFetch<{ project: Project }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  return data.project;
}

export function deleteProject(id: string, deleteChats = false): Promise<{ ok: boolean }> {
  return apiFetch(
    `/api/projects/${encodeURIComponent(id)}${deleteChats ? '?deleteChats=1' : ''}`,
    { method: 'DELETE' }
  );
}

export function fetchProjectFiles(
  projectId: string,
  path = ''
): Promise<{ path: string; entries: WorkspaceFileEntry[] }> {
  const qs = path ? `?path=${encodeURIComponent(path)}` : '';
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/files${qs}`);
}

export function fetchProjectFileContent(
  projectId: string,
  path: string
): Promise<{
  path: string;
  name: string;
  size: number;
  modifiedAt: number;
  mimeType: string;
  isBinary: boolean;
  tooLarge: boolean;
  content: string;
}> {
  return apiFetch(
    `/api/projects/${encodeURIComponent(projectId)}/files/content?path=${encodeURIComponent(path)}`
  );
}

export function saveProjectFileContent(
  projectId: string,
  path: string,
  content: string
): Promise<{ entry: WorkspaceFileEntry }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/files/content`, {
    method: 'PUT',
    body: JSON.stringify({ path, content }),
  });
}

export function createProjectFolder(
  projectId: string,
  path: string
): Promise<{ entry: WorkspaceFileEntry }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/files/mkdir`, {
    method: 'POST',
    body: JSON.stringify({ path }),
  });
}

export async function uploadProjectFile(
  projectId: string,
  dir: string,
  file: File
): Promise<{ entry: WorkspaceFileEntry }> {
  const qs = new URLSearchParams({ dir, filename: file.name }).toString();
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/files/upload?${qs}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: file,
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `Upload failed (${res.status})`);
  }
  return res.json() as Promise<{ entry: WorkspaceFileEntry }>;
}

export function deleteProjectFile(
  projectId: string,
  path: string
): Promise<{ deletedPath: string }> {
  return apiFetch(
    `/api/projects/${encodeURIComponent(projectId)}/files?path=${encodeURIComponent(path)}`,
    { method: 'DELETE' }
  );
}

export function projectFileDownloadUrl(projectId: string, path: string, inline = false): string {
  const qs = new URLSearchParams({ path, ...(inline ? { inline: '1' } : {}) }).toString();
  return `/api/projects/${encodeURIComponent(projectId)}/files/download?${qs}`;
}

// Client preview helper mirroring shared model-providers
export function previewFormattedModelName(rawModelId: string): string {
  if (!rawModelId.trim()) return '';
  return formatModelDisplayName(rawModelId);
}

export function previewModelIcon(rawModelId: string): ModelIconKey {
  return inferModelIcon(rawModelId);
}

export function adminTestWebSearch(payload:
  | { mode: 'search'; query: string; provider?: string; limit?: number }
  | { mode: 'scrape'; url: string; provider?: string; maxChars?: number }
): Promise<{ ok: boolean; mode: 'search' | 'scrape'; result: Record<string, unknown> }> {
  return apiFetch('/api/admin/web-search/test', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// ---- Per-Chat Browser (Playwright) ----
export function fetchBrowserState(
  conversationId: string
): Promise<{ enabled: boolean; state: BrowserSessionState }> {
  return apiFetch(`/api/conversations/${encodeURIComponent(conversationId)}/browser`);
}

export function startBrowserSession(
  conversationId: string
): Promise<{ state: BrowserSessionState }> {
  return apiFetch(`/api/conversations/${encodeURIComponent(conversationId)}/browser/start`, {
    method: 'POST',
  });
}

export function stopBrowserSession(
  conversationId: string
): Promise<{ state: BrowserSessionState }> {
  return apiFetch(`/api/conversations/${encodeURIComponent(conversationId)}/browser/stop`, {
    method: 'POST',
  });
}

export function adminFetchBrowserContainers(): Promise<{
  containers: AdminBrowserContainerInfo[];
}> {
  return apiFetch('/api/admin/browser');
}

export function adminStopBrowserContainer(
  conversationId: string
): Promise<{ ok: boolean; containers: AdminBrowserContainerInfo[] }> {
  return apiFetch(`/api/admin/browser/${encodeURIComponent(conversationId)}/stop`, {
    method: 'POST',
  });
}

// ---- Workspace Extended (Rename, Search, ZIP, Git) ----
export async function renameWorkspaceFile(
  conversationId: string,
  from: string,
  to: string
): Promise<WorkspaceFileEntry> {
  const data = await apiFetch<{ entry: WorkspaceFileEntry }>(
    `/api/conversations/${encodeURIComponent(conversationId)}/files/rename`,
    {
      method: 'POST',
      body: JSON.stringify({ from, to }),
    }
  );
  return data.entry;
}

export async function searchWorkspaceFilesApi(
  conversationId: string,
  query: string,
  includeHidden = false
): Promise<WorkspaceSearchResult[]> {
  const qs = new URLSearchParams({ q: query });
  if (includeHidden) qs.set('hidden', '1');
  const data = await apiFetch<{ results: WorkspaceSearchResult[] }>(
    `/api/conversations/${encodeURIComponent(conversationId)}/files/search?${qs.toString()}`
  );
  return data.results;
}

export function workspaceZipUrl(
  conversationId: string,
  dirPath = '',
  includeHidden = true
): string {
  const qs = new URLSearchParams();
  if (dirPath) qs.set('path', dirPath);
  if (!includeHidden) qs.set('hidden', '0');
  const suffix = qs.toString();
  return `/api/conversations/${encodeURIComponent(conversationId)}/files/zip${suffix ? `?${suffix}` : ''}`;
}

export function fetchWorkspaceGitStatus(
  conversationId: string
): Promise<WorkspaceGitStatus> {
  return apiFetch(`/api/conversations/${encodeURIComponent(conversationId)}/git/status`);
}

export function fetchWorkspaceGitDiff(
  conversationId: string,
  filePath = '',
  staged = false
): Promise<WorkspaceGitDiffResult> {
  const qs = new URLSearchParams();
  if (filePath) qs.set('path', filePath);
  if (staged) qs.set('staged', '1');
  const suffix = qs.toString();
  return apiFetch(
    `/api/conversations/${encodeURIComponent(conversationId)}/git/diff${suffix ? `?${suffix}` : ''}`
  );
}

// ---- Per-User Voice / STT / TTS Preferences ----
export function fetchUserVoicePreferences(): Promise<{
  prefs: UserVoicePreferences;
  serverDefaults: {
    voiceInputEnabled: boolean;
    ttsEnabled: boolean;
    sttMode: SpeechEngineMode;
    sttPreset: string;
    sttModel: string;
    ttsMode: SpeechEngineMode;
    ttsPreset: string;
    ttsModel: string;
    ttsVoice: string;
  };
}> {
  return apiFetch('/api/user/voice');
}

export async function saveUserVoicePreferences(
  patch: Partial<UserVoicePreferences> & {
    sttApiKey?: string;
    ttsApiKey?: string;
    clearSttApiKey?: boolean;
    clearTtsApiKey?: boolean;
  }
): Promise<UserVoicePreferences> {
  const data = await apiFetch<{ prefs: UserVoicePreferences }>('/api/user/voice', {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
  return data.prefs;
}
