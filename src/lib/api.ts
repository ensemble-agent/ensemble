import {
  formatModelDisplayName,
  inferModelIcon,
} from '../../shared/model-providers';
import type {
  AcpAuthAccountInfo,
  AcpAuthFlowState,
  AcpAuthMethodInfo,
  AcpAuthState,
  AcpRegistryAgent,
  AdminUserSummary,
  ArtifactItem,
  ArtifactType,
  ChatMessage,
  Conversation,
  DetectedContainerPort,
  ManagedContainerInfo,
  ModelAccessScope,
  ModelEntry,
  ModelIconKey,
  PermissionPolicy,
  PortForward,
  ProviderAccount,
  ProviderConfig,
  SessionRuntimeState,
  SiteSettings,
  ThinkingLevel,
  UserModelOption,
  UserPublic,
  UserRole,
  WorkspaceFileEntry,
} from '../../shared/types';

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
  maxUploadSizeMb: number;
  modelPickerSplitByProvider: boolean;
}> {
  return apiFetch('/api/auth/status');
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

// ---- User Models & Conversations ----
export async function fetchUserModels(): Promise<UserModelOption[]> {
  const data = await apiFetch<{ models: UserModelOption[] }>('/api/models');
  return data.models;
}

export async function fetchConversations(): Promise<Conversation[]> {
  const data = await apiFetch<{ conversations: Conversation[] }>('/api/conversations');
  return data.conversations;
}

export async function createConversation(input?: {
  modelEntryId?: string;
  permissionPolicy?: PermissionPolicy;
  thinkingLevel?: ThinkingLevel | null;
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
}> {
  return apiFetch(`/api/conversations/${id}`);
}

export async function patchConversation(
  id: string,
  patch: Partial<Pick<Conversation, 'title' | 'modelEntryId' | 'permissionPolicy' | 'thinkingLevel' | 'pinned'>>
): Promise<Conversation> {
  const data = await apiFetch<{ conversation: Conversation }>(`/api/conversations/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  return data.conversation;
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

export async function adminUpdateSettings(patch: Partial<SiteSettings>): Promise<SiteSettings> {
  const data = await apiFetch<{ settings: SiteSettings }>('/api/admin/settings', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  return data.settings;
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
  id: string
): Promise<{ added: ModelEntry[]; error?: string }> {
  return apiFetch(`/api/admin/providers/${id}/scan`, { method: 'POST' });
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
  model: Partial<ModelEntry> & { rawModelId: string; providerId: string }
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
    accessScope?: ModelAccessScope;
    systemPrompt?: string | null;
    temperature?: number | null;
    accountId?: string | null;
    thinkingLevels?: ThinkingLevel[] | null;
    defaultThinkingLevel?: ThinkingLevel | null;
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

// Client preview helper mirroring shared model-providers
export function previewFormattedModelName(rawModelId: string): string {
  if (!rawModelId.trim()) return '';
  return formatModelDisplayName(rawModelId);
}

export function previewModelIcon(rawModelId: string): ModelIconKey {
  return inferModelIcon(rawModelId);
}
