export type ProviderKind = 'acp' | 'openai-compatible' | 'anthropic';

export type PermissionPolicy = 'ask' | 'auto-read' | 'auto-all';

export type ContainerMode = 'docker' | 'local';

export interface HarnessConfig {
  id: string;
  name: string;
  kind: ProviderKind;
  description: string;
  badge: string;
  accentColor: string;
  builtIn?: boolean;
  // ACP stdio harness fields
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  defaultCwd?: string;
  installHint?: string;
  // Per-session lightweight Docker container isolation
  containerMode?: ContainerMode;
  containerImage?: string;
  containerMemory?: string;
  containerCpus?: string;
  // Direct API (LibreChat-style) fields
  baseUrl?: string;
  apiKey?: string;
  models?: string[];
  defaultModel?: string;
  // Runtime detection metadata (server-computed)
  detected?: boolean;
  detectedPath?: string | null;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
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

export interface AcpConfigSelectOption {
  value: string;
  name: string;
  description?: string | null;
}

export interface AcpConfigOption {
  id: string;
  name: string;
  description?: string | null;
  category?: string | null;
  type: 'select' | 'boolean';
  currentValue: string | boolean;
  options?: AcpConfigSelectOption[];
}

export interface AcpCommandInfo {
  name: string;
  description: string;
  inputHint?: string | null;
}

export interface PlanEntryItem {
  content: string;
  priority: 'high' | 'medium' | 'low';
  status: 'pending' | 'in_progress' | 'completed';
}

export interface ToolCallItem {
  toolCallId: string;
  title: string;
  name?: string | null;
  kind?: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  rawInput?: unknown;
  rawOutput?: unknown;
  locations?: Array<{ path: string; line?: number | null }>;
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

export interface ChatMessage {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant';
  content: string;
  thought?: string;
  toolCalls?: ToolCallItem[];
  plan?: PlanEntryItem[];
  permissions?: PermissionRequestItem[];
  trace?: AcpTraceEntry[];
  harnessId?: string;
  modelId?: string;
  stopReason?: string;
  error?: string;
  isStreaming?: boolean;
  createdAt: number;
}

export interface Conversation {
  id: string;
  title: string;
  harnessId: string;
  modelId?: string | null;
  cwd: string;
  permissionPolicy: PermissionPolicy;
  acpSessionId?: string | null;
  systemPrompt?: string | null;
  pinned?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface SessionRuntimeState {
  conversationId: string;
  harnessId: string;
  status: 'idle' | 'connecting' | 'ready' | 'streaming' | 'error';
  acpSessionId?: string | null;
  containerName?: string | null;
  containerImage?: string | null;
  containerMode?: ContainerMode;
  agentInfo?: { name?: string; version?: string; title?: string | null } | null;
  modes?: AcpModeState | null;
  configOptions?: AcpConfigOption[];
  availableCommands?: AcpCommandInfo[];
  error?: string | null;
}

export type WsClientMessage =
  | {
      type: 'subscribe';
      conversationId: string;
    }
  | {
      type: 'send_prompt';
      conversationId: string;
      content: string;
      harnessId: string;
      modelId?: string | null;
      cwd?: string;
      permissionPolicy?: PermissionPolicy;
      systemPrompt?: string | null;
    }
  | {
      type: 'cancel_turn';
      conversationId: string;
    }
  | {
      type: 'resolve_permission';
      conversationId: string;
      requestId: string;
      optionId?: string;
      cancelled?: boolean;
    }
  | {
      type: 'set_mode';
      conversationId: string;
      modeId: string;
    }
  | {
      type: 'set_config_option';
      conversationId: string;
      configId: string;
      value: string | boolean;
    }
  | {
      type: 'init_session';
      conversationId: string;
      harnessId: string;
      cwd?: string;
    };

export type WsServerMessage =
  | {
      type: 'session_state';
      state: SessionRuntimeState;
    }
  | {
      type: 'message_created';
      message: ChatMessage;
    }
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
  | {
      type: 'conversation_updated';
      conversation: Conversation;
    };
