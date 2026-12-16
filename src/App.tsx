import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowUp,
  BookOpen,
  Check,
  Copy,
  CornerDownRight,
  ExternalLink,
  FileSearch,
  Folder,
  Globe,
  ListChecks,
  ListPlus,
  Network,
  PanelLeft,
  Plug,
  Power,
  Shield,
  ShieldCheck,
  Sparkles,
  Square,
  SquarePen,
  SquareTerminal,
  X,
} from 'lucide-react';
import type {
  AcpCommandInfo,
  ArtifactItem,
  ChatMessage,
  ContainerProgress as ContainerProgressType,
  Conversation,
  CustomPrompt,
  CustomSkill,
  MessageBlock,
  PermissionPolicy,
  PortForward,
  Project,
  QueuedPromptItem,
  SessionRuntimeState,
  ThinkingLevel,
  UserMcpServerView,
  UserModelOption,
  UserPublic,
  WsClientMessage,
  WsServerMessage,
} from '../shared/types';
import {
  createConversation,
  deleteProject,
  endChatSession,
  fetchArtifactDetail,
  fetchAuthStatus,
  fetchConversationDetail,
  fetchConversations,
  fetchProjects,
  fetchModelCommands,
  fetchUserMcpServers,
  fetchUserModels,
  fetchUserPrompts,
  fetchUserSkills,
  logoutAccount,
  patchConversation,
  removeConversation,
  saveProject,
  truncateConversationMessages,
} from './lib/api';
import { Sidebar } from './components/Sidebar';
import { ModelPicker } from './components/ModelPicker';
import { MessageItem } from './components/MessageItem';
import { ThemedSelect } from './components/ThemedSelect';
import { ConfirmDialog } from './components/ConfirmDialog';
import { AuthView } from './components/AuthView';
import { ContainerProgress } from './components/ContainerProgress';
import { PortForwardPopover } from './components/PortForwardPopover';
import { AdminPanel } from './components/AdminPanel';
import { UserSettingsModal, type UserSettingsTab } from './components/UserSettingsModal';
import { ArtifactViewer } from './components/ArtifactViewer';
import { WorkspacePanel } from './components/WorkspacePanel';
import { ProjectView } from './components/ProjectView';
import { ModelIcon } from './components/ModelIcon';
import { TaskProgressCard } from './components/TaskProgressCard';
import { TopToast } from './components/TopToast';
import { copyToClipboard } from './lib/clipboard';

function messageCompletenessScore(m: ChatMessage): number {
  return (
    m.content.length +
    (m.thought?.length ?? 0) +
    (m.blocks?.length ?? 0) * 16 +
    (m.toolCalls?.length ?? 0) * 32 +
    (m.plan?.length ?? 0) * 16 +
    (m.permissions?.length ?? 0) * 16
  );
}

function mergeMessagesWithLive(
  prev: ChatMessage[],
  incoming: ChatMessage[],
  conversationId: string
): ChatMessage[] {
  const prevSameConv = new Map<string, ChatMessage>();
  for (const m of prev) {
    if (m.conversationId === conversationId) {
      prevSameConv.set(m.id, m);
    }
  }
  const merged = incoming.map((m) => {
    const existing = prevSameConv.get(m.id);
    if (
      existing &&
      existing.isStreaming &&
      m.isStreaming &&
      messageCompletenessScore(existing) > messageCompletenessScore(m)
    ) {
      return existing;
    }
    return m;
  });
  const seenIds = new Set(merged.map((m) => m.id));
  for (const m of prev) {
    if (m.conversationId === conversationId && m.isStreaming && !seenIds.has(m.id)) {
      merged.push(m);
    }
  }
  return merged;
}

const STARTER_CHIPS = [
  {
    label: 'Inspect workspace',
    icon: FileSearch,
    prompt: '/inspect Check persistent workspace files inside my container.',
  },
  {
    label: 'Create execution plan',
    icon: ListChecks,
    prompt: '/plan Create a step-by-step plan inside this isolated session.',
  },
  {
    label: 'Start preview server',
    icon: Globe,
    prompt: '/serve Start a demo web server inside my container so I can forward its port.',
  },
  {
    label: 'Test permission prompt',
    icon: ShieldCheck,
    prompt: '/permission Demonstrate the interactive permission approval sheet.',
  },
];

export function App() {
  const [darkMode, setDarkMode] = useState(true);
  const [authChecked, setAuthChecked] = useState(false);
  const [user, setUser] = useState<UserPublic | null>(null);
  const [hasUsers, setHasUsers] = useState(true);
  const [allowRegistration, setAllowRegistration] = useState(true);
  const [portForwardingEnabled, setPortForwardingEnabled] = useState(true);
  const [workspaceExplorerEnabled, setWorkspaceExplorerEnabled] = useState(true);
  const [artifactsEnabled, setArtifactsEnabled] = useState(true);
  const [maxUploadSizeMb, setMaxUploadSizeMb] = useState(25);
  const [modelPickerSplitByProvider, setModelPickerSplitByProvider] = useState(true);
  const [tasksEnabled, setTasksEnabled] = useState(true);
  const [customPromptsEnabled, setCustomPromptsEnabled] = useState(true);
  const [customMcpEnabled, setCustomMcpEnabled] = useState(true);
  const [userMcpServers, setUserMcpServers] = useState<UserMcpServerView[]>([]);
  const [projectsEnabled, setProjectsEnabled] = useState(true);
  const [customPrompts, setCustomPrompts] = useState<CustomPrompt[]>([]);
  const [customSkills, setCustomSkills] = useState<CustomSkill[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [promptPickerOpen, setPromptPickerOpen] = useState(false);
  const [mcpPickerOpen, setMcpPickerOpen] = useState(false);

  const [mainTab, setMainTab] = useState<'chat' | 'workspace' | 'project'>('chat');
  const [requestedWorkspaceFile, setRequestedWorkspaceFile] = useState<{
    path: string;
    line?: number;
    nonce: number;
  } | null>(null);

  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true
  );
  const [models, setModels] = useState<UserModelOption[]>([]);
  const [probedCommandsByModel, setProbedCommandsByModel] = useState<
    Record<string, AcpCommandInfo[]>
  >({});
  const probingCommandModelsRef = useRef<Set<string>>(new Set());
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string>('');
  const [draftProjectId, setDraftProjectId] = useState<string | null>(null);
  const [draftMcpServerIds, setDraftMcpServerIds] = useState<string[] | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [artifacts, setArtifacts] = useState<ArtifactItem[]>([]);
  const [activeArtifactId, setActiveArtifactId] = useState<string | null>(null);
  const [forwards, setForwards] = useState<PortForward[]>([]);
  const [runtimeState, setRuntimeState] = useState<SessionRuntimeState | null>(null);
  const [containerProgress, setContainerProgress] = useState<ContainerProgressType | null>(null);

  const [selectedModelId, setSelectedModelId] = useState<string>('model-ensemble-sandbox-pro');
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel | null>(null);
  const [permissionPolicy, setPermissionPolicy] = useState<PermissionPolicy>('ask');

  const [input, setInput] = useState('');
  const [queuedPrompts, setQueuedPrompts] = useState<QueuedPromptItem[]>([]);
  const [ctrlPressed, setCtrlPressed] = useState(false);
  const [loadingConvId, setLoadingConvId] = useState<string | null>(null);
  const lastInputPointerTypeRef = useRef<'mouse' | 'touch' | 'pen' | 'keyboard'>('keyboard');
  const swipeStartRef = useRef<{ x: number; y: number; ignored: boolean } | null>(null);
  const [adminOpen, setAdminOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<UserSettingsTab>('general');
  const [pendingDeleteConv, setPendingDeleteConv] = useState<Conversation | null>(null);
  const [pendingEndChat, setPendingEndChat] = useState(false);
  const [portNotification, setPortNotification] = useState<PortForward | null>(null);
  const [copiedToastId, setCopiedToastId] = useState<string | null>(null);
  const knownForwardIdsRef = useRef<Set<string>>(new Set());

  const wsRef = useRef<WebSocket | null>(null);
  const activeIdRef = useRef<string>('');
  const userIdRef = useRef<string | null>(null);
  const conversationsRef = useRef<Conversation[]>([]);
  const openSeqRef = useRef<number>(0);
  const creatingNewChatRef = useRef<boolean>(false);
  const progressClearTimerRef = useRef<number | null>(null);
  const scrollEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  activeIdRef.current = activeId;
  userIdRef.current = user?.id ?? null;
  conversationsRef.current = conversations;

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  useEffect(() => {
    const syncModifier = (e: KeyboardEvent) => {
      setCtrlPressed(Boolean(e.ctrlKey));
    };
    const clearModifier = () => setCtrlPressed(false);
    window.addEventListener('keydown', syncModifier);
    window.addEventListener('keyup', syncModifier);
    window.addEventListener('blur', clearModifier);
    return () => {
      window.removeEventListener('keydown', syncModifier);
      window.removeEventListener('keyup', syncModifier);
      window.removeEventListener('blur', clearModifier);
    };
  }, []);

  const sendWs = useCallback((payload: WsClientMessage) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }, []);

  const refreshModels = useCallback(async () => {
    const list = await fetchUserModels();
    setModels(list);
    if (list.length > 0 && !list.some((m) => m.id === selectedModelId)) {
      setSelectedModelId(list[0].id);
    }
  }, [selectedModelId]);

  const refreshPrompts = useCallback(async () => {
    try {
      const res = await fetchUserPrompts();
      setCustomPrompts(res.prompts);
      setCustomPromptsEnabled(res.customPromptsEnabled);
    } catch {
      // ignore if unauthenticated
    }
  }, []);

  const refreshSkills = useCallback(async () => {
    try {
      const res = await fetchUserSkills();
      setCustomSkills(res.skills);
    } catch {
      // ignore if unauthenticated
    }
  }, []);

  const refreshMcpServers = useCallback(async () => {
    try {
      const res = await fetchUserMcpServers();
      setUserMcpServers(res.servers);
      setCustomMcpEnabled(res.customMcpEnabled);
    } catch {
      // ignore if unauthenticated
    }
  }, []);

  const refreshAuth = useCallback(async () => {
    const st = await fetchAuthStatus();
    setUser(st.user);
    setHasUsers(st.hasUsers);
    setAllowRegistration(st.allowRegistration);
    setPortForwardingEnabled(st.portForwardingEnabled);
    setWorkspaceExplorerEnabled(st.workspaceExplorerEnabled);
    setArtifactsEnabled(st.artifactsEnabled);
    setMaxUploadSizeMb(st.maxUploadSizeMb);
    setModelPickerSplitByProvider(st.modelPickerSplitByProvider);
    setTasksEnabled(st.tasksEnabled ?? true);
    setCustomPromptsEnabled(st.customPromptsEnabled ?? true);
    setCustomMcpEnabled(st.customMcpEnabled ?? true);
    setProjectsEnabled(st.projectsEnabled ?? true);
    if (!st.workspaceExplorerEnabled) setMainTab('chat');
    if (!st.artifactsEnabled) setActiveArtifactId(null);
    setAuthChecked(true);
  }, []);

  const syncForwardsWithNotification = useCallback((nextForwards: PortForward[], notifyNew: boolean) => {
    if (notifyNew) {
      const newlyAdded = nextForwards.find(
        (f) => f.status === 'active' && !knownForwardIdsRef.current.has(f.id)
      );
      if (newlyAdded) {
        setPortNotification(newlyAdded);
      }
    }
    knownForwardIdsRef.current = new Set(nextForwards.map((f) => f.id));
    setForwards(nextForwards);
  }, []);

  useEffect(() => {
    if (!portNotification) return;
    const timer = window.setTimeout(() => {
      setPortNotification((cur) => (cur?.id === portNotification.id ? null : cur));
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [portNotification]);

  const openConversation = useCallback(
    async (convId: string) => {
      const seq = ++openSeqRef.current;
      const switching = activeIdRef.current !== convId;
      activeIdRef.current = convId;
      setActiveId(convId);
      if (userIdRef.current) {
        try {
          window.localStorage.setItem(`ensemble.activeConversation.${userIdRef.current}`, convId);
        } catch {
          // ignore storage quota errors
        }
      }
      if (progressClearTimerRef.current) {
        window.clearTimeout(progressClearTimerRef.current);
        progressClearTimerRef.current = null;
      }
      if (switching) {
        setDraftProjectId(null);
        setDraftMcpServerIds(null);
        setPromptPickerOpen(false);
        setMcpPickerOpen(false);
        const knownTarget = conversationsRef.current.find((c) => c.id === convId);
        const expectMessages = !knownTarget || (knownTarget.messageCount ?? 0) > 0;
        setLoadingConvId(expectMessages ? convId : null);
        setMessages([]);
        setRuntimeState(null);
        setQueuedPrompts([]);
      }
      setContainerProgress(null);
      setPortNotification(null);
      setActiveArtifactId(null);
      sendWs({ type: 'subscribe', conversationId: convId });
      let detail;
      try {
        detail = await fetchConversationDetail(convId);
      } finally {
        if (openSeqRef.current === seq) {
          setLoadingConvId((cur) => (cur === convId ? null : cur));
        }
      }
      if (openSeqRef.current !== seq) return;
      setMessages((prev) => mergeMessagesWithLive(prev, detail.messages, convId));
      setArtifacts(detail.artifacts ?? []);
      syncForwardsWithNotification(detail.forwards, false);
      setRuntimeState(detail.runtimeState);
      if (
        detail.runtimeState?.progress &&
        detail.runtimeState.progress.step !== 'ready' &&
        detail.runtimeState.progress.step !== 'error'
      ) {
        setContainerProgress(detail.runtimeState.progress);
      } else {
        setContainerProgress(null);
      }
      setConversations((prev) =>
        prev.map((c) => (c.id === detail.conversation.id ? detail.conversation : c))
      );
      setSelectedModelId(detail.conversation.modelEntryId);
      setPermissionPolicy(detail.conversation.permissionPolicy);
      setThinkingLevel(detail.conversation.thinkingLevel ?? null);
    },
    [sendWs, syncForwardsWithNotification]
  );

  useEffect(() => {
    refreshAuth();
  }, [refreshAuth]);

  useEffect(() => {
    if (!user) return;
    let mounted = true;
    (async () => {
      const [modelList, convList, promptRes, skillRes, projectRes, mcpRes] = await Promise.all([
        fetchUserModels(),
        fetchConversations(),
        fetchUserPrompts().catch(() => ({ prompts: [], customPromptsEnabled: true })),
        fetchUserSkills().catch(() => ({ skills: [], customSkillsEnabled: true })),
        fetchProjects().catch(() => ({ projects: [], projectsEnabled: true })),
        fetchUserMcpServers().catch(() => ({ servers: [], customMcpEnabled: true })),
      ]);
      if (!mounted) return;
      setModels(modelList);
      setCustomPrompts(promptRes.prompts);
      setCustomPromptsEnabled(promptRes.customPromptsEnabled);
      setCustomSkills(skillRes.skills);
      setProjects(projectRes.projects);
      setProjectsEnabled(projectRes.projectsEnabled);
      setUserMcpServers(mcpRes.servers);
      setCustomMcpEnabled(mcpRes.customMcpEnabled);
      const fallbackModel = modelList[0]?.id || 'model-ensemble-sandbox-pro';

      if (convList.length > 0) {
        setConversations(convList);
        let savedId: string | null = null;
        try {
          savedId = window.localStorage.getItem(`ensemble.activeConversation.${user.id}`);
        } catch {
          savedId = null;
        }
        const targetId = savedId && convList.some((c) => c.id === savedId) ? savedId : convList[0].id;
        await openConversation(targetId);
      } else {
        setConversations([]);
        activeIdRef.current = '';
        setActiveId('');
        setDraftProjectId(null);
        setDraftMcpServerIds(null);
        setSelectedModelId(fallbackModel);
        setThinkingLevel(
          modelList[0]?.defaultThinkingLevel ?? modelList[0]?.thinkingLevels?.[0] ?? null
        );
      }
    })();
    return () => {
      mounted = false;
    };
  }, [user, openConversation]);

  // WebSocket lifecycle (only when logged in)
  useEffect(() => {
    if (!user) return;
    let closedByCleanup = false;
    let reconnectTimer: number | undefined;

    const connect = () => {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (activeIdRef.current) {
          ws.send(JSON.stringify({ type: 'subscribe', conversationId: activeIdRef.current }));
        }
      };

      ws.onmessage = (evt) => {
        let msg: WsServerMessage;
        try {
          msg = JSON.parse(evt.data) as WsServerMessage;
        } catch {
          return;
        }

        if (msg.type === 'conversation_updated') {
          setConversations((prev) => {
            const exists = prev.some((c) => c.id === msg.conversation.id);
            const next = exists
              ? prev.map((c) =>
                  c.id === msg.conversation.id
                    ? {
                        ...msg.conversation,
                        isRunning: msg.conversation.isRunning ?? c.isRunning,
                      }
                    : c
                )
              : [msg.conversation, ...prev];
            return [...next].sort(
              (a, b) => Number(b.pinned ?? 0) - Number(a.pinned ?? 0) || b.updatedAt - a.updatedAt
            );
          });
          return;
        }

        if (msg.type === 'conversation_running') {
          setConversations((prev) =>
            prev.map((c) =>
              c.id === msg.conversationId ? { ...c, isRunning: msg.running } : c
            )
          );
          return;
        }

        if (msg.type === 'message_snapshot') {
          if (msg.message.conversationId !== activeIdRef.current) return;
          setMessages((prev) => {
            const idx = prev.findIndex((m) => m.id === msg.message.id);
            if (idx < 0) return [...prev, msg.message];
            const existing = prev[idx];
            if (
              !msg.replace &&
              existing.isStreaming &&
              msg.message.isStreaming &&
              messageCompletenessScore(existing) > messageCompletenessScore(msg.message)
            ) {
              return prev;
            }
            const next = [...prev];
            next[idx] = msg.message;
            return next;
          });
          return;
        }

        if (msg.type === 'container_progress') {
          if (msg.conversationId === activeIdRef.current) {
            if (progressClearTimerRef.current) {
              window.clearTimeout(progressClearTimerRef.current);
              progressClearTimerRef.current = null;
            }
            setContainerProgress(msg.progress);
            if (msg.progress.step === 'ready') {
              progressClearTimerRef.current = window.setTimeout(() => {
                progressClearTimerRef.current = null;
                setContainerProgress((cur) => (cur?.step === 'ready' ? null : cur));
              }, 1100);
            }
          }
          return;
        }

        if (msg.type === 'forwards_updated') {
          if (msg.conversationId === activeIdRef.current) {
            syncForwardsWithNotification(msg.forwards, true);
          }
          return;
        }

        if (msg.type === 'queue_updated') {
          if (msg.conversationId === activeIdRef.current) {
            setQueuedPrompts(msg.queue);
          }
          return;
        }

        if (msg.type === 'session_state') {
          if (msg.state.conversationId === activeIdRef.current) {
            setRuntimeState(msg.state);
            if (
              msg.state.progress &&
              msg.state.progress.step !== 'ready' &&
              msg.state.progress.step !== 'error'
            ) {
              setContainerProgress(msg.state.progress);
            } else if (msg.state.status === 'ready' || msg.state.status === 'streaming') {
              setContainerProgress((cur) => (cur && cur.step !== 'ready' ? null : cur));
            }
          }
          return;
        }

        if (msg.type === 'message_created') {
          if (msg.message.conversationId !== activeIdRef.current) return;
          setConversations((prev) =>
            prev.map((c) =>
              c.id === msg.message.conversationId
                ? { ...c, messageCount: (c.messageCount ?? 0) + 1 }
                : c
            )
          );
          setMessages((prev) => {
            if (prev.some((m) => m.id === msg.message.id)) return prev;
            return [...prev, msg.message];
          });
          return;
        }

        if (msg.type === 'artifact_updated') {
          if (msg.conversationId !== activeIdRef.current) return;
          setArtifacts((prev) => {
            const exists = prev.some((a) => a.id === msg.artifact.id);
            return exists
              ? prev.map((a) => (a.id === msg.artifact.id ? msg.artifact : a))
              : [msg.artifact, ...prev];
          });
          if (msg.messageId) {
            setMessages((prev) =>
              prev.map((m) => {
                if (m.id !== msg.messageId) return m;
                const blocks: MessageBlock[] = m.blocks ? [...m.blocks] : [];
                if (!blocks.some((b) => b.type === 'artifact' && b.artifactId === msg.artifact.id)) {
                  blocks.push({
                    id: `blk_art_${msg.artifact.id}`,
                    type: 'artifact',
                    artifactId: msg.artifact.id,
                  });
                }
                return { ...m, blocks };
              })
            );
          }
          if (msg.focus) {
            setActiveArtifactId(msg.artifact.id);
          }
          return;
        }

        if (msg.type === 'turn_delta') {
          if (msg.conversationId !== activeIdRef.current) return;
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== msg.messageId) return m;
              const blocks: MessageBlock[] = m.blocks ? [...m.blocks] : [];
              const blockType = msg.deltaType === 'thought' ? 'thought' : 'text';
              const last = blocks[blocks.length - 1];
              if (last && (last.type === 'thought' || last.type === 'text') && last.type === blockType) {
                blocks[blocks.length - 1] = { ...last, text: last.text + msg.delta };
              } else {
                blocks.push({
                  id: `blk_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                  type: blockType,
                  text: msg.delta,
                });
              }
              if (msg.deltaType === 'thought') {
                return { ...m, thought: (m.thought ?? '') + msg.delta, blocks };
              }
              return { ...m, content: m.content + msg.delta, blocks };
            })
          );
          return;
        }

        if (msg.type === 'tool_call_update') {
          if (msg.conversationId !== activeIdRef.current) return;
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== msg.messageId) return m;
              const list = [...(m.toolCalls ?? [])];
              const idx = list.findIndex((t) => t.toolCallId === msg.toolCall.toolCallId);
              if (idx >= 0) list[idx] = msg.toolCall;
              else list.push(msg.toolCall);
              const blocks: MessageBlock[] = m.blocks ? [...m.blocks] : [];
              if (!blocks.some((b) => b.type === 'tool_call' && b.toolCallId === msg.toolCall.toolCallId)) {
                blocks.push({
                  id: `blk_tc_${msg.toolCall.toolCallId}`,
                  type: 'tool_call',
                  toolCallId: msg.toolCall.toolCallId,
                });
              }
              return { ...m, toolCalls: list, blocks };
            })
          );
          return;
        }

        if (msg.type === 'plan_update') {
          if (msg.conversationId !== activeIdRef.current) return;
          setMessages((prev) =>
            prev.map((m) => (m.id === msg.messageId ? { ...m, plan: msg.plan } : m))
          );
          return;
        }

        if (msg.type === 'permission_request') {
          if (msg.conversationId !== activeIdRef.current) return;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === msg.messageId
                ? { ...m, permissions: [...(m.permissions ?? []), msg.permission] }
                : m
            )
          );
          return;
        }

        if (msg.type === 'permission_resolved') {
          if (msg.conversationId !== activeIdRef.current) return;
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== msg.messageId) return m;
              return {
                ...m,
                permissions: (m.permissions ?? []).map((p) =>
                  p.requestId === msg.requestId
                    ? { ...p, status: msg.status, selectedOptionId: msg.selectedOptionId }
                    : p
                ),
              };
            })
          );
          return;
        }

        if (msg.type === 'acp_trace') {
          if (msg.conversationId !== activeIdRef.current) return;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === msg.messageId ? { ...m, trace: [...(m.trace ?? []), msg.entry] } : m
            )
          );
          return;
        }

        if (msg.type === 'turn_complete') {
          if (msg.conversationId !== activeIdRef.current) return;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === msg.messageId
                ? {
                    ...m,
                    isStreaming: false,
                    stopReason: msg.stopReason,
                    error: msg.error ?? m.error,
                  }
                : m
            )
          );
        }
      };

      ws.onclose = () => {
        if (!closedByCleanup) {
          reconnectTimer = window.setTimeout(connect, 1200);
        }
      };
    };

    connect();
    return () => {
      closedByCleanup = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [user]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [
    messages.length,
    messages[messages.length - 1]?.content,
    messages[messages.length - 1]?.permissions?.length,
  ]);

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === activeId) ?? null,
    [conversations, activeId]
  );

  useEffect(() => {
    const t = activeConversation?.title?.trim();
    document.title = t && t !== 'New chat' ? `${t} — Ensemble` : 'Ensemble';
  }, [activeConversation?.title]);

  const isStreaming = useMemo(
    () => messages.some((m) => m.isStreaming) || runtimeState?.status === 'streaming',
    [messages, runtimeState?.status]
  );

  const runningConversationIds = useMemo(() => {
    const ids = new Set<string>();
    for (const c of conversations) {
      if (c.isRunning) ids.add(c.id);
    }
    if (activeId && (isStreaming || runtimeState?.status === 'connecting')) {
      ids.add(activeId);
    }
    return ids;
  }, [conversations, activeId, isStreaming, runtimeState?.status]);

  const modelMap = useMemo(() => new Map(models.map((m) => [m.id, m])), [models]);

  const activeArtifact = useMemo(
    () => (activeArtifactId ? artifacts.find((a) => a.id === activeArtifactId) ?? null : null),
    [artifacts, activeArtifactId]
  );

  const handleOpenWorkspaceFile = useCallback(
    (filePath: string, line?: number) => {
      if (!workspaceExplorerEnabled) return;
      setRequestedWorkspaceFile({ path: filePath, line, nonce: Date.now() });
      setMainTab('workspace');
    },
    [workspaceExplorerEnabled]
  );

  const handleRefreshArtifact = useCallback(
    async (artifactId: string) => {
      if (!activeId) return;
      const fresh = await fetchArtifactDetail(activeId, artifactId);
      setArtifacts((prev) =>
        prev.some((a) => a.id === fresh.id)
          ? prev.map((a) => (a.id === fresh.id ? fresh : a))
          : [fresh, ...prev]
      );
    },
    [activeId]
  );

  const handleNewChat = useCallback((projectId: string | null = null) => {
    openSeqRef.current += 1;
    activeIdRef.current = '';
    setActiveId('');
    setDraftProjectId(projectId ?? null);
    setDraftMcpServerIds(null);
    setMainTab('chat');
    setMessages([]);
    setArtifacts([]);
    setActiveArtifactId(null);
    setForwards([]);
    setRuntimeState(null);
    setQueuedPrompts([]);
    setContainerProgress(null);
    setPortNotification(null);
    setLoadingConvId(null);
    setPromptPickerOpen(false);
    setMcpPickerOpen(false);
    if (userIdRef.current) {
      try {
        window.localStorage.removeItem(`ensemble.activeConversation.${userIdRef.current}`);
      } catch {
        // ignore storage errors
      }
    }
    textareaRef.current?.focus();
  }, []);

  const handleCreateProject = useCallback(async (name: string) => {
    const created = await saveProject({ name });
    setProjects((prev) => [created, ...prev]);
    setActiveProjectId(created.id);
    setMainTab('project');
  }, []);

  const handleDeleteProject = useCallback(
    async (proj: Project, deleteChats: boolean) => {
      await deleteProject(proj.id, deleteChats);
      setProjects((prev) => prev.filter((p) => p.id !== proj.id));
      if (deleteChats) {
        setConversations((prev) => prev.filter((c) => c.projectId !== proj.id));
        if (activeConversation?.projectId === proj.id || draftProjectId === proj.id) {
          const fallback = conversations.find((c) => c.projectId !== proj.id);
          if (fallback) await openConversation(fallback.id);
          else handleNewChat();
        }
      } else {
        setConversations((prev) =>
          prev.map((c) => (c.projectId === proj.id ? { ...c, projectId: null } : c))
        );
      }
      if (activeProjectId === proj.id) {
        setActiveProjectId(null);
        setMainTab('chat');
      }
    },
    [activeConversation?.projectId, activeProjectId, conversations, draftProjectId, handleNewChat, openConversation]
  );

  const handleDeleteConversation = async (id: string) => {
    await removeConversation(id);
    const remaining = conversations.filter((c) => c.id !== id);
    setConversations(remaining);
    if (id === activeId) {
      if (remaining.length > 0) {
        await openConversation(remaining[0].id);
      } else {
        handleNewChat();
      }
    }
  };

  const handleTogglePin = async (conv: Conversation) => {
    const updated = await patchConversation(conv.id, { pinned: !conv.pinned });
    setConversations((prev) =>
      prev
        .map((c) => (c.id === updated.id ? updated : c))
        .sort((a, b) => Number(b.pinned ?? 0) - Number(a.pinned ?? 0) || b.updatedAt - a.updatedAt)
    );
  };

  const handleSelectModel = async (model: UserModelOption) => {
    setSelectedModelId(model.id);
    const supported = model.thinkingLevels ?? [];
    const nextThinking =
      thinkingLevel && supported.includes(thinkingLevel)
        ? thinkingLevel
        : model.defaultThinkingLevel ?? supported[0] ?? null;
    setThinkingLevel(nextThinking);
    if (activeId) {
      const updated = await patchConversation(activeId, {
        modelEntryId: model.id,
        thinkingLevel: nextThinking,
      });
      setConversations((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
    }
  };

  const handleSelectThinkingLevel = async (level: ThinkingLevel) => {
    setThinkingLevel(level);
    if (activeId) {
      sendWs({ type: 'set_thinking_level', conversationId: activeId, thinkingLevel: level });
      await patchConversation(activeId, { thinkingLevel: level });
    }
  };

  const handleChangePermissionPolicy = async (policy: PermissionPolicy) => {
    setPermissionPolicy(policy);
    if (activeId) {
      await patchConversation(activeId, { permissionPolicy: policy });
    }
  };

  const expandCustomPromptText = useCallback(
    (rawText: string): string => {
      const trimmed = rawText.trim();
      if (!trimmed.startsWith('/')) return trimmed;
      const spaceIdx = trimmed.search(/\s/);
      const cmdSlug = (spaceIdx === -1 ? trimmed.slice(1) : trimmed.slice(1, spaceIdx)).toLowerCase();
      const trailing = spaceIdx === -1 ? '' : trimmed.slice(spaceIdx + 1).trim();
      const matched = customPrompts.find((p) => p.enabled && p.slug.toLowerCase() === cmdSlug);
      if (!matched) return trimmed;
      if (/\{\{\s*input\s*\}\}/i.test(matched.content)) {
        return matched.content.replace(/\{\{\s*input\s*\}\}/gi, trailing).trim();
      }
      return trailing ? `${matched.content}\n\n${trailing}` : matched.content;
    },
    [customPrompts]
  );

  const sendPrompt = async (text: string, deliveryMode: 'steer' | 'queue' = 'steer') => {
    const trimmed = expandCustomPromptText(text);
    if (!trimmed) return;

    let targetConvId = activeIdRef.current;
    if (!targetConvId) {
      if (creatingNewChatRef.current) return;
      creatingNewChatRef.current = true;
      setInput('');
      setPromptPickerOpen(false);
      setMcpPickerOpen(false);
      if (textareaRef.current) textareaRef.current.style.height = 'auto';
      try {
        const created = await createConversation({
          modelEntryId: selectedModelId || models[0]?.id,
          permissionPolicy,
          thinkingLevel,
          projectId: draftProjectId ?? null,
          mcpServerIds: draftMcpServerIds,
          reuseEmpty: false,
        });
        targetConvId = created.id;
        activeIdRef.current = created.id;
        setActiveId(created.id);
        setDraftProjectId(null);
        setDraftMcpServerIds(null);
        if (userIdRef.current) {
          try {
            window.localStorage.setItem(`ensemble.activeConversation.${userIdRef.current}`, created.id);
          } catch {
            // ignore storage errors
          }
        }
        setConversations((prev) => {
          const next = prev.some((c) => c.id === created.id)
            ? prev.map((c) => (c.id === created.id ? created : c))
            : [created, ...prev];
          return [...next].sort(
            (a, b) => Number(b.pinned ?? 0) - Number(a.pinned ?? 0) || b.updatedAt - a.updatedAt
          );
        });
        sendWs({ type: 'subscribe', conversationId: created.id });
      } catch (err) {
        setInput(text);
        throw err;
      } finally {
        creatingNewChatRef.current = false;
      }
    } else {
      setInput('');
      setPromptPickerOpen(false);
      setMcpPickerOpen(false);
      if (textareaRef.current) textareaRef.current.style.height = 'auto';
    }

    sendWs({
      type: 'send_prompt',
      conversationId: targetConvId,
      content: trimmed,
      modelEntryId: selectedModelId,
      permissionPolicy,
      thinkingLevel: thinkingLevel ?? undefined,
      deliveryMode,
    });
  };

  const isOnscreenKeyboardInput = (e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
    const native = e.nativeEvent;
    if (native.isComposing || native.keyCode === 229 || e.key === 'Process') {
      return true;
    }
    const hasFineHoverPointer =
      typeof window !== 'undefined' &&
      Boolean(window.matchMedia?.('(any-pointer: fine)').matches) &&
      Boolean(window.matchMedia?.('(any-hover: hover)').matches);
    if (!hasFineHoverPointer) {
      return true;
    }
    if (
      lastInputPointerTypeRef.current === 'touch' &&
      typeof window !== 'undefined' &&
      window.visualViewport &&
      window.innerHeight - window.visualViewport.height > 120
    ) {
      return true;
    }
    return false;
  };

  const handleRegenerate = async (assistantMessage: ChatMessage) => {
    if (!activeId || isStreaming) return;
    const idx = messages.findIndex((m) => m.id === assistantMessage.id);
    const prevUser = [...messages.slice(0, idx)].reverse().find((m) => m.role === 'user');
    if (!prevUser) return;
    const remaining = await truncateConversationMessages(activeId, prevUser.createdAt);
    setMessages(remaining);
    setConversations((prev) =>
      prev.map((c) => (c.id === activeId ? { ...c, messageCount: remaining.length } : c))
    );
    sendPrompt(prevUser.content);
  };

  const handleEditUserMessage = async (userMessage: ChatMessage, newText: string) => {
    if (!activeId || isStreaming) return;
    const remaining = await truncateConversationMessages(activeId, userMessage.createdAt);
    setMessages(remaining);
    setConversations((prev) =>
      prev.map((c) => (c.id === activeId ? { ...c, messageCount: remaining.length } : c))
    );
    sendPrompt(newText);
  };

  useEffect(() => {
    if (!user || !selectedModelId) return;
    const liveCmds = runtimeState?.availableCommands;
    if (liveCmds && liveCmds.length > 0) return;
    const model = models.find((m) => m.id === selectedModelId);
    if (!model) return;
    if ((model.availableCommands && model.availableCommands.length > 0) || probedCommandsByModel[selectedModelId]) {
      return;
    }
    if (probingCommandModelsRef.current.has(selectedModelId)) return;
    probingCommandModelsRef.current.add(selectedModelId);
    let cancelled = false;
    fetchModelCommands(selectedModelId)
      .then((res) => {
        if (cancelled) return;
        const cmds = res.commands ?? [];
        setProbedCommandsByModel((prev) => ({ ...prev, [selectedModelId]: cmds }));
        if (cmds.length > 0) {
          setModels((prev) =>
            prev.map((m) => (m.id === selectedModelId ? { ...m, availableCommands: cmds } : m))
          );
        }
      })
      .catch(() => {
        if (!cancelled) {
          setProbedCommandsByModel((prev) => ({ ...prev, [selectedModelId]: [] }));
        }
      })
      .finally(() => {
        probingCommandModelsRef.current.delete(selectedModelId);
      });
    return () => {
      cancelled = true;
    };
  }, [user, selectedModelId, models, runtimeState?.availableCommands, probedCommandsByModel]);

  const slashSuggestions = useMemo(() => {
    if (!input.startsWith('/') || /\s/.test(input)) return [];
    const term = input.slice(1).toLowerCase();
    const selectedModel = modelMap.get(selectedModelId);
    const liveCommands = runtimeState?.availableCommands ?? [];
    const rawAcpCommands =
      liveCommands.length > 0
        ? liveCommands
        : (probedCommandsByModel[selectedModelId] ?? selectedModel?.availableCommands ?? []);
    const acpItems = rawAcpCommands
      .filter((c) => c.name.toLowerCase().startsWith(term))
      .map((c) => ({
        key: `acp:${c.name}`,
        slug: c.name,
        description: c.description,
        badge: null as string | null,
        kind: 'acp' as const,
        content: `/${c.name} `,
      }));
    const promptItems = customPrompts
      .filter((p) => p.enabled && (p.slug.toLowerCase().startsWith(term) || p.name.toLowerCase().includes(term)))
      .map((p) => ({
        key: `prompt:${p.id}`,
        slug: p.slug,
        description: p.description || p.name,
        badge: p.isGlobal ? 'Server Prompt' : 'My Prompt',
        kind: 'prompt' as const,
        content: p.content,
      }));
    const skillItems = customSkills
      .filter(
        (s) =>
          s.enabled &&
          !s.userDisabled &&
          (s.slug.toLowerCase().startsWith(term) || s.name.toLowerCase().includes(term))
      )
      .map((s) => ({
        key: `skill:${s.id}`,
        slug: s.slug,
        description: s.description || s.name,
        badge: s.isGlobal ? 'Server Skill' : 'My Skill',
        kind: 'skill' as const,
        content: `Use the "${s.name}" skill (.agents/skills/${s.slug}/SKILL.md): `,
      }));
    return [...promptItems, ...skillItems, ...acpItems];
  }, [
    input,
    runtimeState?.availableCommands,
    probedCommandsByModel,
    selectedModelId,
    modelMap,
    customPrompts,
    customSkills,
  ]);

  const activeTaskState = useMemo(() => {
    if (!tasksEnabled) return null;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m.role === 'assistant' && m.plan && m.plan.length > 0) {
        const hasPending = m.plan.some((p) => p.status === 'pending' || p.status === 'in_progress');
        if (m.isStreaming || hasPending) {
          return { plan: m.plan, isStreaming: Boolean(m.isStreaming) };
        }
        break;
      }
    }
    return null;
  }, [messages, tasksEnabled]);

  const chatMcpOverride = activeConversation
    ? (activeConversation.mcpServerIds ?? null)
    : draftMcpServerIds;
  const defaultEnabledMcpIds = useMemo(
    () => userMcpServers.filter((s) => !s.userDisabled).map((s) => s.id),
    [userMcpServers]
  );
  const effectiveChatMcpSet = useMemo(() => {
    const ids = chatMcpOverride !== null ? chatMcpOverride : defaultEnabledMcpIds;
    const readyIds = ids.filter((id) => {
      const srv = userMcpServers.find((s) => s.id === id);
      if (!srv) return false;
      if (srv.authMode === 'user_credentials' || srv.authMode === 'user_oauth') {
        return srv.userStatus === 'connected';
      }
      return true;
    });
    return new Set(readyIds);
  }, [chatMcpOverride, defaultEnabledMcpIds, userMcpServers]);

  const handleUpdateChatMcp = useCallback(
    async (nextIds: string[] | null) => {
      const curActiveId = activeIdRef.current;
      if (!curActiveId) {
        setDraftMcpServerIds(nextIds);
        return;
      }
      setConversations((prev) =>
        prev.map((c) => (c.id === curActiveId ? { ...c, mcpServerIds: nextIds } : c))
      );
      const updated = await patchConversation(curActiveId, { mcpServerIds: nextIds });
      setConversations((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
    },
    []
  );

  if (!authChecked) {
    return (
      <div className="flex h-dvh w-full flex-col items-center justify-center gap-3 bg-[var(--cgpt-bg)] text-sm text-[var(--cgpt-text-muted)]">
        <ModelIcon iconKey="ensemble" className="h-8 w-8 animate-pulse" />
        <span>Loading Ensemble...</span>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthView
        hasUsers={hasUsers}
        allowRegistration={allowRegistration}
        onAuthenticated={(authedUser) => {
          setUser(authedUser);
          setHasUsers(true);
        }}
      />
    );
  }

  const isEmpty =
    messages.length === 0 &&
    loadingConvId !== activeId &&
    !(activeConversation && (activeConversation.messageCount ?? 0) > 0);
  const containerIsActive =
    activeConversation?.containerStatus === 'ready' ||
    runtimeState?.containerStatus === 'ready';

  const composerElement = (
    <div className="relative mx-auto w-full max-w-[48rem]">
      <AnimatePresence initial={false}>
        {activeTaskState && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 400, damping: 34 }}
            className="mb-2 overflow-hidden"
          >
            <TaskProgressCard
              entries={activeTaskState.plan}
              isStreaming={activeTaskState.isStreaming}
              variant="banner"
              defaultExpanded={false}
            />
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {slashSuggestions.length > 0 && (
          <motion.div
            initial={{ opacity: 0, y: 6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.98 }}
            transition={{ type: 'spring', stiffness: 440, damping: 34 }}
            className="absolute inset-x-0 bottom-full z-30 mb-2 max-h-60 overflow-y-auto rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-popover)] p-1.5 shadow-xl"
          >
            {slashSuggestions.map((cmd) => (
              <button
                key={cmd.key}
                type="button"
                onClick={() => {
                  if (cmd.kind === 'prompt') {
                    const nextVal = cmd.content.replace(/\{\{\s*input\s*\}\}/gi, '').trim();
                    setInput(nextVal);
                  } else {
                    setInput(cmd.content);
                  }
                  textareaRef.current?.focus();
                }}
                className="flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-[13px] transition hover:bg-[var(--cgpt-surface-hover)]"
              >
                <div className="flex max-w-[48%] shrink-0 items-center gap-2">
                  <span className="truncate font-mono font-semibold text-[var(--cgpt-text)]">
                    /{cmd.slug}
                  </span>
                  {cmd.badge && (
                    <span className="shrink-0 rounded-md bg-[var(--cgpt-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--cgpt-text-muted)]">
                      {cmd.badge}
                    </span>
                  )}
                </div>
                <span className="min-w-0 flex-1 truncate text-right text-[var(--cgpt-text-secondary)]">
                  {cmd.description}
                </span>
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {mcpPickerOpen && slashSuggestions.length === 0 && (
          <motion.div
            initial={{ opacity: 0, y: 6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.98 }}
            transition={{ type: 'spring', stiffness: 440, damping: 34 }}
            className="absolute inset-x-0 bottom-full z-30 mb-2 max-h-80 overflow-y-auto rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-popover)] p-2 shadow-xl"
          >
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 px-2 py-1 text-[11px] font-medium text-[var(--cgpt-text-muted)]">
              <div className="flex items-center gap-1.5">
                <span>MCP Servers for This Chat</span>
                <span className="rounded-md bg-[var(--cgpt-surface)] px-1.5 py-0.5 text-[10px]">
                  {chatMcpOverride !== null ? 'Custom' : 'Default'}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {chatMcpOverride !== null && (
                  <button
                    type="button"
                    onClick={() => void handleUpdateChatMcp(null)}
                    className="text-[11px] font-medium text-sky-400 hover:underline"
                  >
                    Use Defaults
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setMcpPickerOpen(false);
                    setSettingsTab('mcp');
                    setSettingsOpen(true);
                  }}
                  className="text-[11px] font-medium text-[var(--cgpt-text-secondary)] hover:text-[var(--cgpt-text)]"
                >
                  Settings
                </button>
              </div>
            </div>
            <div className="space-y-1">
              {userMcpServers.map((srv) => {
                const needsAuth =
                  (srv.authMode === 'user_credentials' || srv.authMode === 'user_oauth') &&
                  srv.userStatus !== 'connected';
                const isSelected = effectiveChatMcpSet.has(srv.id);
                return (
                  <div
                    key={srv.id}
                    className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 transition hover:bg-[var(--cgpt-surface-hover)]"
                  >
                    <button
                      type="button"
                      disabled={needsAuth}
                      onClick={() => {
                        const base = chatMcpOverride !== null ? chatMcpOverride : defaultEnabledMcpIds;
                        const next = base.includes(srv.id)
                          ? base.filter((id) => id !== srv.id)
                          : [...base, srv.id];
                        void handleUpdateChatMcp(next);
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2.5 text-left disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <span
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition ${
                          isSelected
                            ? 'border-[var(--cgpt-text)] bg-[var(--cgpt-text)] text-[var(--cgpt-bg)]'
                            : 'border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]'
                        }`}
                      >
                        {isSelected && <Check className="h-3 w-3 stroke-[2.6]" />}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[13px] font-medium text-[var(--cgpt-text)]">
                            {srv.name}
                          </span>
                          <span className="shrink-0 rounded-md bg-[var(--cgpt-surface)] px-1.5 py-0.5 text-[10px] text-[var(--cgpt-text-muted)]">
                            {srv.isPersonal ? 'Personal' : 'Marketplace'}
                          </span>
                        </div>
                        {srv.description && (
                          <div className="truncate text-[11px] text-[var(--cgpt-text-muted)]">
                            {srv.description}
                          </div>
                        )}
                      </div>
                    </button>
                    {needsAuth && (
                      <button
                        type="button"
                        onClick={() => {
                          setMcpPickerOpen(false);
                          setSettingsTab('mcp');
                          setSettingsOpen(true);
                        }}
                        className="shrink-0 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2 py-1 text-[10.5px] font-medium text-amber-400 hover:bg-amber-500/20"
                      >
                        Setup
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="mt-1.5 flex items-center justify-between border-t border-[var(--cgpt-border)] px-2 pt-1.5 text-[11px]">
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() =>
                    void handleUpdateChatMcp(
                      userMcpServers
                        .filter(
                          (s) =>
                            s.authMode !== 'user_credentials' && s.authMode !== 'user_oauth' ||
                            s.userStatus === 'connected'
                        )
                        .map((s) => s.id)
                    )
                  }
                  className="font-medium text-[var(--cgpt-text-secondary)] hover:text-[var(--cgpt-text)]"
                >
                  Enable all
                </button>
                <button
                  type="button"
                  onClick={() => void handleUpdateChatMcp([])}
                  className="font-medium text-[var(--cgpt-text-secondary)] hover:text-[var(--cgpt-text)]"
                >
                  Disable all
                </button>
              </div>
              <span className="text-[var(--cgpt-text-muted)]">
                {effectiveChatMcpSet.size}/{userMcpServers.length} active
              </span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {promptPickerOpen && slashSuggestions.length === 0 && (
          <motion.div
            initial={{ opacity: 0, y: 6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.98 }}
            transition={{ type: 'spring', stiffness: 440, damping: 34 }}
            className="absolute inset-x-0 bottom-full z-30 mb-2 max-h-72 overflow-y-auto rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-popover)] p-2 shadow-xl"
          >
            <div className="mb-1.5 flex items-center justify-between px-2 py-1 text-[11px] font-medium text-[var(--cgpt-text-muted)]">
              <span>Custom Prompts</span>
              <button
                type="button"
                onClick={() => {
                  setPromptPickerOpen(false);
                  setSettingsTab('prompts');
                  setSettingsOpen(true);
                }}
                className="text-[11px] font-medium text-[var(--cgpt-text-secondary)] hover:text-[var(--cgpt-text)]"
              >
                Manage Prompts
              </button>
            </div>
            {customPrompts.length === 0 ? (
              <div className="px-3 py-5 text-center text-xs text-[var(--cgpt-text-muted)]">
                No prompts yet. Click Manage Prompts to create one.
              </div>
            ) : (
              <div className="space-y-0.5">
                {customPrompts.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      const nextVal = p.content.replace(/\{\{\s*input\s*\}\}/gi, '').trim();
                      setInput((prev) => (prev.trim() ? `${prev.trim()}\n\n${nextVal}` : nextVal));
                      setPromptPickerOpen(false);
                      textareaRef.current?.focus();
                    }}
                    className="flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-[13px] transition hover:bg-[var(--cgpt-surface-hover)]"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-[var(--cgpt-text)]">{p.name}</span>
                        <span className="font-mono text-[11px] text-[var(--cgpt-text-muted)]">/{p.slug}</span>
                        <span className="rounded-md bg-[var(--cgpt-surface)] px-1.5 py-0.5 text-[10px] text-[var(--cgpt-text-muted)]">
                          {p.isGlobal ? 'Server-Wide' : 'Personal'}
                        </span>
                      </div>
                      {p.description && (
                        <div className="truncate text-[11px] text-[var(--cgpt-text-secondary)]">
                          {p.description}
                        </div>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence initial={false}>
        {queuedPrompts.length > 0 && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 400, damping: 34 }}
            className="mb-2 overflow-hidden"
          >
            <div className="rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/80 px-3 py-2 shadow-sm backdrop-blur">
              <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                <span className="inline-flex items-center gap-1.5">
                  <ListPlus className="h-3.5 w-3.5 text-emerald-500" />
                  <span>Queued prompts ({queuedPrompts.length})</span>
                </span>
                <span className="text-[10.5px] text-[var(--cgpt-text-muted)]">
                  Runs automatically next
                </span>
              </div>
              <div className="max-h-32 space-y-1 overflow-y-auto">
                {queuedPrompts.map((item, idx) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-[var(--cgpt-border)]/70 bg-[var(--cgpt-bg)]/70 px-2.5 py-1.5 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 font-mono text-[10.5px] text-[var(--cgpt-text-muted)]">
                        #{idx + 1}
                      </span>
                      <span className="truncate text-[var(--cgpt-text)]">{item.content}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          activeId &&
                          sendWs({
                            type: 'run_queued_prompt',
                            conversationId: activeId,
                            queueId: item.id,
                            deliveryMode: 'steer',
                          })
                        }
                        title={isStreaming ? 'Interrupt & steer now' : 'Run now'}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--cgpt-border)] px-2 py-0.5 text-[11px] font-medium text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
                      >
                        <CornerDownRight className="h-3 w-3" />
                        <span>Steer</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          activeId &&
                          sendWs({
                            type: 'cancel_queued_prompt',
                            conversationId: activeId,
                            queueId: item.id,
                          })
                        }
                        aria-label="Remove queued prompt"
                        title="Remove from queue"
                        className="rounded-lg p-1 text-[var(--cgpt-text-muted)] transition hover:bg-rose-500/10 hover:text-rose-400"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="rounded-[28px] border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)] px-3.5 pb-2.5 pt-2 shadow-sm transition focus-within:border-black/20 dark:focus-within:border-white/20">
        <textarea
          ref={textareaRef}
          value={input}
          rows={1}
          enterKeyHint={
            typeof window !== 'undefined' &&
            window.matchMedia?.('(any-pointer: fine)').matches &&
            window.matchMedia?.('(any-hover: hover)').matches
              ? 'send'
              : 'enter'
          }
          onPointerDown={(e) => {
            lastInputPointerTypeRef.current =
              e.pointerType === 'touch' || e.pointerType === 'pen' || e.pointerType === 'mouse'
                ? e.pointerType
                : 'keyboard';
          }}
          onChange={(e) => {
            setInput(e.target.value);
            e.target.style.height = 'auto';
            e.target.style.height = `${Math.min(e.target.scrollHeight, 192)}px`;
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Shift' && e.key !== 'Control' && e.key !== 'Alt' && e.key !== 'Meta') {
              if (!e.nativeEvent.isComposing && e.nativeEvent.code && lastInputPointerTypeRef.current !== 'touch') {
                lastInputPointerTypeRef.current = 'keyboard';
              }
            }
            if (e.key === 'Enter') {
              if (e.shiftKey || e.altKey) {
                return;
              }
              if (e.ctrlKey || e.metaKey) {
                if (isOnscreenKeyboardInput(e)) return;
                e.preventDefault();
                sendPrompt(input, e.ctrlKey && isStreaming ? 'queue' : 'steer');
                return;
              }
              if (isOnscreenKeyboardInput(e)) {
                return;
              }
              e.preventDefault();
              sendPrompt(input, 'steer');
            }
          }}
          placeholder={
            isStreaming
              ? ctrlPressed
                ? 'Type to queue next message (Ctrl+Enter)...'
                : 'Steer active response (Enter) · Hold Ctrl to queue'
              : 'Ask anything'
          }
          className="max-h-[192px] w-full resize-none bg-transparent px-1.5 py-2 text-[15.5px] leading-relaxed text-[var(--cgpt-text)] placeholder-[var(--cgpt-text-muted)] outline-none"
        />

        <div className="mt-1 flex items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <ThemedSelect<PermissionPolicy>
              variant="pill"
              placement="top"
              ariaLabel="Permission Policy"
              icon={<Shield className="h-3.5 w-3.5" />}
              value={permissionPolicy}
              onChange={handleChangePermissionPolicy}
              menuWidthClass="min-w-[230px]"
              options={[
                { value: 'ask', label: 'Ask', description: 'Prompt before running tools or edits' },
                { value: 'auto-read', label: 'Auto reads', description: 'Allow reads; ask for writes' },
                { value: 'auto-all', label: 'Auto all', description: 'Auto-approve tool requests' },
              ]}
            />

            {(customPromptsEnabled || customPrompts.length > 0) && (
              <button
                type="button"
                onClick={() => {
                  setMcpPickerOpen(false);
                  setPromptPickerOpen((v) => !v);
                }}
                className={`inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition ${
                  promptPickerOpen
                    ? 'border-[var(--cgpt-text)] bg-[var(--cgpt-text)] text-[var(--cgpt-bg)]'
                    : 'border-[var(--cgpt-border)] text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]'
                }`}
                title="Insert a custom prompt (or type /slug)"
              >
                <BookOpen className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Prompts</span>
              </button>
            )}

            {customMcpEnabled && userMcpServers.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setPromptPickerOpen(false);
                  setMcpPickerOpen((v) => !v);
                }}
                className={`inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition ${
                  mcpPickerOpen
                    ? 'border-[var(--cgpt-text)] bg-[var(--cgpt-text)] text-[var(--cgpt-bg)]'
                    : chatMcpOverride !== null
                      ? 'border-sky-500/45 bg-sky-500/10 text-sky-400 hover:bg-sky-500/15'
                      : 'border-[var(--cgpt-border)] text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]'
                }`}
                title="Select MCP servers enabled for this chat"
              >
                <Plug className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">MCP</span>
                <span className="rounded-full bg-[var(--cgpt-bg)]/50 px-1.5 py-0.2 text-[10.5px] tabular-nums">
                  {effectiveChatMcpSet.size}/{userMcpServers.length}
                </span>
              </button>
            )}

            {runtimeState?.modes && runtimeState.modes.availableModes.length > 0 && (
              <>
                <div className="sm:hidden">
                  <ThemedSelect
                    variant="pill"
                    placement="top"
                    ariaLabel="Session Mode"
                    value={runtimeState.modes.currentModeId}
                    onChange={(modeId) =>
                      activeId && sendWs({ type: 'set_mode', conversationId: activeId, modeId })
                    }
                    menuWidthClass="min-w-[200px]"
                    options={runtimeState.modes.availableModes.map((m) => ({
                      value: m.id,
                      label: m.name,
                      description: m.description ?? undefined,
                    }))}
                  />
                </div>
                <div className="hidden items-center gap-0.5 rounded-full border border-[var(--cgpt-border)] p-0.5 sm:inline-flex">
                  {runtimeState.modes.availableModes.map((mode) => {
                    const active = runtimeState.modes?.currentModeId === mode.id;
                    return (
                      <button
                        key={mode.id}
                        type="button"
                        onClick={() =>
                          activeId && sendWs({ type: 'set_mode', conversationId: activeId, modeId: mode.id })
                        }
                        className={`relative rounded-full px-2.5 py-1 text-[11.5px] font-medium transition ${
                          active
                            ? 'text-[var(--cgpt-bg)]'
                            : 'text-[var(--cgpt-text-secondary)] hover:text-[var(--cgpt-text)]'
                        }`}
                      >
                        {active && (
                          <motion.span
                            layoutId="composerModePill"
                            transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                            className="absolute inset-0 rounded-full bg-[var(--cgpt-text)]"
                          />
                        )}
                        <span className="relative z-10">{mode.name}</span>
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <AnimatePresence initial={false} mode="popLayout">
              {isStreaming && input.trim().length > 0 && (
                <motion.button
                  key={ctrlPressed ? 'queue-btn' : 'steer-btn'}
                  type="button"
                  initial={{ opacity: 0, scale: 0.9, width: 0 }}
                  animate={{ opacity: 1, scale: 1, width: 'auto' }}
                  exit={{ opacity: 0, scale: 0.9, width: 0 }}
                  whileTap={{ scale: 0.94 }}
                  transition={{ type: 'spring', stiffness: 450, damping: 32 }}
                  onClick={(e) => sendPrompt(input, e.ctrlKey || ctrlPressed ? 'queue' : 'steer')}
                  title={
                    ctrlPressed
                      ? 'Queue to run after current response (Ctrl+Enter)'
                      : 'Steer active response immediately (Enter) — Hold Ctrl to Queue'
                  }
                  className={`inline-flex h-8 shrink-0 items-center gap-1.5 overflow-hidden rounded-full px-3 text-xs font-semibold transition ${
                    ctrlPressed
                      ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                      : 'border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text)] hover:bg-[var(--cgpt-surface-hover)]'
                  }`}
                >
                  {ctrlPressed ? (
                    <>
                      <ListPlus className="h-3.5 w-3.5 shrink-0" />
                      <span>Queue</span>
                    </>
                  ) : (
                    <>
                      <CornerDownRight className="h-3.5 w-3.5 shrink-0" />
                      <span>Steer</span>
                    </>
                  )}
                </motion.button>
              )}
            </AnimatePresence>

            {isStreaming ? (
              <motion.button
                type="button"
                whileTap={{ scale: 0.92 }}
                onClick={() => activeId && sendWs({ type: 'cancel_turn', conversationId: activeId })}
                aria-label="Stop generating"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--cgpt-text)] text-[var(--cgpt-bg)] transition hover:opacity-85"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
              </motion.button>
            ) : (
              <motion.button
                type="button"
                whileTap={{ scale: 0.92 }}
                disabled={!input.trim()}
                onClick={(e) => sendPrompt(input, e.ctrlKey || ctrlPressed ? 'queue' : 'steer')}
                aria-label="Send message"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--cgpt-text)] text-[var(--cgpt-bg)] transition hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-25"
              >
                <ArrowUp className="h-4.5 w-4.5 stroke-[2.25]" />
              </motion.button>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-[var(--cgpt-bg)] text-[var(--cgpt-text)]">
      <Sidebar
        open={sidebarOpen}
        user={user}
        models={models}
        conversations={conversations}
        projects={projects}
        projectsEnabled={projectsEnabled}
        activeConversationId={activeId}
        activeProjectId={activeProjectId}
        runningConversationIds={runningConversationIds}
        activeMainTab={mainTab}
        workspaceExplorerEnabled={workspaceExplorerEnabled}
        darkMode={darkMode}
        onToggleTheme={() => setDarkMode((d) => !d)}
        onSelectConversation={(id) => {
          setMainTab('chat');
          openConversation(id);
          if (window.innerWidth < 768) setSidebarOpen(false);
        }}
        onNewChat={(projectId) => {
          void handleNewChat(projectId ?? null);
        }}
        onSelectProject={(projectId) => {
          setActiveProjectId(projectId);
          setMainTab('project');
        }}
        onCreateProject={handleCreateProject}
        onOpenWorkspace={() => setMainTab('workspace')}
        onDeleteConversation={(id) => {
          const target = conversations.find((c) => c.id === id) ?? null;
          setPendingDeleteConv(target);
        }}
        onTogglePin={handleTogglePin}
        onOpenAdmin={() => setAdminOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onLogout={async () => {
          await logoutAccount();
          setUser(null);
          setConversations([]);
          setProjects([]);
          setActiveProjectId(null);
          setMessages([]);
          setArtifacts([]);
          setActiveArtifactId(null);
          setMainTab('chat');
        }}
        onClose={() => setSidebarOpen(false)}
      />

      <main
        onTouchStart={(e) => {
          if (e.touches.length !== 1) return;
          const t = e.touches[0];
          const target = e.target as HTMLElement | null;
          const ignored = Boolean(target?.closest('pre, table, input, textarea, [data-no-swipe]'));
          swipeStartRef.current = { x: t.clientX, y: t.clientY, ignored };
        }}
        onTouchEnd={(e) => {
          const start = swipeStartRef.current;
          swipeStartRef.current = null;
          if (!start || start.ignored || e.changedTouches.length !== 1) return;
          const t = e.changedTouches[0];
          const dx = t.clientX - start.x;
          const dy = t.clientY - start.y;
          if (Math.abs(dx) < Math.abs(dy) * 1.25) return;
          if (!sidebarOpen && dx > 48 && (start.x <= 80 || dx > 84)) {
            setSidebarOpen(true);
          } else if (sidebarOpen && dx < -48) {
            setSidebarOpen(false);
          }
        }}
        className="touch-pan-y relative flex min-w-0 flex-1 flex-col bg-[var(--cgpt-bg)]"
      >
        {/* Minimal ChatGPT Top Bar */}
        <header className="relative z-20 flex min-h-14 shrink-0 items-center justify-between gap-1 px-2 pt-[env(safe-area-inset-top)] sm:px-3">
          <div className="flex min-w-0 items-center gap-0.5 sm:gap-1">
            <AnimatePresence initial={false}>
              {!sidebarOpen && (
                <motion.div
                  key="header-sidebar-controls"
                  initial={{ width: 0, opacity: 0 }}
                  animate={{ width: 'auto', opacity: 1 }}
                  exit={{ width: 0, opacity: 0 }}
                  transition={{ type: 'spring', stiffness: 400, damping: 38 }}
                  className="flex shrink-0 items-center overflow-hidden"
                >
                  <div className="flex shrink-0 items-center gap-0.5 pr-0.5">
                    <button
                      type="button"
                      onClick={() => setSidebarOpen(true)}
                      aria-label="Open sidebar"
                      className="flex h-10 w-10 items-center justify-center rounded-lg text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)] sm:h-9 sm:w-9"
                    >
                      <PanelLeft className="h-5 w-5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleNewChat()}
                      aria-label="New chat"
                      className="flex h-10 w-10 items-center justify-center rounded-lg text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)] sm:h-9 sm:w-9"
                    >
                      <SquarePen className="h-[18px] w-[18px]" />
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            <ModelPicker
              models={models}
              selectedModelId={selectedModelId}
              thinkingLevel={thinkingLevel}
              splitByProvider={modelPickerSplitByProvider}
              onSelectModel={handleSelectModel}
              onSelectThinkingLevel={handleSelectThinkingLevel}
              onManageAgents={() => {
                setSettingsTab('agents');
                setSettingsOpen(true);
              }}
              onManageVisibility={() => {
                setSettingsTab('models');
                setSettingsOpen(true);
              }}
            />

            {(() => {
              const headerProjId = activeConversation?.projectId ?? draftProjectId;
              if (!headerProjId) return null;
              const proj = projects.find((p) => p.id === headerProjId);
              if (!proj) return null;
              return (
                <button
                  type="button"
                  onClick={() => {
                    setActiveProjectId(proj.id);
                    setMainTab('project');
                  }}
                  className="ml-1 hidden items-center gap-1.5 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/70 px-2.5 py-1 text-xs font-medium text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)] sm:inline-flex"
                  title={`Open project "${proj.name}"`}
                >
                  <Folder className="h-3.5 w-3.5" />
                  <span className="max-w-[140px] truncate">{proj.name}</span>
                </button>
              );
            })()}
          </div>

          <div className="flex items-center gap-1 pr-1">
            <AnimatePresence initial={false}>
              {artifactsEnabled && artifacts.length > 0 && mainTab === 'chat' && (
                <motion.div
                  key="header-artifacts-btn"
                  initial={{ width: 0, opacity: 0, scale: 0.92 }}
                  animate={{ width: 'auto', opacity: 1, scale: 1 }}
                  exit={{ width: 0, opacity: 0, scale: 0.92 }}
                  transition={{ type: 'spring', stiffness: 400, damping: 34 }}
                  className="overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() =>
                      setActiveArtifactId((cur) => (cur ? null : artifacts[0]?.id ?? null))
                    }
                    className={`inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-[12.5px] font-medium transition ${
                      activeArtifact
                        ? 'bg-[var(--cgpt-surface)] text-[var(--cgpt-text)]'
                        : 'text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]'
                    }`}
                  >
                    <Sparkles className="h-3.5 w-3.5 shrink-0" />
                    <span className="hidden sm:inline">Artifacts ({artifacts.length})</span>
                  </button>
                </motion.div>
              )}

              {workspaceExplorerEnabled && activeId && (
                <motion.div
                  key="header-workspace-btn"
                  initial={{ width: 0, opacity: 0, scale: 0.92 }}
                  animate={{ width: 'auto', opacity: 1, scale: 1 }}
                  exit={{ width: 0, opacity: 0, scale: 0.92 }}
                  transition={{ type: 'spring', stiffness: 400, damping: 34 }}
                  className="overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => setMainTab((t) => (t === 'workspace' ? 'chat' : 'workspace'))}
                    className={`inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-[12.5px] font-medium transition ${
                      mainTab === 'workspace'
                        ? 'bg-[var(--cgpt-surface)] text-[var(--cgpt-text)]'
                        : 'text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]'
                    }`}
                    title="Files & Terminal"
                  >
                    <SquareTerminal className="h-3.5 w-3.5 shrink-0" />
                    <span className="hidden sm:inline">Workspace</span>
                  </button>
                </motion.div>
              )}
            </AnimatePresence>

            {activeId && (
              <PortForwardPopover
                conversationId={activeId}
                enabled={portForwardingEnabled}
                forwards={forwards}
                onForwardsChange={(next) => syncForwardsWithNotification(next, true)}
              />
            )}

            <AnimatePresence initial={false}>
              {containerIsActive && (
                <motion.div
                  key="header-end-chat-btn"
                  initial={{ width: 0, opacity: 0, scale: 0.92 }}
                  animate={{ width: 'auto', opacity: 1, scale: 1 }}
                  exit={{ width: 0, opacity: 0, scale: 0.92 }}
                  transition={{ type: 'spring', stiffness: 400, damping: 34 }}
                  className="overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => setPendingEndChat(true)}
                    className="inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-[12.5px] font-medium text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]"
                  >
                    <Power className="h-3.5 w-3.5 shrink-0" />
                    <span className="hidden sm:inline">End chat</span>
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </header>

        {/* Live Container Provisioning Progress Bar / Ring */}
        <AnimatePresence initial={false}>
          {(containerProgress || runtimeState?.notice) && (
            <motion.div
              key="container-progress-banner"
              initial={{ height: 0, opacity: 0, y: -6 }}
              animate={{ height: 'auto', opacity: 1, y: 0 }}
              exit={{ height: 0, opacity: 0, y: -6 }}
              transition={{ type: 'spring', stiffness: 360, damping: 32 }}
              className="shrink-0 overflow-hidden"
            >
              <div className="px-3 pb-3 pt-2 sm:px-4">
                <ContainerProgress progress={containerProgress} notice={runtimeState?.notice} />
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Stopped Container Persistent Data Banner */}
        <AnimatePresence initial={false}>
          {mainTab === 'chat' && activeConversation?.containerStatus === 'stopped' && !containerProgress && (
            <motion.div
              key="stopped-container-banner"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 380, damping: 34 }}
              className="shrink-0 overflow-hidden"
            >
              <div className="mx-auto mb-2 px-4 text-center text-[11.5px] text-[var(--cgpt-text-muted)]">
                Chat container stopped — workspace files persist across sessions. Send a message to resume.
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence mode="wait" initial={false}>
        {mainTab === 'project' && activeProjectId && projects.some((p) => p.id === activeProjectId) ? (
          <motion.div
            key={`main-project-tab-${activeProjectId}`}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <ProjectView
              project={projects.find((p) => p.id === activeProjectId)!}
              conversations={conversations}
              models={models}
              maxUploadSizeMb={maxUploadSizeMb}
              onBackToChat={() => setMainTab('chat')}
              onSelectConversation={(convId) => {
                setMainTab('chat');
                void openConversation(convId);
              }}
              onNewChatInProject={(projId) => {
                void handleNewChat(projId);
              }}
              onProjectUpdated={(updated) =>
                setProjects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)))
              }
              onDeleteProject={handleDeleteProject}
            />
          </motion.div>
        ) : mainTab === 'workspace' && workspaceExplorerEnabled && activeId ? (
          <motion.div
            key="main-workspace-tab"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <WorkspacePanel
              conversations={conversations}
              activeConversationId={activeId}
              onSelectConversation={(convId) => {
                void openConversation(convId);
              }}
              onBackToChat={() => setMainTab('chat')}
              artifactsEnabled={artifactsEnabled}
              maxUploadSizeMb={maxUploadSizeMb}
              requestedFile={requestedWorkspaceFile}
              onArtifactCreated={(artifact) => {
                setArtifacts((prev) =>
                  prev.some((a) => a.id === artifact.id)
                    ? prev.map((a) => (a.id === artifact.id ? artifact : a))
                    : [artifact, ...prev]
                );
                setActiveArtifactId(artifact.id);
                setMainTab('chat');
              }}
            />
          </motion.div>
        ) : (
        <motion.div
          key="main-chat-tab"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={{ duration: 0.16, ease: 'easeOut' }}
          className="flex min-h-0 flex-1 overflow-hidden"
        >
          {/* Single persistent flex column so the composer smoothly slides UP from bottom to center on New Chat */}
          <div className="flex min-w-0 flex-1 flex-col">
            <div
              className={`relative min-h-0 flex-1 overflow-y-auto px-3 sm:px-4 ${
                isEmpty ? 'flex flex-col justify-end pb-5 sm:pb-7' : 'pb-4 pt-3 sm:pb-6 sm:pt-4'
              }`}
            >
              <AnimatePresence mode="popLayout" initial={false}>
                {isEmpty ? (
                  <motion.h1
                    key="empty-heading"
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -8 }}
                    transition={{ type: 'spring', stiffness: 360, damping: 32 }}
                    className="mx-auto w-full max-w-[48rem] text-center text-[24px] font-semibold tracking-tight text-[var(--cgpt-text)] sm:text-[32px]"
                  >
                    What can I help with?
                  </motion.h1>
                ) : (
                  <motion.div
                    key="messages-list"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ duration: 0.16 }}
                    className="mx-auto max-w-[48rem] space-y-5 pb-2 sm:space-y-6 sm:pb-4"
                  >
                    {messages.map((msg) => (
                      <MessageItem
                        key={msg.id}
                        message={msg}
                        modelIcon={modelMap.get(msg.modelEntryId ?? selectedModelId)?.iconKey}
                        artifacts={artifacts}
                        activeArtifactId={activeArtifactId}
                        tasksEnabled={tasksEnabled}
                        onOpenArtifact={(art) => setActiveArtifactId(art.id)}
                        onOpenWorkspaceFile={
                          workspaceExplorerEnabled ? handleOpenWorkspaceFile : undefined
                        }
                        onCopy={(text) => copyToClipboard(text)}
                        onRegenerate={
                          msg.role === 'assistant' ? () => handleRegenerate(msg) : undefined
                        }
                        onEditUserMessage={
                          msg.role === 'user'
                            ? (newText) => handleEditUserMessage(msg, newText)
                            : undefined
                        }
                        onResolvePermission={(requestId, optionId, cancelled) => {
                          if (!activeId) return;
                          sendWs({
                            type: 'resolve_permission',
                            conversationId: activeId,
                            requestId,
                            optionId,
                            cancelled,
                          });
                        }}
                      />
                    ))}
                    <div ref={scrollEndRef} />
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            <motion.div
              layout="position"
              transition={{ type: 'spring', stiffness: 320, damping: 32, mass: 0.9 }}
              className={`shrink-0 bg-[var(--cgpt-bg)] px-3 sm:px-4 ${
                isEmpty ? 'pt-0' : 'pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-1 sm:pb-3'
              }`}
            >
              {composerElement}
              <AnimatePresence initial={false}>
                {!isEmpty && (
                  <motion.p
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ type: 'spring', stiffness: 360, damping: 32 }}
                    className="hidden overflow-hidden pt-2 text-center text-[11.5px] text-[var(--cgpt-text-muted)] sm:block"
                  >
                    Each chat runs in an isolated container with persistent workspace storage.
                  </motion.p>
                )}
              </AnimatePresence>
            </motion.div>

            <div
              className={
                isEmpty
                  ? 'flex-1 px-3 pt-4 pb-[max(2.5rem,env(safe-area-inset-bottom))] sm:px-4 sm:pb-16'
                  : 'h-0 shrink-0 overflow-hidden'
              }
            >
              <AnimatePresence initial={false}>
                {isEmpty && (
                  <motion.div
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 6 }}
                    transition={{ delay: 0.04, duration: 0.18 }}
                    className="mx-auto flex max-w-[48rem] flex-wrap items-center justify-center gap-1.5 sm:gap-2"
                  >
                    {STARTER_CHIPS.map((chip) => {
                      const Icon = chip.icon;
                      return (
                        <button
                          key={chip.label}
                          type="button"
                          onClick={() => sendPrompt(chip.prompt)}
                          className="inline-flex items-center gap-1.5 rounded-full border border-[var(--cgpt-border)] bg-transparent px-3 py-1.5 text-[12.5px] text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)] sm:gap-2 sm:px-3.5 sm:py-2 sm:text-[13px]"
                        >
                          <Icon className="h-3.5 w-3.5 shrink-0" />
                          <span>{chip.label}</span>
                        </button>
                      );
                    })}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>

          <AnimatePresence>
            {artifactsEnabled && activeArtifact && (
              <ArtifactViewer
                artifact={activeArtifact}
                artifacts={artifacts}
                onSelectArtifact={(art) => setActiveArtifactId(art.id)}
                onRefreshArtifact={handleRefreshArtifact}
                onOpenInWorkspace={(filePath) => handleOpenWorkspaceFile(filePath)}
                onClose={() => setActiveArtifactId(null)}
              />
            )}
          </AnimatePresence>
        </motion.div>
        )}
        </AnimatePresence>
      </main>

      {user.role === 'admin' && (
        <AdminPanel
          open={adminOpen}
          onClose={() => setAdminOpen(false)}
          onModelsUpdated={refreshModels}
          onSettingsUpdated={async () => {
            await refreshAuth();
            await refreshPrompts();
            await refreshSkills();
            await refreshMcpServers();
          }}
          onPromptsUpdated={refreshPrompts}
          onSkillsUpdated={refreshSkills}
          currentUserId={user.id}
        />
      )}

      {/* User Settings Modal (opened from bottom-left account menu or model picker shortcuts) */}
      <UserSettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        user={user}
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
        permissionPolicy={permissionPolicy}
        onChangePermissionPolicy={handleChangePermissionPolicy}
        onModelsUpdated={refreshModels}
        onPromptsUpdated={refreshPrompts}
        onSkillsUpdated={refreshSkills}
        onMcpUpdated={refreshMcpServers}
        onClose={() => {
          setSettingsOpen(false);
          setSettingsTab('general');
          void refreshMcpServers();
        }}
      />

      <ConfirmDialog
        open={Boolean(pendingDeleteConv)}
        title="Delete chat?"
        description={
          pendingDeleteConv
            ? `This will permanently delete "${pendingDeleteConv.title}" and its container.`
            : ''
        }
        confirmLabel="Delete"
        destructive
        onCancel={() => setPendingDeleteConv(null)}
        onConfirm={async () => {
          const target = pendingDeleteConv;
          setPendingDeleteConv(null);
          if (target) await handleDeleteConversation(target.id);
        }}
      />

      <ConfirmDialog
        open={pendingEndChat}
        title="End active chat container?"
        description="This stops your chat's Docker container now. Your workspace files and chat history are preserved, and the container will be cleaned up after the configured retention period."
        confirmLabel="End Chat"
        onCancel={() => setPendingEndChat(false)}
        onConfirm={async () => {
          setPendingEndChat(false);
          if (activeId) {
            const updated = await endChatSession(activeId);
            setConversations((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
          }
        }}
      />

      {/* Floating Port Exposed Notification Popup */}
      <AnimatePresence>
        {portNotification && (() => {
          const url = `${window.location.origin}/p/${portNotification.id}/${
            portNotification.publicAccess ? '' : `?token=${portNotification.shareToken}`
          }`;
          return (
            <motion.div
              key={portNotification.id}
              initial={{ opacity: 0, y: -14, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -10, scale: 0.96 }}
              transition={{ type: 'spring', stiffness: 420, damping: 32 }}
              className="fixed inset-x-3 top-[calc(env(safe-area-inset-top)+0.75rem)] z-50 mx-auto max-w-[380px] rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-popover)] p-3.5 text-xs shadow-2xl shadow-black/30 sm:inset-x-auto sm:right-4 sm:top-16 sm:mx-0 sm:w-[360px]"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-[var(--cgpt-surface)] text-[var(--cgpt-text)]">
                    <Network className="h-3.5 w-3.5" />
                  </div>
                  <div className="min-w-0">
                    <div className="font-semibold text-[var(--cgpt-text)]">
                      Port {portNotification.containerPort} Exposed
                    </div>
                    <div className="truncate font-mono text-[11px] text-[var(--cgpt-text-muted)]">
                      {url}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setPortNotification(null)}
                  aria-label="Dismiss port notification"
                  className="rounded-lg p-1 text-[var(--cgpt-text-muted)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="mt-2.5 flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await copyToClipboard(url);
                    if (!ok) return;
                    setCopiedToastId(portNotification.id);
                    setTimeout(() => setCopiedToastId(null), 1500);
                  }}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--cgpt-border)] px-2.5 py-1 text-[11px] font-medium hover:bg-[var(--cgpt-surface)]"
                >
                  {copiedToastId === portNotification.id ? (
                    <Check className="h-3 w-3 text-emerald-400" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  {copiedToastId === portNotification.id ? 'Copied' : 'Copy URL'}
                </button>
                <a
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--cgpt-text)] px-3 py-1 text-[11px] font-semibold text-[var(--cgpt-bg)] hover:opacity-90"
                >
                  <ExternalLink className="h-3 w-3" />
                  Open
                </a>
              </div>
            </motion.div>
          );
        })()}
      </AnimatePresence>

      <TopToast />
    </div>
  );
}

export default App;
