import type {
  ChatMessage,
  Conversation,
  HarnessConfig,
  PermissionPolicy,
  SessionRuntimeState,
} from '../../shared/types';

export async function fetchHarnesses(): Promise<HarnessConfig[]> {
  const res = await fetch('/api/harnesses');
  if (!res.ok) throw new Error('Failed to load harnesses');
  const data = (await res.json()) as { harnesses: HarnessConfig[] };
  return data.harnesses;
}

export async function saveHarness(
  harness: Partial<HarnessConfig> & { name: string; kind: HarnessConfig['kind'] }
): Promise<HarnessConfig> {
  const isUpdate = Boolean(harness.id);
  const res = await fetch(isUpdate ? `/api/harnesses/${harness.id}` : '/api/harnesses', {
    method: isUpdate ? 'PUT' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(harness),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || 'Failed to save harness');
  }
  const data = (await res.json()) as { harness: HarnessConfig };
  return data.harness;
}

export async function removeHarness(id: string): Promise<void> {
  const res = await fetch(`/api/harnesses/${id}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('Failed to delete harness');
}

export async function probeHarness(
  id: string,
  cwd?: string
): Promise<{
  ok: boolean;
  protocolVersion?: number;
  agentInfo?: { name?: string; title?: string; version?: string } | null;
  agentCapabilities?: unknown;
  authMethods?: unknown;
  error?: string;
  durationMs: number;
}> {
  const res = await fetch(`/api/harnesses/${id}/probe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cwd }),
  });
  if (!res.ok) throw new Error('Probe request failed');
  return res.json();
}

export async function fetchConversations(): Promise<Conversation[]> {
  const res = await fetch('/api/conversations');
  if (!res.ok) throw new Error('Failed to load conversations');
  const data = (await res.json()) as { conversations: Conversation[] };
  return data.conversations;
}

export async function createConversation(input?: {
  harnessId?: string;
  modelId?: string | null;
  cwd?: string;
  permissionPolicy?: PermissionPolicy;
}): Promise<Conversation> {
  const res = await fetch('/api/conversations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input ?? {}),
  });
  if (!res.ok) throw new Error('Failed to create conversation');
  const data = (await res.json()) as { conversation: Conversation };
  return data.conversation;
}

export async function fetchConversationDetail(id: string): Promise<{
  conversation: Conversation;
  messages: ChatMessage[];
  runtimeState: SessionRuntimeState | null;
}> {
  const res = await fetch(`/api/conversations/${id}`);
  if (!res.ok) throw new Error('Failed to load conversation');
  return res.json();
}

export async function patchConversation(
  id: string,
  patch: Partial<
    Pick<
      Conversation,
      'title' | 'harnessId' | 'modelId' | 'cwd' | 'permissionPolicy' | 'systemPrompt' | 'pinned'
    >
  >
): Promise<Conversation> {
  const res = await fetch(`/api/conversations/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error('Failed to update conversation');
  const data = (await res.json()) as { conversation: Conversation };
  return data.conversation;
}

export async function removeConversation(id: string): Promise<void> {
  const res = await fetch(`/api/conversations/${id}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('Failed to delete conversation');
}

export async function truncateConversationMessages(
  id: string,
  createdAt: number
): Promise<ChatMessage[]> {
  const res = await fetch(`/api/conversations/${id}/truncate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ createdAt }),
  });
  if (!res.ok) throw new Error('Failed to truncate messages');
  const data = (await res.json()) as { messages: ChatMessage[] };
  return data.messages;
}

export async function fetchHealth(): Promise<{
  ok: boolean;
  projectRoot: string;
  dockerAvailable?: boolean;
}> {
  const res = await fetch('/api/health');
  if (!res.ok) throw new Error('API health check failed');
  return res.json();
}

export interface ManagedContainerInfo {
  name: string;
  image: string;
  status: string;
  conversationId: string;
  harnessId: string;
  createdAt: string;
}

export async function fetchContainers(): Promise<ManagedContainerInfo[]> {
  const res = await fetch('/api/containers');
  if (!res.ok) return [];
  const data = (await res.json()) as { containers: ManagedContainerInfo[] };
  return data.containers;
}

export async function killContainer(name: string): Promise<void> {
  await fetch(`/api/containers/${encodeURIComponent(name)}`, { method: 'DELETE' });
}

export async function listDirectories(path?: string): Promise<{
  current: string;
  parent: string;
  entries: Array<{ name: string; path: string }>;
}> {
  const url = path ? `/api/fs/dirs?path=${encodeURIComponent(path)}` : '/api/fs/dirs';
  const res = await fetch(url);
  if (!res.ok) throw new Error('Unable to read directory');
  return res.json();
}
