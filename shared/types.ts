import type {
  DeviceClientMessage,
  DeviceServerMessage,
} from './device-protocol.js';

export type ProviderKind = 'acp' | 'openai-compatible' | 'anthropic';

export type ApiFormat = 'openai-compatible' | 'anthropic' | 'gemini';

export type PermissionPolicy = 'ask' | 'auto-read' | 'auto-all';

export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export type UserRole = 'admin' | 'user';

export type ModelIconKey =
  | 'gemini'
  | 'claude'
  | 'openai'
  | 'codex'
  | 'opencode'
  | 'deepseek'
  | 'qwen'
  | 'glm'
  | 'grok'
  | 'kimi'
  | 'minimax'
  | 'llama'
  | 'muse'
  | 'hunyuan'
  | 'mimo'
  | 'mistral'
  | 'cohere'
  | 'perplexity'
  | 'nvidia'
  | 'phi'
  | 'nova'
  | 'ensemble'
  | 'sandbox'
  | 'agent'
  | 'spark';

export type ModelAccessScope = 'all' | 'admin_only' | 'hidden';

export interface UserPublic {
  id: string;
  username: string;
  email: string;
  role: UserRole;
  createdAt: number;
}

export interface AdminUserSummary extends UserPublic {
  conversationCount: number;
  messageCount: number;
  containersRunning: number;
  containersStopped: number;
  diskUsageBytes: number;
  lastActiveAt: number | null;
}

export interface AntigravityAppArmorEnforcementFailure {
  target: string;
  error: string;
}

export interface AntigravityAppArmorEnforcementResult {
  removed: string[];
  failed: AntigravityAppArmorEnforcementFailure[];
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  ts: string;
  level: LogLevel;
  scope: string;
  msg: string;
  data?: Record<string, unknown>;
}

export interface SiteSettings {
  allowRegistration: boolean;
  defaultContainerImage: string;
  defaultContainerMemory: string;
  defaultContainerCpus: string;
  allowAntigravityAppArmorUnconfined: boolean;
  containerIdleTimeoutMinutes: number;
  containerRetentionHours: number;
  inactiveChatDataRetentionDays: number;
  inactiveChatDeleteAfterDays: number;
  autoScanIntervalMinutes: number;
  portForwardingEnabled: boolean;
  maxPortForwardsPerUser: number;
  portForwardRetentionHours: number;
  publicBaseUrl: string;
  ensembleMcpEnabled: boolean;
  workspaceExplorerEnabled: boolean;
  maxUploadSizeMb: number;
  artifactsEnabled: boolean;
  titleGenerationEnabled: boolean;
  titleGenerationModelId: string | null;
  modelPickerSplitByProvider: boolean;
  rateLimitSwitchDelaySeconds: number;
  accountResetCheckMinutes: number;
  customAgentsEnabled: boolean;
  customMcpEnabled: boolean;
  tasksEnabled: boolean;
  customPromptsEnabled: boolean;
  customSkillsEnabled: boolean;
  projectsEnabled: boolean;
  mcpMarketplaceEnabled: boolean;
  userCustomMcpEnabled: boolean;
  allowUserInternalMcpUrls: boolean;
  contextIndicatorEnabled: boolean;
  defaultContextWindowTokens: number;
  autoCompactEnabled: boolean;
  autoCompactThresholdPercent: number;
  voiceInputEnabled: boolean;
  ttsEnabled: boolean;
  sttMode: SpeechEngineMode;
  sttPreset: SpeechApiPreset;
  sttBaseUrl: string;
  sttModel: string;
  sttHasApiKey?: boolean;
  sttApiKey?: string;
  ttsMode: SpeechEngineMode;
  ttsPreset: SpeechApiPreset;
  ttsBaseUrl: string;
  ttsModel: string;
  ttsVoice: string;
  ttsHasApiKey?: boolean;
  ttsApiKey?: string;
  liveVoiceEnabled: boolean;
  liveVoiceCameraEnabled: boolean;
  liveVoiceAutoApprovePermissions: boolean;
  liveVoicePreset: LiveVoicePreset;
  liveVoiceBaseUrl: string;
  liveVoiceModel: string;
  liveVoiceVoice: string;
  liveVoiceHasApiKey?: boolean;
  liveVoiceApiKey?: string;
  draftsEnabled: boolean;
  blockedPortForwards: string;
  fileUploadsEnabled: boolean;
  chatSharingEnabled: boolean;
  allowPublicChatSharing: boolean;
  chatCollaborationEnabled: boolean;
  notificationsEnabled: boolean;
  protectEditedModels: boolean;
  logLevel: LogLevel;
  logRetentionDays: number;
  clientLogReportingEnabled: boolean;
  deviceControlEnabled: boolean;
  deviceToolTimeoutMs: number;
  deviceAllowedTools: string[] | null;
  webSearchEnabled: boolean;
  webSearchProviders: WebSearchProviderName[];
  webSearchTimeoutMs: number;
  webSearchScrapeDirectTimeoutMs: number;
  webSearchScrapeReaderTimeoutMs: number;
  webSearchScrapeMaxChars: number;
  webSearchJinaFallbackEnabled: boolean;
  webSearchAllowPrivateUrls: boolean;
  webSearchRateLimitPerMinute: number;
  webSearchMaxConcurrent: number;
  webSearchCacheTtlSeconds: number;
  webSearchHasFirecrawlApiKey?: boolean;
  webSearchFirecrawlApiKey?: string;
  webSearchHasTavilyApiKey?: boolean;
  webSearchTavilyApiKey?: string;
  webSearchHasParallelApiKey?: boolean;
  webSearchParallelApiKey?: string;
  webSearchHasExaApiKey?: boolean;
  webSearchExaApiKey?: string;
  webSearchHasJinaApiKey?: boolean;
  webSearchJinaApiKey?: string;
  browserEnabled: boolean;
  browserIdleTimeoutMinutes: number;
  browserMaxConcurrentGlobal: number;
  browserMaxConcurrentPerUser: number;
  browserContainerImage: string;
  browserContainerMemory: string;
  browserContainerCpus: string;
  browserAllowUnsafeCode: boolean;
  browserAllowPrivateUrls: boolean;
}

export type BrowserSessionStatus = 'stopped' | 'starting' | 'running' | 'error';

export interface BrowserSessionState {
  conversationId: string;
  status: BrowserSessionStatus;
  containerName: string | null;
  url: string;
  title: string;
  agentActive: boolean;
  currentTool: string | null;
  startedAt: number | null;
  lastActiveAt: number | null;
  idleTimeoutMinutes: number;
  error: string | null;
}

export interface AdminBrowserContainerInfo extends BrowserSessionState {
  userId: string;
  username: string;
  conversationTitle: string;
  memoryLimit: string;
  cpuLimit: string;
}

export type WebSearchProviderName =
  | 'firecrawl'
  | 'tavily'
  | 'parallel'
  | 'exa'
  | 'duckduckgo';

export type ChatShareMode = 'public' | 'registered';

export interface SharedChatPayload {
  token: string;
  mode: ChatShareMode;
  title: string;
  owner: { username: string };
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
}

export type SpeechEngineMode = 'web' | 'openai';
export type SpeechApiPreset = 'openrouter' | 'groqcloud' | 'custom';
export type LiveVoicePreset = 'openrouter' | 'openai' | 'custom';

export interface ProviderConfig {
  id: string;
  name: string;
  kind: ProviderKind;
  description: string;
  command?: string;
  args?: string[];
  baseUrl?: string;
  registryAgentId?: string | null;
  registryVersion?: string | null;
  installedToolDir?: string | null;
  autoScanModels: boolean;
  lastScannedAt?: number | null;
  rateLimitSwitchDelaySeconds: number;
  containerImage?: string;
  containerMemory?: string;
  containerCpus?: string;
  enabled: boolean;
  builtIn?: boolean;
  contextWindowTokens?: number | null;
  defaultPermissionPolicy?: PermissionPolicy | null;
  maxPermissionPolicy?: PermissionPolicy | null;
  cachedCommands?: AcpCommandInfo[];
  createdAt: number;
  updatedAt: number;
  lastAccessedAt?: number | null;
}

export type AcpAuthState = 'authenticated' | 'unauthenticated' | 'not_required' | 'unknown';

export interface AcpAuthMethodInfo {
  id: string;
  name: string;
  description?: string | null;
  type: 'agent' | 'terminal' | 'env_var';
  command?: string | null;
  args?: string[];
  env?: Record<string, string>;
  envVarNames?: string[];
  link?: string | null;
  shellCommand?: string | null;
  isShellFallback?: boolean;
}

export interface AcpAuthAccountInfo {
  label: string;
  description?: string | null;
  active?: boolean;
}

export interface AcpAuthFlowState {
  flowId: string;
  accountId: string;
  providerId: string;
  methodId: string;
  phase: 'starting' | 'waiting_user' | 'verifying' | 'completed' | 'failed';
  message?: string;
  authorizationUrl?: string | null;
  requiresBrowserConsent?: boolean;
  needsCallbackRelay?: boolean;
  needsCodeInput?: boolean;
  supportsShell?: boolean;
  defaultShellCommand?: string | null;
  availableMethods?: AcpAuthMethodInfo[];
  terminalOutput?: string;
  elicitationForm?: {
    elicitationId: string;
    message: string;
    fields: Array<{ name: string; title: string; type: string; required?: boolean; secret?: boolean }>;
  } | null;
  error?: string | null;
  expiresAt: number;
}

export interface AcpRegistryAgent {
  id: string;
  name: string;
  version: string;
  description: string;
  icon?: string;
  website?: string;
  repository?: string;
  authors?: string[];
  license?: string;
  distributionKinds: Array<'binary' | 'npx' | 'uvx'>;
  supportedOnCurrentPlatform: boolean;
  /** Whether this agent is marked as tested with Ensemble (admin listing only). */
  tested?: boolean;
  installedVersion?: string | null;
}

export type AccountStatus = 'active' | 'rate_limited' | 'cooling_down' | 'disabled';

export interface ProviderAccount {
  id: string;
  providerId: string;
  label: string;
  priority: number;
  apiFormat?: ApiFormat | null;
  baseUrl?: string | null;
  hasApiKey?: boolean;
  apiKeyMasked?: string;
  apiKey?: string;
  env?: Record<string, string>;
  authSubdir?: string;
  status: AccountStatus;
  authState?: AcpAuthState;
  authMethods?: AcpAuthMethodInfo[];
  authAccounts?: AcpAuthAccountInfo[];
  rateLimitedUntil?: number | null;
  lastUsedAt?: number | null;
  lastError?: string | null;
  createdAt: number;
  updatedAt: number;
  lastAccessedAt?: number | null;
}

export interface ModelEntry {
  id: string;
  rawModelId: string;
  providerId: string;
  accountId?: string | null;
  displayName: string;
  iconKey: ModelIconKey;
  providerGroup?: string | null;
  description?: string;
  systemPrompt?: string | null;
  temperature?: number | null;
  thinkingLevels?: ThinkingLevel[] | null;
  defaultThinkingLevel?: ThinkingLevel | null;
  contextWindowTokens?: number | null;
  defaultPermissionPolicy?: PermissionPolicy | null;
  maxPermissionPolicy?: PermissionPolicy | null;
  source: 'manual' | 'scanned';
  /** True once an admin edited the model; auto scan then leaves it alone. */
  customized?: boolean;
  enabled: boolean;
  accessScope: ModelAccessScope;
  createdAt: number;
  updatedAt: number;
  lastAccessedAt?: number | null;
}

/** Public model or agent item returned to users (no harness details exposed). */
export interface UserModelOption {
  id: string;
  displayName: string;
  iconKey: ModelIconKey;
  providerGroup?: string | null;
  description?: string;
  thinkingLevels?: ThinkingLevel[] | null;
  defaultThinkingLevel?: ThinkingLevel | null;
  accessScope?: ModelAccessScope;
  kind?: 'model' | 'agent';
  agentId?: string;
  baseModelId?: string;
  isGlobalAgent?: boolean;
  isHidden?: boolean;
  contextWindowTokens?: number | null;
  defaultPermissionPolicy?: PermissionPolicy;
  maxPermissionPolicy?: PermissionPolicy;
  userPermissionPolicy?: PermissionPolicy | null;
  availableCommands?: AcpCommandInfo[];
}

export type McpServerTransport = 'http' | 'sse' | 'stdio';

export type McpServerAuthMode = 'none' | 'pre_authenticated' | 'user_credentials' | 'user_oauth';

export interface McpCredentialField {
  key: string;
  label: string;
  target: 'bearer' | 'header' | 'env';
  headerName?: string;
  envName?: string;
  secret?: boolean;
  placeholder?: string;
  required?: boolean;
}

export interface McpToolSummary {
  name: string;
  description?: string;
}

export interface McpOAuthConfigInput {
  authorizationUrl?: string;
  tokenUrl?: string;
  clientId?: string;
  clientSecret?: string;
  scopes?: string;
  usePkce?: boolean;
  autoDiscover?: boolean;
  hasClientSecret?: boolean;
}

export interface McpSharedSecretInput {
  bearerToken?: string;
  apiKey?: string;
  headerName?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
  hasSecret?: boolean;
}

export interface McpServerConfig {
  id: string;
  ownerUserId?: string | null;
  publishedToMarketplace?: boolean;
  name: string;
  description: string;
  transport: McpServerTransport;
  url?: string | null;
  command?: string | null;
  args?: string[];
  headers?: Record<string, string>;
  env?: Record<string, string>;
  authMode: McpServerAuthMode;
  credentialFields?: McpCredentialField[];
  oauthConfig?: McpOAuthConfigInput | null;
  sharedSecret?: McpSharedSecretInput | null;
  accessScope: ModelAccessScope;
  enabled: boolean;
  defaultEnabled: boolean;
  lastStatus?: 'unknown' | 'connected' | 'error';
  lastError?: string | null;
  lastTools?: McpToolSummary[];
  connectedUsersCount?: number;
  createdAt: number;
  updatedAt: number;
  lastAccessedAt?: number | null;
}

export interface UserMcpServerView {
  id: string;
  ownerUserId?: string | null;
  isPersonal?: boolean;
  installed?: boolean;
  url?: string | null;
  name: string;
  description: string;
  transport: McpServerTransport;
  authMode: McpServerAuthMode;
  credentialFields: McpCredentialField[];
  defaultEnabled: boolean;
  userStatus: 'ready_shared' | 'connected' | 'needs_setup' | 'expired' | 'error';
  accountLabel?: string | null;
  userDisabled?: boolean;
  tools: McpToolSummary[];
  lastError?: string | null;
}

export interface McpMarketplaceItem {
  id: string;
  name: string;
  description: string;
  transport: McpServerTransport;
  authMode: McpServerAuthMode;
  credentialFields: McpCredentialField[];
  tools: McpToolSummary[];
  installed: boolean;
  accessScope: ModelAccessScope;
  lastStatus?: 'unknown' | 'connected' | 'error';
  lastError?: string | null;
}

export interface McpOAuthFlowState {
  flowId: string;
  serverId: string;
  serverName: string;
  userId: string;
  phase: 'starting' | 'waiting_user' | 'completed' | 'failed';
  authorizationUrl?: string | null;
  message?: string | null;
  error?: string | null;
  expiresAt: number;
}

export interface AgentToolsConfig {
  workspaceRead: boolean;
  workspaceWrite: boolean;
  terminal: boolean;
  ports: boolean;
  artifacts: boolean;
  web: boolean;
  browser: boolean;
  /** null = use user's default enabled custom MCP servers; array = explicit server IDs */
  mcpServerIds: string[] | null;
}

export interface AgentFileInfo {
  id: string;
  agentId: string;
  filename: string;
  size: number;
  mimeType: string;
  createdAt: number;
}

export interface AgentConfig {
  id: string;
  ownerUserId: string;
  isGlobal: boolean;
  accessScope: ModelAccessScope;
  name: string;
  description: string;
  iconKey: ModelIconKey;
  providerGroup?: string | null;
  baseModelId: string;
  baseModelDisplayName?: string;
  systemPrompt: string;
  temperature?: number | null;
  defaultThinkingLevel?: ThinkingLevel | null;
  thinkingLevels?: ThinkingLevel[] | null;
  defaultPermissionPolicy?: PermissionPolicy | null;
  maxPermissionPolicy?: PermissionPolicy | null;
  enabledTools: AgentToolsConfig;
  enabled: boolean;
  files?: AgentFileInfo[];
  createdAt: number;
  updatedAt: number;
  lastAccessedAt?: number | null;
}

export interface CustomPrompt {
  id: string;
  ownerUserId: string;
  isGlobal: boolean;
  accessScope: ModelAccessScope;
  name: string;
  slug: string;
  description: string;
  content: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  lastAccessedAt?: number | null;
}

export interface CustomSkill {
  id: string;
  ownerUserId: string;
  isGlobal: boolean;
  accessScope: ModelAccessScope;
  name: string;
  slug: string;
  description: string;
  instructions: string;
  enabled: boolean;
  userDisabled?: boolean;
  createdAt: number;
  updatedAt: number;
  lastAccessedAt?: number | null;
}

export type ContainerLifecycleStatus =
  | 'none'
  | 'provisioning'
  | 'starting'
  | 'initializing'
  | 'ready'
  | 'stopped'
  | 'removing'
  | 'error';

export interface ContainerProgress {
  step: 'workspace' | 'container' | 'harness' | 'ready' | 'stopped' | 'error';
  progress: number;
  label: string;
}

export interface PortForward {
  id: string;
  userId: string;
  conversationId: string;
  containerName: string;
  containerPort: number;
  label: string;
  publicAccess: boolean;
  shareToken: string;
  status: 'active' | 'stopped';
  expiresAt?: number | null;
  createdAt: number;
}

export interface DetectedContainerPort {
  port: number;
  address: string;
  processName: string;
  isHttp: boolean;
  title?: string | null;
  loopbackOnly?: boolean;
  forwardId?: string | null;
}

export interface AcpModeOption {
  id: string;
  name: string;
  description?: string | null;
}

export interface AcpModeState {
  currentModeId: string;
  availableModes: AcpModeOption[];
}

export interface AcpCommandInfo {
  name: string;
  description: string;
  inputHint?: string | null;
}

export type PlanEntryStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled' | 'failed';

export interface PlanEntryItem {
  id?: string;
  content: string;
  priority: 'high' | 'medium' | 'low';
  status: PlanEntryStatus;
  activeForm?: string;
  planId?: string;
}

export interface ToolCallContentPart {
  type: 'text' | 'diff' | 'terminal' | 'image';
  text?: string;
  path?: string;
  oldText?: string | null;
  newText?: string;
  terminalId?: string;
  mimeType?: string;
}

export interface ToolCallItem {
  toolCallId: string;
  title: string;
  name?: string | null;
  kind?: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  rawInput?: unknown;
  rawOutput?: unknown;
  content?: ToolCallContentPart[];
  locations?: Array<{ path: string; line?: number | null }>;
}

export type AttachmentCategory = 'image' | 'video' | 'text' | 'doc' | 'database' | 'binary';

export interface ChatAttachment {
  id: string;
  name: string;
  /** Workspace-relative path under /workspace, always starting with "uploads/". */
  workspacePath: string;
  mimeType: string;
  size: number;
  category: AttachmentCategory;
  /** True when the file's contents/media are attached to model context; false for disk-only files like databases. */
  attachedToContext: boolean;
}

export interface QueuedPromptItem {
  id: string;
  conversationId: string;
  content: string;
  attachments?: ChatAttachment[];
  modelEntryId: string;
  permissionPolicy?: PermissionPolicy;
  thinkingLevel?: ThinkingLevel | null;
  createdAt: number;
}

export interface PermissionOptionItem {
  optionId: string;
  name: string;
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always';
}

export interface PermissionRequestItem {
  requestId: string;
  sessionId: string;
  toolCall: {
    toolCallId: string;
    title?: string | null;
    name?: string | null;
    kind?: string | null;
    rawInput?: unknown;
  };
  options: PermissionOptionItem[];
  status: 'pending' | 'resolved' | 'cancelled';
  selectedOptionId?: string;
}

export interface AcpTraceEntry {
  timestamp: number;
  direction: 'client->agent' | 'agent->client' | 'system';
  method: string;
  summary: string;
  payload?: unknown;
}

export type ArtifactType =
  | 'html'
  | 'react'
  | 'svg'
  | 'mermaid'
  | 'markdown'
  | 'csv'
  | 'code';

export interface ArtifactItem {
  id: string;
  conversationId: string;
  userId: string;
  messageId?: string | null;
  title: string;
  filePath: string;
  type: ArtifactType;
  language?: string | null;
  content: string;
  version: number;
  createdAt: number;
  updatedAt: number;
  lastAccessedAt?: number | null;
}

export interface WorkspaceFileEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  modifiedAt: number;
}

export type MessageBlock =
  | { id: string; type: 'thought'; text: string }
  | { id: string; type: 'text'; text: string }
  | { id: string; type: 'tool_call'; toolCallId: string }
  | { id: string; type: 'artifact'; artifactId: string };

export interface ChatMessage {
  id: string;
  conversationId: string;
  userId: string;
  role: 'user' | 'assistant';
  content: string;
  attachments?: ChatAttachment[];
  thought?: string;
  blocks?: MessageBlock[];
  toolCalls?: ToolCallItem[];
  plan?: PlanEntryItem[];
  permissions?: PermissionRequestItem[];
  trace?: AcpTraceEntry[];
  modelEntryId?: string;
  modelDisplayName?: string;
  stopReason?: string;
  error?: string;
  isStreaming?: boolean;
  parentId?: string | null;
  selectedChildId?: string | null;
  versionIndex?: number;
  versionCount?: number;
  siblingIds?: string[];
  createdAt: number;
}

export interface Project {
  id: string;
  userId: string;
  name: string;
  description: string;
  instructions: string;
  chatCount?: number;
  fileCount?: number;
  createdAt: number;
  updatedAt: number;
  lastAccessedAt?: number | null;
}

export interface Conversation {
  id: string;
  userId: string;
  projectId?: string | null;
  title: string;
  modelEntryId: string;
  permissionPolicy: PermissionPolicy;
  thinkingLevel?: ThinkingLevel | null;
  mcpServerIds?: string[] | null;
  acpSessionId?: string | null;
  compactionSummary?: string | null;
  compactedBeforeAt?: number | null;
  compactedCount?: number;
  lastCompactedAt?: number | null;
  containerName?: string | null;
  containerStatus: ContainerLifecycleStatus;
  activeLeafId?: string | null;
  endedAt?: number | null;
  removeAfterAt?: number | null;
  pinned?: boolean;
  archived?: boolean;
  unreadCount?: number;
  messageCount?: number;
  isRunning?: boolean;
  shareMode?: ChatShareMode | null;
  shareToken?: string | null;
  sharedAt?: number | null;
  shareExpiresAt?: number | null;
  shareOneTime?: boolean;
  createdAt: number;
  updatedAt: number;
  lastAccessedAt?: number | null;
}

export type ContextSegmentKey =
  | 'system'
  | 'tools'
  | 'messages'
  | 'tool_outputs'
  | 'compacted'
  | 'harness';

export interface ContextBreakdownSegment {
  key: ContextSegmentKey;
  label: string;
  tokens: number;
  percent: number;
}

export interface ConversationContextUsage {
  usedTokens: number;
  contextWindowTokens: number;
  usedPercent: number;
  thresholdPercent: number;
  source: 'harness' | 'estimated';
  compactedCount: number;
  lastCompactedAt?: number | null;
  canCompact: boolean;
  isCompacting?: boolean;
  segments: ContextBreakdownSegment[];
}

export interface SessionRuntimeState {
  conversationId: string;
  status: 'idle' | 'connecting' | 'ready' | 'streaming' | 'stopped' | 'error';
  containerStatus: ContainerLifecycleStatus;
  containerName?: string | null;
  progress?: ContainerProgress | null;
  acpSessionId?: string | null;
  modes?: AcpModeState | null;
  permissionPolicy?: PermissionPolicy;
  thinkingLevel?: ThinkingLevel | null;
  availableCommands?: AcpCommandInfo[];
  contextUsage?: ConversationContextUsage | null;
  notice?: string | null;
  error?: string | null;
}

export interface ManagedContainerInfo {
  name: string;
  image: string;
  status: string;
  conversationId: string;
  userId: string;
  providerId: string;
  removeAfterAt?: number | null;
  createdAt: string;
}

export type WsClientMessage =
  | { type: 'subscribe'; conversationId: string; lastKnownLeafId?: string | null }
  | {
      type: 'send_prompt';
      conversationId: string;
      content: string;
      attachments?: ChatAttachment[];
      referencedConversationIds?: string[];
      modelEntryId: string;
      permissionPolicy?: PermissionPolicy;
      thinkingLevel?: ThinkingLevel;
      deliveryMode?: 'steer' | 'queue';
    }
  | { type: 'cancel_turn'; conversationId: string }
  | { type: 'cancel_queued_prompt'; conversationId: string; queueId: string }
  | { type: 'run_queued_prompt'; conversationId: string; queueId: string; deliveryMode?: 'steer' | 'run' }
  | {
      type: 'resolve_permission';
      conversationId: string;
      requestId: string;
      optionId?: string;
      cancelled?: boolean;
    }
  | { type: 'set_mode'; conversationId: string; modeId: string }
  | { type: 'set_thinking_level'; conversationId: string; thinkingLevel: ThinkingLevel }
  | { type: 'end_chat'; conversationId: string }
  | { type: 'ping' }
  | DeviceClientMessage;

export type WsServerMessage =
  | {
      type: 'browser_state';
      conversationId: string;
      state: BrowserSessionState;
      openHint?: boolean;
    }
  | { type: 'session_state'; state: SessionRuntimeState }
  | { type: 'container_progress'; conversationId: string; progress: ContainerProgress }
  | { type: 'message_created'; message: ChatMessage }
  | {
      type: 'turn_delta';
      conversationId: string;
      messageId: string;
      deltaType: 'text' | 'thought';
      delta: string;
    }
  | {
      type: 'tool_call_update';
      conversationId: string;
      messageId: string;
      toolCall: ToolCallItem;
    }
  | {
      type: 'plan_update';
      conversationId: string;
      messageId: string;
      plan: PlanEntryItem[];
    }
  | {
      type: 'permission_request';
      conversationId: string;
      messageId: string;
      permission: PermissionRequestItem;
    }
  | {
      type: 'permission_resolved';
      conversationId: string;
      messageId: string;
      requestId: string;
      status: 'resolved' | 'cancelled';
      selectedOptionId?: string;
    }
  | {
      type: 'acp_trace';
      conversationId: string;
      messageId: string;
      entry: AcpTraceEntry;
    }
  | {
      type: 'turn_complete';
      conversationId: string;
      messageId: string;
      stopReason?: string;
      error?: string;
    }
  | { type: 'conversation_updated'; conversation: Conversation }
  | { type: 'conversation_running'; conversationId: string; running: boolean }
  | { type: 'queue_updated'; conversationId: string; queue: QueuedPromptItem[] }
  | { type: 'message_snapshot'; message: ChatMessage; replace?: boolean }
  | { type: 'messages_replaced'; conversationId: string; messages: ChatMessage[] }
  | { type: 'pong' }
  | { type: 'forwards_updated'; conversationId: string; forwards: PortForward[] }
  | { type: 'context_usage'; conversationId: string; usage: ConversationContextUsage }
  | {
      type: 'artifact_updated';
      conversationId: string;
      messageId?: string | null;
      artifact: ArtifactItem;
      focus?: boolean;
    }
  | DeviceServerMessage;

export interface ConversationSearchResult {
  conversation: Conversation;
  matchSource: 'title' | 'message' | 'both';
  snippet: string;
  matchCount: number;
}

export interface WorkspaceSearchResult {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  modifiedAt: number;
}

export interface WorkspaceGitFileStatus {
  path: string;
  origPath?: string;
  indexStatus: string;
  worktreeStatus: string;
  category: 'staged' | 'modified' | 'untracked' | 'conflicted';
}

export interface WorkspaceGitStatus {
  isGitRepo: boolean;
  branch: string;
  ahead: number;
  behind: number;
  clean: boolean;
  files: WorkspaceGitFileStatus[];
}

export interface WorkspaceGitDiffResult {
  isGitRepo: boolean;
  path: string;
  staged: boolean;
  diff: string;
  truncated: boolean;
}

export interface UserVoicePreferences {
  sttMode: SpeechEngineMode | 'default';
  sttPreset: SpeechApiPreset;
  sttBaseUrl: string;
  sttModel: string;
  sttHasApiKey: boolean;
  ttsMode: SpeechEngineMode | 'default';
  ttsPreset: SpeechApiPreset;
  ttsBaseUrl: string;
  ttsModel: string;
  ttsVoice: string;
  ttsHasApiKey: boolean;
  ttsAutoPlay: boolean;
  ttsRate: number;
}
