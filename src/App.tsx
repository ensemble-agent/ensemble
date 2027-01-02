import {
  DEFAULT_NOTIFICATION_EVENTS,
  loadNotificationEvents,
  onNotificationOpenChat,
  requestNotificationPermission,
  saveNotificationEvents,
  showSystemNotification,
  type NotificationEvent,
} from './lib/notifications';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Check,
  Copy,
  CornerDownRight,
  Database,
  ExternalLink,
  File as FileIcon,
  FileSearch,
  FileText,
  Film,
  Folder,
  Globe,
  ListChecks,
  ListPlus,
  Loader2,
  MessagesSquare,
  Mic,
  MicOff,
  MoreHorizontal,
  Network,
  PanelLeft,
  Paperclip,
  Phone,
  PhoneOff,
  Plug,
  Plus,
  Power,
  Share2,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  SquarePen,
  SquareTerminal,
  X,
} from 'lucide-react';
import {
  applyMarkdownAutoFenceOnChange,
  applyMarkdownEnterContinuation,
  applyMarkdownFormatAction,
  isCursorInsideCodeFence,
} from './lib/markdownComposer';
import { LiveMarkdownPrompt } from './components/LiveMarkdownPrompt';
import { DictationBar } from './components/DictationBar';
import {
  derivePermissionPolicyForMode,
  isAgentPermissionModeList,
  shouldShowPermissionPolicyControl,
} from '../shared/acp-modes';
import { clampPermissionPolicy, isPermissionPolicyAllowed } from '../shared/permissions';
import type {
  AcpCommandInfo,
  ArtifactItem,
  BrowserSessionState,
  ChatAttachment,
  ChatMessage,
  ContainerProgress as ContainerProgressType,
  Conversation,
  ConversationContextUsage,
  CustomPrompt,
  CustomSkill,
  MessageBlock,
  PermissionPolicy,
  PortForward,
  Project,
  QueuedPromptItem,
  SessionRuntimeState,
  SpeechEngineMode,
  ThinkingLevel,
  UserMcpServerView,
  UserModelOption,
  UserPublic,
  WsClientMessage,
  WsServerMessage,
} from '../shared/types';
import {
  compactConversation,
  createConversation,
  deleteProject,
  endChatSession,
  fetchArtifactDetail,
  fetchAuthStatus,
  fetchBrowserState,
  fetchContextPreview,
  fetchConversationDetail,
  fetchConversations,
  fetchProjects,
  fetchModelCommands,
  fetchUserMcpServers,
  fetchUserModels,
  fetchUserPrompts,
  fetchUserSkills,
  logoutAccount,
  markConversationRead,
  patchConversation,
  removeConversation,
  saveProject,
  startBrowserSession,
  stopBrowserSession,
  switchConversationMessageVersion,
  transcribeAudioBlob,
  editConversationMessage,
  uploadConversationAttachment,
} from './lib/api';
import { Sidebar } from './components/Sidebar';
import { ModelPicker } from './components/ModelPicker';
import { MessageItem } from './components/MessageItem';
import { useImageLightbox } from './components/ImageLightbox';
import { ThemedSelect } from './components/ThemedSelect';
import { ConfirmDialog } from './components/ConfirmDialog';
import { ShareDialog } from './components/ShareDialog';
import { AuthView } from './components/AuthView';
import { StartupAnimation } from './components/StartupAnimation';
import { ContainerProgress } from './components/ContainerProgress';
import { PortForwardPopover } from './components/PortForwardPopover';
import { AdminPanel } from './components/AdminPanel';
import { UserSettingsModal, type UserSettingsTab } from './components/UserSettingsModal';
import { ArtifactViewer } from './components/ArtifactViewer';
import { BrowserViewer } from './components/BrowserViewer';
import { RightPanelDock, type RightPanelTab } from './components/RightPanelDock';
import { WorkspacePanel } from './components/WorkspacePanel';
import { ProjectView } from './components/ProjectView';
import { ModelIcon } from './components/ModelIcon';
import { TaskProgressCard } from './components/TaskProgressCard';
import { ContextRingPopover } from './components/ContextRingPopover';
import { TopToast } from './components/TopToast';
import { LiveCallBanner } from './components/LiveCallBanner';
import { copyToClipboard, extractClipboardFiles } from './lib/clipboard';
import {
  cycleConversationId,
  isEditableElement,
  matchGlobalShortcut,
} from './lib/shortcuts';
import { convertAudioBlobToWav } from './lib/audio';
import { LiveVoiceClient, type LiveVoiceClientState } from './lib/live-voice-client';
import { notifySaved } from './lib/toast';
import { speakTextWithMode, stopSpeaking } from './lib/tts';
import {
  clearDraftsAfterSend,
  createEmptyDraftsMap,
  createSendLock,
  readStoredDrafts,
  shouldAttachCreatedConversation,
  shouldSuppressDraftWriteDuringSend,
  updateStoredDraft,
  writeStoredDrafts,
  type InFlightSendState,
  type StoredDraftsMap,
} from './lib/drafts';

interface PendingComposerAttachment {
  localId: string;
  name: string;
  size: number;
  mimeType: string;
  status: 'staged' | 'uploading' | 'ready' | 'error';
  error?: string;
  previewUrl?: string;
  file?: File;
  attachment?: ChatAttachment;
}

interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult:
    | ((event: {
        resultIndex: number;
        results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
      }) => void)
    | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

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

function SteerQueueButton({
  onTrigger,
}: {
  onTrigger: (mode: 'steer' | 'queue') => void;
}) {
  const [ctrlHeld, setCtrlHeld] = useState(false);

  useEffect(() => {
    const sync = (e: KeyboardEvent) => {
      const next = Boolean(e.ctrlKey);
      setCtrlHeld((prev) => (prev === next ? prev : next));
    };
    const clear = () => setCtrlHeld(false);
    window.addEventListener('keydown', sync);
    window.addEventListener('keyup', sync);
    window.addEventListener('blur', clear);
    return () => {
      window.removeEventListener('keydown', sync);
      window.removeEventListener('keyup', sync);
      window.removeEventListener('blur', clear);
    };
  }, []);

  return (
    <motion.button
      key={ctrlHeld ? 'queue-btn' : 'steer-btn'}
      type="button"
      initial={{ opacity: 0, scale: 0.9, width: 0 }}
      animate={{ opacity: 1, scale: 1, width: 'auto' }}
      exit={{ opacity: 0, scale: 0.9, width: 0 }}
      whileTap={{ scale: 0.94 }}
      transition={{ type: 'spring', stiffness: 450, damping: 32 }}
      onClick={(e) => onTrigger(e.ctrlKey || ctrlHeld ? 'queue' : 'steer')}
      title={
        ctrlHeld
          ? 'Queue to run after current response (Ctrl+Enter)'
          : 'Steer active response immediately (Enter) — Hold Ctrl to Queue'
      }
      className={`inline-flex h-8 shrink-0 items-center gap-1.5 overflow-hidden rounded-lg px-3 text-xs font-semibold transition ${
        ctrlHeld
          ? 'bg-emerald-600 text-white hover:bg-emerald-500'
          : 'border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text)] hover:bg-[var(--cgpt-surface-hover)]'
      }`}
    >
      {ctrlHeld ? (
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
  );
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

function playNotificationChime() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.08);
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.25);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.26);
    osc.onended = () => void ctx.close().catch(() => {});
  } catch {
    // ignore autoplay / audio context restrictions
  }
}

export function App() {
  const { openImage } = useImageLightbox();
  const [darkMode, setDarkMode] = useState(true);
  const [authChecked, setAuthChecked] = useState(false);
  const [user, setUser] = useState<UserPublic | null>(null);
  const loginIntroHandledRef = useRef(false);
  const [showLoginIntro, setShowLoginIntro] = useState(false);
  const handleLoginIntroComplete = useCallback(() => setShowLoginIntro(false), []);
  const [hasUsers, setHasUsers] = useState(true);
  const [allowRegistration, setAllowRegistration] = useState(true);
  const [portForwardingEnabled, setPortForwardingEnabled] = useState(true);
  const [workspaceExplorerEnabled, setWorkspaceExplorerEnabled] = useState(true);
  const [artifactsEnabled, setArtifactsEnabled] = useState(true);
  const [browserEnabledByAdmin, setBrowserEnabledByAdmin] = useState(true);
  const [maxUploadSizeMb, setMaxUploadSizeMb] = useState(25);
  const [modelPickerSplitByProvider, setModelPickerSplitByProvider] = useState(true);
  const [tasksEnabled, setTasksEnabled] = useState(true);
  const [customPromptsEnabled, setCustomPromptsEnabled] = useState(true);
  const [customMcpEnabled, setCustomMcpEnabled] = useState(true);
  const [userMcpServers, setUserMcpServers] = useState<UserMcpServerView[]>([]);
  const [projectsEnabled, setProjectsEnabled] = useState(true);
  const [contextIndicatorEnabled, setContextIndicatorEnabled] = useState(true);
  const [autoCompactEnabled, setAutoCompactEnabled] = useState(true);
  const [voiceInputEnabled, setVoiceInputEnabled] = useState(true);
  const [ttsEnabled, setTtsEnabled] = useState(true);
  const [sttMode, setSttMode] = useState<SpeechEngineMode>('web');
  const [ttsMode, setTtsMode] = useState<SpeechEngineMode>('web');
  const [liveVoiceEnabled, setLiveVoiceEnabled] = useState(false);
  const [liveCallState, setLiveCallState] = useState<LiveVoiceClientState | null>(null);
  const liveClientRef = useRef<LiveVoiceClient | null>(null);
  const [draftsEnabled, setDraftsEnabled] = useState(true);
  const [fileUploadsEnabled, setFileUploadsEnabled] = useState(true);
  const [chatSharingEnabled, setChatSharingEnabled] = useState(true);
  const [allowPublicChatSharing, setAllowPublicChatSharing] = useState(true);
  const [chatCollaborationEnabled, setChatCollaborationEnabled] = useState(true);
  const [notificationsEnabledByAdmin, setNotificationsEnabledByAdmin] = useState(true);
  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const [notificationSoundEnabled, setNotificationSoundEnabled] = useState(true);
  const [markdownAutoFormatEnabled, setMarkdownAutoFormatEnabled] = useState(true);
  const notificationsEnabledRef = useRef(false);
  const notificationSoundEnabledRef = useRef(true);
  const notificationsAdminRef = useRef(true);
  notificationsEnabledRef.current = notificationsEnabled;
  notificationSoundEnabledRef.current = notificationSoundEnabled;
  notificationsAdminRef.current = notificationsEnabledByAdmin;
  const [notificationEvents, setNotificationEvents] = useState(DEFAULT_NOTIFICATION_EVENTS);
  const notifyRef = useRef<(event: NotificationEvent, conversationId: string, body: string) => void>(
    () => {}
  );
  notifyRef.current = (event, conversationId, body) => {
    const isOtherChat = conversationId !== activeIdRef.current;
    const isAway = document.hidden || !document.hasFocus();
    if (!notificationsAdminRef.current || !notificationEvents[event]) return;
    if (!isOtherChat && !isAway) return;
    if (notificationSoundEnabledRef.current) playNotificationChime();
    if (!notificationsEnabledRef.current) return;
    const title =
      conversationsRef.current.find((c) => c.id === conversationId)?.title || 'Ensemble';
    const suffix = { response: 'is ready', error: 'failed', permission: 'needs approval' }[event];
    void showSystemNotification({ title: `${title} ${suffix}`, body, conversationId });
  };
  const [referencedChatIds, setReferencedChatIds] = useState<string[]>([]);
  const [pendingAttachments, setPendingAttachments] = useState<PendingComposerAttachment[]>([]);
  const [composerDragOver, setComposerDragOver] = useState(false);
  const [composerChatDragOver, setComposerChatDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [customPrompts, setCustomPrompts] = useState<CustomPrompt[]>([]);
  const [customSkills, setCustomSkills] = useState<CustomSkill[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [modelPickerOpenRequest, setModelPickerOpenRequest] = useState(0);
  const newChatPullRef = useRef<{ startX: number; startY: number; triggered: boolean } | null>(null);
  const [promptPickerOpen, setPromptPickerOpen] = useState(false);
  const [mcpPickerOpen, setMcpPickerOpen] = useState(false);
  const [mobileToolsOpen, setMobileToolsOpen] = useState(false);
  const [mobileHeaderMenuOpen, setMobileHeaderMenuOpen] = useState(false);
  const [mobilePortsOpen, setMobilePortsOpen] = useState(false);
  const mobileHeaderMenuRef = useRef<HTMLDivElement>(null);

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
  const [browserPanelOpen, setBrowserPanelOpen] = useState(false);
  const [browserState, setBrowserState] = useState<BrowserSessionState | null>(null);
  const [forwards, setForwards] = useState<PortForward[]>([]);
  const [runtimeState, setRuntimeState] = useState<SessionRuntimeState | null>(null);
  const [containerProgress, setContainerProgress] = useState<ContainerProgressType | null>(null);

  const [selectedModelId, setSelectedModelId] = useState<string>('model-ensemble-sandbox-pro');
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel | null>(null);
  const [permissionPolicy, setPermissionPolicy] = useState<PermissionPolicy>('ask');
  const [defaultPermissionPolicy, setDefaultPermissionPolicy] = useState<PermissionPolicy | null>(null);
  const defaultPermissionPolicyRef = useRef<PermissionPolicy | null>(null);
  defaultPermissionPolicyRef.current = defaultPermissionPolicy;
  const [defaultModelId, setDefaultModelId] = useState<string | null>(null);
  const defaultModelIdRef = useRef<string | null>(null);
  defaultModelIdRef.current = defaultModelId;

  const [input, setInput] = useState('');
  const [isSendingPrompt, setIsSendingPrompt] = useState(false);
  const [storedDrafts, setStoredDrafts] = useState<StoredDraftsMap>(createEmptyDraftsMap);
  const [contextUsage, setContextUsage] = useState<ConversationContextUsage | null>(null);
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [recordingStream, setRecordingStream] = useState<MediaStream | null>(null);
  const [promptCursorRequest, setPromptCursorRequest] = useState<{
    start: number;
    end: number;
    nonce: number;
  } | null>(null);
  const discardVoiceRef = useRef(false);
  const [transcribingVoice, setTranscribingVoice] = useState(false);
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);
  const [loadingSpeakMessageId, setLoadingSpeakMessageId] = useState<string | null>(null);
  const [queuedPrompts, setQueuedPrompts] = useState<QueuedPromptItem[]>([]);
  const [loadingConvId, setLoadingConvId] = useState<string | null>(null);
  const lastInputPointerTypeRef = useRef<'mouse' | 'touch' | 'pen' | 'keyboard'>('keyboard');
  const swipeStartRef = useRef<{ x: number; y: number; ignored: boolean } | null>(null);
  const [adminOpen, setAdminOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<UserSettingsTab>('general');
  const [pendingDeleteConv, setPendingDeleteConv] = useState<Conversation | null>(null);
  const [shareConvId, setShareConvId] = useState<string | null>(null);
  const [searchFocusToken, setSearchFocusToken] = useState(0);
  const [shortcutsFocusToken, setShortcutsFocusToken] = useState(0);
  const [editRequest, setEditRequest] = useState<{ messageId: string; token: number } | null>(null);
  const [pendingEndChat, setPendingEndChat] = useState(false);
  const [portNotification, setPortNotification] = useState<PortForward | null>(null);
  const [copiedToastId, setCopiedToastId] = useState<string | null>(null);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [wsConnectionState, setWsConnectionState] = useState<'connected' | 'reconnecting' | 'offline'>('connected');
  const knownForwardIdsRef = useRef<Set<string>>(new Set());

  const wsRef = useRef<WebSocket | null>(null);
  const wsRetryNowRef = useRef<(() => void) | null>(null);
  const messagesRef = useRef<ChatMessage[]>([]);
  const activeIdRef = useRef<string>('');
  const userIdRef = useRef<string | null>(null);
  const conversationsRef = useRef<Conversation[]>([]);
  const storedDraftsRef = useRef<StoredDraftsMap>(storedDrafts);
  const draftsEnabledRef = useRef<boolean>(draftsEnabled);
  const draftProjectIdRef = useRef<string | null>(draftProjectId);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const voiceBaseInputRef = useRef<string>('');
  const openSeqRef = useRef<number>(0);
  const creatingNewChatRef = useRef<boolean>(false);
  const sendLockRef = useRef(createSendLock());
  const inFlightSendRef = useRef<InFlightSendState | null>(null);
  const composerTextRef = useRef<string>('');
  const progressClearTimerRef = useRef<number | null>(null);
  const messagesScrollRef = useRef<HTMLDivElement>(null);
  const shouldAutoScrollRef = useRef<boolean>(true);
  const lastScrollTopRef = useRef<number>(0);
  const touchStartYRef = useRef<number | null>(null);
  const scrollEndRef = useRef<HTMLDivElement>(null);
  const scrollStateRef = useRef<{
    conversationId: string | null;
    count: number;
    lastId: string | null;
  }>({ conversationId: null, count: 0, lastId: null });
  const smoothScrollUntilRef = useRef<number>(0);
  const autoScrollRafRef = useRef<number | null>(null);
  // Messages loaded from history on conversation open render without an enter animation.
  const historicalMessageIdsRef = useRef<Set<string>>(new Set());
  const composerObserverRef = useRef<ResizeObserver | null>(null);
  const [composerHeight, setComposerHeight] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  activeIdRef.current = activeId;
  userIdRef.current = user?.id ?? null;
  conversationsRef.current = conversations;
  messagesRef.current = messages;
  draftsEnabledRef.current = draftsEnabled;
  draftProjectIdRef.current = draftProjectId;

  const setComposerText = useCallback((nextText: string) => {
    composerTextRef.current = nextText;
    setInput(nextText);
  }, []);

  const commitStoredDrafts = useCallback((uid: string | null, next: StoredDraftsMap) => {
    storedDraftsRef.current = next;
    setStoredDrafts(next);
    if (uid) {
      writeStoredDrafts(uid, next);
    }
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  useEffect(() => {
    if (!mobileHeaderMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (mobileHeaderMenuRef.current && !mobileHeaderMenuRef.current.contains(e.target as Node)) {
        setMobileHeaderMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileHeaderMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [mobileHeaderMenuOpen]);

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
      const preferred =
        defaultModelIdRef.current && list.find((m) => m.id === defaultModelIdRef.current);
      setSelectedModelId(preferred ? preferred.id : list[0].id);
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
    setBrowserEnabledByAdmin(st.browserEnabled ?? true);
    setMaxUploadSizeMb(st.maxUploadSizeMb);
    setModelPickerSplitByProvider(st.modelPickerSplitByProvider);
    setTasksEnabled(st.tasksEnabled ?? true);
    setCustomPromptsEnabled(st.customPromptsEnabled ?? true);
    setCustomMcpEnabled(st.customMcpEnabled ?? true);
    setProjectsEnabled(st.projectsEnabled ?? true);
    setContextIndicatorEnabled(st.contextIndicatorEnabled ?? true);
    setAutoCompactEnabled(st.autoCompactEnabled ?? true);
    setVoiceInputEnabled(st.voiceInputEnabled ?? true);
    setTtsEnabled(st.ttsEnabled ?? true);
    setSttMode(st.sttMode ?? 'web');
    setTtsMode(st.ttsMode ?? 'web');
    setLiveVoiceEnabled(Boolean(st.liveVoiceEnabled));
    setDraftsEnabled(st.draftsEnabled ?? true);
    setFileUploadsEnabled(st.fileUploadsEnabled ?? true);
    setChatSharingEnabled(st.chatSharingEnabled ?? true);
    setAllowPublicChatSharing(st.allowPublicChatSharing ?? true);
    setChatCollaborationEnabled(st.chatCollaborationEnabled ?? true);
    setNotificationsEnabledByAdmin(st.notificationsEnabled ?? true);
    if (st.user?.id && typeof window !== 'undefined') {
      try {
        setNotificationsEnabled(
          window.localStorage.getItem(`ensemble.notifications.${st.user.id}`) !== '0'
        );
        setNotificationEvents(loadNotificationEvents(st.user.id));
        const rawSound = window.localStorage.getItem(`ensemble.notificationSound.${st.user.id}`);
        setNotificationSoundEnabled(rawSound !== '0');
        const rawMdFormat = window.localStorage.getItem(`ensemble.markdownAutoFormat.${st.user.id}`);
        setMarkdownAutoFormatEnabled(rawMdFormat !== '0');
      } catch {
        // ignore storage errors
      }
    }
    if (!st.workspaceExplorerEnabled) setMainTab('chat');
    if (!st.artifactsEnabled) setActiveArtifactId(null);
    if (st.browserEnabled === false) setBrowserPanelOpen(false);
    if (!loginIntroHandledRef.current) {
      loginIntroHandledRef.current = true;
      if (!st.user) {
        setShowLoginIntro(true);
      }
    }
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

  const clearPendingAttachments = useCallback(() => {
    setPendingAttachments((prev) => {
      for (const item of prev) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
      return [];
    });
  }, []);

  const removePendingAttachment = useCallback((localId: string) => {
    setPendingAttachments((prev) => {
      const target = prev.find((p) => p.localId === localId);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((p) => p.localId !== localId);
    });
  }, []);

  const handleFilesSelected = useCallback(
    async (fileList: FileList | File[]) => {
      if (!fileUploadsEnabled) {
        notifySaved('File uploads are disabled by administrator.', 'info');
        return;
      }
      const files = Array.from(fileList);
      if (files.length === 0) return;
      const maxBytes = maxUploadSizeMb * 1024 * 1024;
      const currentConvId = activeIdRef.current;

      const added: PendingComposerAttachment[] = files.map((file) => {
        const localId = `att_loc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const previewUrl = file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined;
        if (file.size > maxBytes) {
          return {
            localId,
            name: file.name,
            size: file.size,
            mimeType: file.type || 'application/octet-stream',
            status: 'error',
            error: `Exceeds ${maxUploadSizeMb} MB limit`,
            previewUrl,
          };
        }
        return {
          localId,
          name: file.name,
          size: file.size,
          mimeType: file.type || 'application/octet-stream',
          status: currentConvId ? 'uploading' : 'staged',
          previewUrl,
          file,
        };
      });

      setPendingAttachments((prev) => [...prev, ...added]);

      if (!currentConvId) return;

      await Promise.all(
        added
          .filter((item) => item.status === 'uploading' && item.file)
          .map(async (item) => {
            try {
              const { attachment } = await uploadConversationAttachment(currentConvId, item.file!);
              setPendingAttachments((prev) =>
                prev.map((p) =>
                  p.localId === item.localId
                    ? { ...p, status: 'ready', attachment, file: undefined }
                    : p
                )
              );
            } catch (err) {
              setPendingAttachments((prev) =>
                prev.map((p) =>
                  p.localId === item.localId
                    ? {
                        ...p,
                        status: 'error',
                        error: err instanceof Error ? err.message : 'Upload failed',
                      }
                    : p
                )
              );
            }
          })
      );
    },
    [fileUploadsEnabled, maxUploadSizeMb]
  );

  const openConversation = useCallback(
    async (convId: string) => {
      const seq = ++openSeqRef.current;
      const switching = activeIdRef.current !== convId;
      activeIdRef.current = convId;
      setActiveId(convId);
      stopSpeaking();
      setSpeakingMessageId(null);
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
        shouldAutoScrollRef.current = true;
        setShowScrollToBottom(false);
        setDraftProjectId(null);
        setDraftMcpServerIds(null);
        setPromptPickerOpen(false);
        setMcpPickerOpen(false);
        clearPendingAttachments();
        const restoredDraft = draftsEnabledRef.current
          ? (storedDraftsRef.current.byConversation[convId]?.text ?? '')
          : '';
        setComposerText(restoredDraft);
        const knownTarget = conversationsRef.current.find((c) => c.id === convId);
        if (knownTarget && (knownTarget.unreadCount ?? 0) > 0) {
          setConversations((prev) =>
            prev.map((c) => (c.id === convId ? { ...c, unreadCount: 0 } : c))
          );
          void markConversationRead(convId).catch(() => {});
        }
        const expectMessages = !knownTarget || (knownTarget.messageCount ?? 0) > 0;
        if (knownTarget) {
          setSelectedModelId(knownTarget.modelEntryId);
          setPermissionPolicy(knownTarget.permissionPolicy);
          setThinkingLevel(knownTarget.thinkingLevel ?? null);
        }
        setLoadingConvId(expectMessages ? convId : null);
        setMessages([]);
        setRuntimeState(null);
        setContextUsage(null);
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
      for (const m of detail.messages) historicalMessageIdsRef.current.add(m.id);
      setMessages((prev) => mergeMessagesWithLive(prev, detail.messages, convId));
      setArtifacts(detail.artifacts ?? []);
      syncForwardsWithNotification(detail.forwards, false);
      setRuntimeState(detail.runtimeState);
      if (detail.contextUsage !== undefined) {
        setContextUsage(detail.contextUsage);
      }
      if (
        detail.runtimeState?.progress &&
        detail.runtimeState.progress.step !== 'ready' &&
        detail.runtimeState.progress.step !== 'stopped' &&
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
    [sendWs, setComposerText, syncForwardsWithNotification]
  );

  useEffect(
    () => onNotificationOpenChat((conversationId) => void openConversation(conversationId)),
    [openConversation]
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
      let savedDefaultModelId: string | null = null;
      try {
        savedDefaultModelId = window.localStorage.getItem(`ensemble.defaultModelId.${user.id}`);
      } catch {
        savedDefaultModelId = null;
      }
      setDefaultModelId(savedDefaultModelId);
      defaultModelIdRef.current = savedDefaultModelId;
      const preferredModel =
        (savedDefaultModelId && modelList.find((m) => m.id === savedDefaultModelId)) ||
        modelList[0] ||
        null;
      const fallbackModel = preferredModel?.id || 'model-ensemble-sandbox-pro';
      const loadedDrafts = readStoredDrafts(user.id);
      storedDraftsRef.current = loadedDrafts;
      setStoredDrafts(loadedDrafts);

      let savedId: string | null = null;
      try {
        savedId = window.localStorage.getItem(`ensemble.activeConversation.${user.id}`);
      } catch {
        savedId = null;
      }

      if (convList.length > 0 && savedId !== '__new__') {
        setConversations(convList);
        const targetId = savedId && convList.some((c) => c.id === savedId) ? savedId : convList[0].id;
        await openConversation(targetId);
      } else {
        setConversations(convList);
        activeIdRef.current = '';
        setActiveId('');
        const restoredNew =
          draftsEnabledRef.current && loadedDrafts.newChat?.text ? loadedDrafts.newChat : null;
        setDraftProjectId(restoredNew?.projectId ?? null);
        setComposerText(restoredNew?.text ?? '');
        setDraftMcpServerIds(null);
        setSelectedModelId(fallbackModel);
        setPermissionPolicy(
          clampPermissionPolicy(
            preferredModel?.userPermissionPolicy ??
              defaultPermissionPolicyRef.current ??
              preferredModel?.defaultPermissionPolicy ??
              'ask',
            preferredModel?.maxPermissionPolicy
          )
        );
        setThinkingLevel(
          preferredModel?.defaultThinkingLevel ?? preferredModel?.thinkingLevels?.[0] ?? null
        );
      }
    })();
    return () => {
      mounted = false;
    };
  }, [user, openConversation]);

  const syncConversationQuietly = useCallback(
    async (convId: string) => {
      if (!convId || activeIdRef.current !== convId) return;
      try {
        const detail = await fetchConversationDetail(convId);
        if (activeIdRef.current !== convId) return;
        for (const m of detail.messages) historicalMessageIdsRef.current.add(m.id);
        setMessages((prev) => mergeMessagesWithLive(prev, detail.messages, convId));
        setArtifacts(detail.artifacts ?? []);
        syncForwardsWithNotification(detail.forwards, false);
        setRuntimeState(detail.runtimeState);
        if (detail.contextUsage !== undefined) {
          setContextUsage(detail.contextUsage);
        }
        setConversations((prev) =>
          prev.map((c) => (c.id === detail.conversation.id ? detail.conversation : c))
        );
      } catch {
        // ignore transient background sync error
      }
    },
    [syncForwardsWithNotification]
  );

  const syncConversationQuietlyRef = useRef(syncConversationQuietly);
  syncConversationQuietlyRef.current = syncConversationQuietly;

  // WebSocket lifecycle (only when logged in)
  useEffect(() => {
    if (!user) return;
    let closedByCleanup = false;
    let reconnectTimer: number | undefined;
    let pingTimer: number | undefined;
    let pongTimeoutTimer: number | undefined;
    let hasConnectedOnce = false;
    let reconnectAttempt = 0;

    const clearTimers = () => {
      if (reconnectTimer) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = undefined;
      }
      if (pingTimer) {
        window.clearInterval(pingTimer);
        pingTimer = undefined;
      }
      if (pongTimeoutTimer) {
        window.clearTimeout(pongTimeoutTimer);
        pongTimeoutTimer = undefined;
      }
    };

    const connect = () => {
      if (closedByCleanup) return;
      const current = wsRef.current;
      if (current && (current.readyState === WebSocket.OPEN || current.readyState === WebSocket.CONNECTING)) {
        return;
      }
      if (reconnectTimer) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = undefined;
      }

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      wsRef.current = ws;

      const sendHeartbeat = () => {
        if (ws.readyState !== WebSocket.OPEN) return;
        try {
          ws.send(JSON.stringify({ type: 'ping' }));
        } catch {
          return;
        }
        if (pongTimeoutTimer) window.clearTimeout(pongTimeoutTimer);
        pongTimeoutTimer = window.setTimeout(() => {
          if (wsRef.current === ws && ws.readyState === WebSocket.OPEN) {
            try {
              ws.close();
            } catch {
              // ignore
            }
          }
        }, 10_000);
      };

      ws.onopen = () => {
        const isReconnect = hasConnectedOnce;
        hasConnectedOnce = true;
        reconnectAttempt = 0;
        setWsConnectionState('connected');
        if (activeIdRef.current) {
          const lastKnownLeafId =
            messagesRef.current.length > 0
              ? messagesRef.current[messagesRef.current.length - 1].id
              : null;
          ws.send(
            JSON.stringify({
              type: 'subscribe',
              conversationId: activeIdRef.current,
              ...(isReconnect ? { lastKnownLeafId } : {}),
            })
          );
          if (isReconnect) {
            void syncConversationQuietlyRef.current(activeIdRef.current);
          }
        }
        if (isReconnect) {
          void fetchConversations()
            .then((list) => {
              if (!closedByCleanup) setConversations(list);
            })
            .catch(() => {});
        }
        if (pingTimer) window.clearInterval(pingTimer);
        pingTimer = window.setInterval(sendHeartbeat, 20_000);
      };

      ws.onmessage = (evt) => {
        let msg: WsServerMessage;
        try {
          msg = JSON.parse(evt.data) as WsServerMessage;
        } catch {
          return;
        }

        if (msg.type === 'pong') {
          if (pongTimeoutTimer) {
            window.clearTimeout(pongTimeoutTimer);
            pongTimeoutTimer = undefined;
          }
          return;
        }

        if (msg.type === 'conversation_updated') {
          if (msg.conversation.id === activeIdRef.current && msg.conversation.permissionPolicy) {
            setPermissionPolicy(msg.conversation.permissionPolicy);
          }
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
            if (msg.progress.step === 'stopped') {
              setContainerProgress(null);
              return;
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

        if (msg.type === 'context_usage') {
          if (msg.conversationId === activeIdRef.current) {
            setContextUsage(msg.usage);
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
            if (msg.state.permissionPolicy) {
              setPermissionPolicy(msg.state.permissionPolicy);
            }
            if (
              msg.state.progress &&
              msg.state.progress.step !== 'ready' &&
              msg.state.progress.step !== 'stopped' &&
              msg.state.progress.step !== 'error'
            ) {
              setContainerProgress(msg.state.progress);
            } else if (
              msg.state.status === 'ready' ||
              msg.state.status === 'streaming' ||
              msg.state.status === 'idle' ||
              msg.state.status === 'stopped' ||
              msg.state.status === 'error'
            ) {
              if (
                progressClearTimerRef.current &&
                (msg.state.status === 'idle' || msg.state.status === 'stopped')
              ) {
                window.clearTimeout(progressClearTimerRef.current);
                progressClearTimerRef.current = null;
              }
              setContainerProgress((cur) => {
                if (!cur) return null;
                if (msg.state.status === 'ready' || msg.state.status === 'streaming') {
                  return cur.step === 'ready' ? cur : null;
                }
                if (msg.state.status === 'error') {
                  return cur.step === 'error' ? cur : null;
                }
                return null;
              });
            }
          }
          return;
        }

        if (msg.type === 'messages_replaced') {
          if (msg.conversationId !== activeIdRef.current) return;
          setMessages(msg.messages);
          setConversations((prev) =>
            prev.map((c) =>
              c.id === msg.conversationId ? { ...c, messageCount: msg.messages.length } : c
            )
          );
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

        if (msg.type === 'browser_state') {
          if (msg.conversationId !== activeIdRef.current) return;
          setBrowserState(msg.state);
          if (msg.openHint) {
            setActiveArtifactId(null);
            setBrowserPanelOpen(true);
          }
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
            setBrowserPanelOpen(false);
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
          notifyRef.current(
            'permission',
            msg.conversationId,
            msg.permission.toolCall.title || msg.permission.toolCall.name || 'A tool needs approval.'
          );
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
          const isOtherChat = msg.conversationId !== activeIdRef.current;
          if (msg.stopReason !== 'cancelled') {
            notifyRef.current(
              msg.error ? 'error' : 'response',
              msg.conversationId,
              msg.error ? String(msg.error).slice(0, 140) : 'Your response has finished generating.'
            );
          }
          if (isOtherChat) {
            if (msg.stopReason !== 'cancelled') {
              setConversations((prev) =>
                prev.map((c) =>
                  c.id === msg.conversationId
                    ? { ...c, unreadCount: (c.unreadCount ?? 0) + 1 }
                    : c
                )
              );
              const existing = conversationsRef.current.find((c) => c.id === msg.conversationId);
              const nextUnread = (existing?.unreadCount ?? 0) + 1;
              void patchConversation(msg.conversationId, { unreadCount: nextUnread }).catch(() => {});
            }
            return;
          }
          if (msg.stopReason === 'cancelled') {
            if (progressClearTimerRef.current) {
              window.clearTimeout(progressClearTimerRef.current);
              progressClearTimerRef.current = null;
            }
            setContainerProgress(null);
            setRuntimeState((cur) =>
              cur && cur.conversationId === msg.conversationId
                ? {
                    ...cur,
                    status: cur.status === 'connecting' ? 'idle' : cur.status,
                    progress: null,
                    notice: null,
                  }
                : cur
            );
          } else {
            setContainerProgress((cur) =>
              cur && cur.step !== 'ready' && cur.step !== 'error' ? null : cur
            );
          }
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
        if (pingTimer) {
          window.clearInterval(pingTimer);
          pingTimer = undefined;
        }
        if (pongTimeoutTimer) {
          window.clearTimeout(pongTimeoutTimer);
          pongTimeoutTimer = undefined;
        }
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        if (!closedByCleanup) {
          if (hasConnectedOnce || navigator.onLine === false) {
            setWsConnectionState(navigator.onLine === false ? 'offline' : 'reconnecting');
          }
          if (!reconnectTimer) {
            const delayMs = Math.min(15_000, 1000 * Math.pow(2, reconnectAttempt));
            reconnectAttempt = Math.min(reconnectAttempt + 1, 5);
            reconnectTimer = window.setTimeout(() => {
              reconnectTimer = undefined;
              connect();
            }, delayMs);
          }
        }
      };
    };

    const handleOffline = () => {
      if (closedByCleanup) return;
      setWsConnectionState('offline');
    };

    const retryNow = () => {
      if (closedByCleanup) return;
      reconnectAttempt = 0;
      if (reconnectTimer) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = undefined;
      }
      setWsConnectionState(navigator.onLine === false ? 'offline' : 'reconnecting');
      connect();
    };
    wsRetryNowRef.current = retryNow;

    const handleResumeSync = () => {
      if (closedByCleanup) return;
      if (document.visibilityState === 'hidden') return;
      const ws = wsRef.current;
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        reconnectAttempt = 0;
        connect();
        return;
      }
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: 'ping' }));
        } catch {
          // ignore
        }
        void fetchConversations()
          .then((list) => {
            if (!closedByCleanup) setConversations(list);
          })
          .catch(() => {});
        if (activeIdRef.current) {
          const lastKnownLeafId =
            messagesRef.current.length > 0
              ? messagesRef.current[messagesRef.current.length - 1].id
              : null;
          try {
            ws.send(
              JSON.stringify({
                type: 'subscribe',
                conversationId: activeIdRef.current,
                lastKnownLeafId,
              })
            );
          } catch {
            // ignore
          }
          void syncConversationQuietlyRef.current(activeIdRef.current);
        }
      }
    };

    connect();
    document.addEventListener('visibilitychange', handleResumeSync);
    window.addEventListener('focus', handleResumeSync);
    window.addEventListener('pageshow', handleResumeSync);
    window.addEventListener('online', handleResumeSync);
    window.addEventListener('offline', handleOffline);
    return () => {
      closedByCleanup = true;
      wsRetryNowRef.current = null;
      document.removeEventListener('visibilitychange', handleResumeSync);
      window.removeEventListener('focus', handleResumeSync);
      window.removeEventListener('pageshow', handleResumeSync);
      window.removeEventListener('online', handleResumeSync);
      window.removeEventListener('offline', handleOffline);
      clearTimers();
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [user]);

  const cancelAutoScrollRaf = useCallback(() => {
    if (autoScrollRafRef.current !== null) {
      cancelAnimationFrame(autoScrollRafRef.current);
      autoScrollRafRef.current = null;
    }
  }, []);

  const scrollMessagesToBottom = useCallback((smooth = false) => {
    const el = messagesScrollRef.current;
    if (!el) return;
    cancelAutoScrollRaf();
    shouldAutoScrollRef.current = true;
    setShowScrollToBottom(false);
    if (smooth) {
      smoothScrollUntilRef.current = performance.now() + 500;
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    } else {
      smoothScrollUntilRef.current = 0;
      el.scrollTop = el.scrollHeight;
      lastScrollTopRef.current = el.scrollTop;
    }
  }, [cancelAutoScrollRaf]);

  const unstickAutoScroll = useCallback(() => {
    const el = messagesScrollRef.current;
    cancelAutoScrollRaf();
    if (shouldAutoScrollRef.current) {
      shouldAutoScrollRef.current = false;
    }
    if (smoothScrollUntilRef.current > 0) {
      smoothScrollUntilRef.current = 0;
      if (el) {
        // Cancel any in-flight browser smooth scroll immediately at the current offset.
        el.scrollTo({ top: el.scrollTop, behavior: 'auto' });
      }
    }
    if (el) {
      const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      setShowScrollToBottom(distanceFromBottom > 60 && el.scrollHeight > el.clientHeight + 120);
    }
  }, [cancelAutoScrollRaf]);

  const scheduleSmoothFollowBottom = useCallback(() => {
    if (autoScrollRafRef.current !== null) return;
    const step = () => {
      autoScrollRafRef.current = null;
      const el = messagesScrollRef.current;
      if (!el || !shouldAutoScrollRef.current) return;
      const target = Math.max(0, el.scrollHeight - el.clientHeight);
      const dist = target - el.scrollTop;
      if (dist <= 0.75) {
        if (dist > 0) {
          el.scrollTop = target;
          lastScrollTopRef.current = el.scrollTop;
        }
        return;
      }
      // Smoothly ease toward the bottom while staying responsive during rapid token bursts.
      const stepPx = dist > 260 ? dist : Math.max(1.2, dist * 0.28);
      smoothScrollUntilRef.current = performance.now() + 120;
      el.scrollTop = Math.min(target, el.scrollTop + stepPx);
      lastScrollTopRef.current = el.scrollTop;
      autoScrollRafRef.current = requestAnimationFrame(step);
    };
    autoScrollRafRef.current = requestAnimationFrame(step);
  }, []);

  useEffect(() => cancelAutoScrollRaf, [cancelAutoScrollRaf]);

  const handleMessagesScroll = useCallback(() => {
    const el = messagesScrollRef.current;
    if (!el) return;
    const prevTop = lastScrollTopRef.current;
    const currentTop = el.scrollTop;
    lastScrollTopRef.current = currentTop;

    const distanceFromBottom = el.scrollHeight - currentTop - el.clientHeight;
    const scrolledUp = currentTop < prevTop - 2;
    const smoothInFlight = performance.now() < smoothScrollUntilRef.current;

    if (scrolledUp) {
      cancelAutoScrollRaf();
      shouldAutoScrollRef.current = false;
      smoothScrollUntilRef.current = 0;
      setShowScrollToBottom(distanceFromBottom > 60 && el.scrollHeight > el.clientHeight + 120);
      return;
    }

    if (distanceFromBottom <= 28) {
      shouldAutoScrollRef.current = true;
      setShowScrollToBottom(false);
    } else if (!smoothInFlight) {
      cancelAutoScrollRaf();
      shouldAutoScrollRef.current = false;
      setShowScrollToBottom(distanceFromBottom > 60 && el.scrollHeight > el.clientHeight + 120);
    }
  }, [cancelAutoScrollRaf]);

  const lastMessage = messages[messages.length - 1];
  // Before paint: a conversation switch (or its first message load) jumps straight to
  // the bottom so the first painted frame of long history is the bottom, never the top.
  // Same-conversation streaming updates smoothly ease to the bottom while pinned and
  // stop immediately when the user scrolls up.
  useLayoutEffect(() => {
    const el = messagesScrollRef.current;
    if (!el) return;
    const prev = scrollStateRef.current;
    const lastId = lastMessage?.id ?? null;
    const conversationSwitched = prev.conversationId !== activeId;
    const firstLoad = !conversationSwitched && prev.count === 0 && messages.length > 0;
    scrollStateRef.current = { conversationId: activeId, count: messages.length, lastId };

    if (conversationSwitched || firstLoad) {
      cancelAutoScrollRaf();
      shouldAutoScrollRef.current = true;
      setShowScrollToBottom(false);
      smoothScrollUntilRef.current = 0;
      el.scrollTop = el.scrollHeight;
      lastScrollTopRef.current = el.scrollTop;
      return;
    }
    if (messages.length === 0 || !shouldAutoScrollRef.current) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight <= 1) return;
    scheduleSmoothFollowBottom();
  }, [activeId, messages, lastMessage, cancelAutoScrollRaf, scheduleSmoothFollowBottom]);

  // Keeps the empty-state overlay (heading above, starter chips below) anchored to the
  // composer's centred position whatever height the composer currently has. A callback
  // ref is required because the chat column mounts only after auth/conversations load.
  const setComposerWrapperEl = useCallback((el: HTMLDivElement | null) => {
    composerObserverRef.current?.disconnect();
    composerObserverRef.current = null;
    if (!el) return;
    const update = () =>
      setComposerHeight((prev) => (prev === el.offsetHeight ? prev : el.offsetHeight));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    composerObserverRef.current = observer;
  }, []);

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === activeId) ?? null,
    [conversations, activeId]
  );
  const shareConversation = useMemo(
    () => (shareConvId ? conversations.find((c) => c.id === shareConvId) ?? null : null),
    [conversations, shareConvId]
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
  const selectedModel = modelMap.get(selectedModelId) ?? models[0] ?? null;
  const maxAllowedPermissionPolicy: PermissionPolicy =
    selectedModel?.maxPermissionPolicy ?? 'auto-all';
  const permissionOptions = useMemo(
    () =>
      (
        [
          {
            value: 'ask' as const,
            label: 'Ask',
            description: 'Prompt before running tools or edits',
          },
          {
            value: 'auto-read' as const,
            label: 'Auto reads',
            description: 'Allow reads; ask for writes',
          },
          {
            value: 'auto-all' as const,
            label: 'Auto all',
            description: 'Auto-approve tool requests',
          },
        ] as const
      ).filter((opt) => isPermissionPolicyAllowed(opt.value, maxAllowedPermissionPolicy)),
    [maxAllowedPermissionPolicy]
  );
  const clampedPermissionPolicy = clampPermissionPolicy(
    permissionPolicy,
    maxAllowedPermissionPolicy
  );
  const showToolPermissionsSelect = shouldShowPermissionPolicyControl(
    runtimeState?.modes?.availableModes,
    runtimeState?.modes?.currentModeId,
    clampedPermissionPolicy
  );

  useEffect(() => {
    setMobilePortsOpen(false);
  }, [activeId, portForwardingEnabled]);

  useEffect(() => {
    if (!activeId || !browserEnabledByAdmin) {
      setBrowserState(null);
      setBrowserPanelOpen(false);
      return;
    }
    let cancelled = false;
    fetchBrowserState(activeId)
      .then((res) => {
        if (!cancelled) setBrowserState(res.state);
      })
      .catch(() => {
        if (!cancelled) setBrowserState(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeId, browserEnabledByAdmin]);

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

  const persistDraftForTarget = useCallback(
    (convId: string, nextText: string, projectId: string | null) => {
      const uid = userIdRef.current;
      if (!uid) return;
      const isClearing = nextText.trim().length === 0;
      if (!isClearing) {
        if (!draftsEnabledRef.current) return;
        if (shouldSuppressDraftWriteDuringSend(inFlightSendRef.current, convId, nextText)) {
          return;
        }
      }
      const prev = storedDraftsRef.current;
      const updated = updateStoredDraft(prev, convId, nextText, projectId);
      if (updated === prev) return;
      commitStoredDrafts(uid, updated);
    },
    [commitStoredDrafts]
  );

  const clearDraftsForSend = useCallback(
    (targetConvId: string, fromNewChat: boolean, sentTextToMatch?: string) => {
      const uid = userIdRef.current;
      const prev = storedDraftsRef.current;
      const updated = clearDraftsAfterSend(prev, targetConvId, fromNewChat, sentTextToMatch);
      if (updated === prev) return;
      commitStoredDrafts(uid, updated);
    },
    [commitStoredDrafts]
  );

  const setComposerInput = useCallback(
    (nextText: string) => {
      setComposerText(nextText);
      persistDraftForTarget(activeIdRef.current, nextText, draftProjectIdRef.current);
    },
    [persistDraftForTarget, setComposerText]
  );

  const discardNewChatDraft = useCallback(() => {
    const uid = userIdRef.current;
    if (!uid) return;
    const prev = storedDraftsRef.current;
    if (prev.newChat !== null) {
      commitStoredDrafts(uid, { ...prev, newChat: null });
    }
    if (!activeIdRef.current) {
      setComposerText('');
    }
  }, [commitStoredDrafts, setComposerText]);

  const handleToggleVoice = useCallback(async () => {
    if (transcribingVoice) return;
    if (isRecordingVoice) {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // ignore
        }
      }
      setIsRecordingVoice(false);
      return;
    }

    if (sttMode === 'openai') {
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices?.getUserMedia ||
        typeof MediaRecorder === 'undefined'
      ) {
        notifySaved('Audio recording requires microphone access over HTTPS or localhost', 'info');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        mediaStreamRef.current = stream;
        setRecordingStream(stream);
        discardVoiceRef.current = false;
        const preferredMime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find(
          (m) => MediaRecorder.isTypeSupported?.(m)
        );
        const recorder = preferredMime
          ? new MediaRecorder(stream, { mimeType: preferredMime })
          : new MediaRecorder(stream);
        audioChunksRef.current = [];
        voiceBaseInputRef.current = input;
        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) audioChunksRef.current.push(ev.data);
        };
        recorder.onstop = async () => {
          setIsRecordingVoice(false);
          setRecordingStream(null);
          for (const track of stream.getTracks()) track.stop();
          mediaStreamRef.current = null;
          mediaRecorderRef.current = null;
          const chunks = audioChunksRef.current;
          audioChunksRef.current = [];
          if (discardVoiceRef.current) {
            discardVoiceRef.current = false;
            return;
          }
          if (chunks.length === 0) return;
          const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
          if (blob.size < 128) return;
          setTranscribingVoice(true);
          try {
            const uploadBlob = await convertAudioBlobToWav(blob);
            const transcript = await transcribeAudioBlob(uploadBlob);
            const clean = transcript.trim();
            if (clean) {
              const base = voiceBaseInputRef.current.trimEnd();
              const combined = base ? `${base} ${clean}` : clean;
              setComposerInput(combined);
            } else {
              notifySaved('No speech detected in recording', 'info');
            }
          } catch (err) {
            notifySaved(err instanceof Error ? err.message : 'Transcription failed', 'info');
          } finally {
            setTranscribingVoice(false);
          }
        };
        mediaRecorderRef.current = recorder;
        recorder.start();
        setIsRecordingVoice(true);
      } catch {
        setIsRecordingVoice(false);
        notifySaved('Microphone permission denied or unavailable', 'info');
      }
      return;
    }

    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionInstance;
      webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
    };
    const SpeechRecCtor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechRecCtor) {
      notifySaved('Voice input requires browser SpeechRecognition (HTTPS or localhost)', 'info');
      return;
    }
    try {
      const rec = new SpeechRecCtor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en-US';
      voiceBaseInputRef.current = input;
      let finalized = '';
      rec.onresult = (event) => {
        if (discardVoiceRef.current) return;
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const r = event.results[i];
          const transcript = r[0]?.transcript ?? '';
          if (r.isFinal) finalized += transcript;
          else interim += transcript;
        }
        const spoken = `${finalized}${interim}`.trim();
        const base = voiceBaseInputRef.current.trimEnd();
        const combined = base && spoken ? `${base} ${spoken}` : base || spoken;
        setComposerInput(combined);
      };
      rec.onerror = (event) => {
        setIsRecordingVoice(false);
        if (event.error && event.error !== 'aborted' && event.error !== 'no-speech') {
          notifySaved(`Voice input error: ${event.error}`, 'info');
        }
      };
      rec.onend = () => {
        setIsRecordingVoice(false);
        setRecordingStream(null);
        recognitionRef.current = null;
        if (discardVoiceRef.current) {
          discardVoiceRef.current = false;
          setComposerInput(voiceBaseInputRef.current);
        }
      };
      discardVoiceRef.current = false;
      recognitionRef.current = rec;
      rec.start();
      setIsRecordingVoice(true);
    } catch {
      setIsRecordingVoice(false);
      notifySaved('Unable to start microphone voice input', 'info');
    }
  }, [input, isRecordingVoice, setComposerInput, sttMode, transcribingVoice]);

  const handleDiscardVoice = useCallback(() => {
    discardVoiceRef.current = true;
    audioChunksRef.current = [];
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) track.stop();
      mediaStreamRef.current = null;
    }
    setRecordingStream(null);
    setIsRecordingVoice(false);
    setComposerInput(voiceBaseInputRef.current);
    notifySaved('Recording discarded', 'info');
  }, [setComposerInput]);

  const applyComposerFormat = useCallback(
    (
      action: 'bold' | 'italic' | 'code',
      startOverride?: number,
      endOverride?: number
    ) => {
      const el = textareaRef.current;
      const start = startOverride ?? el?.selectionStart ?? input.length;
      const end = endOverride ?? el?.selectionEnd ?? start;
      const res = applyMarkdownFormatAction(input, start, end, action);
      setComposerInput(res.value);
      setPromptCursorRequest((prev) => ({
        start: res.selectionStart,
        end: res.selectionEnd,
        nonce: (prev?.nonce ?? 0) + 1,
      }));
    },
    [input, setComposerInput]
  );

  const handleToggleSpeak = useCallback(
    (messageId: string, text: string) => {
      if (speakingMessageId === messageId || loadingSpeakMessageId === messageId) {
        stopSpeaking();
        setSpeakingMessageId(null);
        setLoadingSpeakMessageId(null);
        return;
      }
      void speakTextWithMode(text, ttsMode, {
        onLoading: () => {
          setSpeakingMessageId(null);
          setLoadingSpeakMessageId(messageId);
        },
        onStart: () => {
          setLoadingSpeakMessageId((cur) => (cur === messageId ? null : cur));
          setSpeakingMessageId(messageId);
        },
        onEnd: () => {
          setLoadingSpeakMessageId((cur) => (cur === messageId ? null : cur));
          setSpeakingMessageId((cur) => (cur === messageId ? null : cur));
        },
        onError: (msg) => {
          setLoadingSpeakMessageId((cur) => (cur === messageId ? null : cur));
          setSpeakingMessageId((cur) => (cur === messageId ? null : cur));
          notifySaved(msg, 'info');
        },
      });
    },
    [loadingSpeakMessageId, speakingMessageId, ttsMode]
  );

  const stopLiveCall = useCallback(() => {
    liveClientRef.current?.stop();
    liveClientRef.current = null;
    setLiveCallState(null);
  }, []);

  useEffect(() => {
    return () => {
      liveClientRef.current?.stop();
      liveClientRef.current = null;
    };
  }, []);

  const handleToggleLiveCall = useCallback(() => {
    if (liveClientRef.current) {
      stopLiveCall();
      return;
    }
    stopSpeaking();
    setSpeakingMessageId(null);
    setLoadingSpeakMessageId(null);

    const initialConvId = activeIdRef.current || null;
    const client = new LiveVoiceClient(initialConvId, (next) => {
      if (next.status === 'closed') {
        liveClientRef.current = null;
        setLiveCallState(null);
        return;
      }
      if (next.status === 'error' && next.error) {
        notifySaved(next.error, 'info');
        liveClientRef.current?.stop();
        liveClientRef.current = null;
        setLiveCallState(null);
        return;
      }
      setLiveCallState(next);
      if (
        next.permissionPolicy &&
        (next.permissionPolicy === 'ask' ||
          next.permissionPolicy === 'auto-read' ||
          next.permissionPolicy === 'auto-all')
      ) {
        setPermissionPolicy(next.permissionPolicy);
      }
      if (next.conversationId && next.conversationId !== activeIdRef.current) {
        const createdId = next.conversationId;
        activeIdRef.current = createdId;
        setActiveId(createdId);
        sendWs({ type: 'subscribe', conversationId: createdId });
        void fetchConversations().then((list) => setConversations(list)).catch(() => {});
      }
    });
    liveClientRef.current = client;
    void client.start({
      conversationId: initialConvId,
      modelEntryId: selectedModelId || undefined,
    });
  }, [selectedModelId, sendWs, stopLiveCall]);

  const handleCompactContext = useCallback(async () => {
    if (!activeIdRef.current) return;
    const res = await compactConversation(activeIdRef.current);
    setContextUsage({ ...res.usage, isCompacting: false });
    setConversations((prev) =>
      prev.map((c) => (c.id === res.conversation.id ? res.conversation : c))
    );
    if (res.compacted) {
      notifySaved('Conversation context compacted');
    } else {
      notifySaved('Not enough messages to compact yet', 'info');
    }
  }, []);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 192)}px`;
  }, [input]);

  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.abort();
      } catch {
        // ignore
      }
      try {
        mediaRecorderRef.current?.stop();
      } catch {
        // ignore
      }
      if (mediaStreamRef.current) {
        for (const t of mediaStreamRef.current.getTracks()) t.stop();
      }
      stopSpeaking();
    };
  }, []);

  useEffect(() => {
    if (!user || !contextIndicatorEnabled) return;
    if (activeId) return;
    let cancelled = false;
    fetchContextPreview({
      modelEntryId: selectedModelId,
      projectId: draftProjectId,
      mcpServerIds: draftMcpServerIds,
    })
      .then((usage) => {
        if (!cancelled && !activeIdRef.current) {
          setContextUsage(usage);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [user, contextIndicatorEnabled, activeId, selectedModelId, draftProjectId, draftMcpServerIds]);

  const handleNewChat = useCallback(
    (projectId: string | null = null, opts?: { restoreDraft?: boolean }) => {
      openSeqRef.current += 1;
      activeIdRef.current = '';
      setActiveId('');
      stopSpeaking();
      setSpeakingMessageId(null);
      const savedNew = draftsEnabledRef.current ? storedDraftsRef.current.newChat : null;
      if (opts?.restoreDraft && savedNew) {
        setDraftProjectId(savedNew.projectId ?? null);
        setComposerText(savedNew.text);
      } else {
        setDraftProjectId(projectId ?? null);
        setComposerText('');
      }
      setDraftMcpServerIds(null);
      clearPendingAttachments();
      setMainTab('chat');
      setMessages([]);
      setArtifacts([]);
      setActiveArtifactId(null);
      setForwards([]);
      setRuntimeState(null);
      setContextUsage(null);
      setQueuedPrompts([]);
      setContainerProgress(null);
      setPortNotification(null);
      setLoadingConvId(null);
      setPromptPickerOpen(false);
      setMcpPickerOpen(false);
      setReferencedChatIds([]);
      setMobileToolsOpen(false);
      setMobileHeaderMenuOpen(false);
      const preferredNewModel =
        (defaultModelIdRef.current ? modelMap.get(defaultModelIdRef.current) : undefined) ??
        modelMap.get(selectedModelId);
      if (preferredNewModel) {
        setSelectedModelId(preferredNewModel.id);
        const supported = preferredNewModel.thinkingLevels ?? [];
        setThinkingLevel(preferredNewModel.defaultThinkingLevel ?? supported[0] ?? null);
      }
      const nextModel = preferredNewModel ?? modelMap.get(selectedModelId);
      const resolvedDefault = clampPermissionPolicy(
        nextModel?.userPermissionPolicy ??
          defaultPermissionPolicyRef.current ??
          nextModel?.defaultPermissionPolicy ??
          'ask',
        nextModel?.maxPermissionPolicy
      );
      setPermissionPolicy(resolvedDefault);
      if (userIdRef.current) {
        try {
          window.localStorage.setItem(`ensemble.activeConversation.${userIdRef.current}`, '__new__');
        } catch {
          // ignore storage errors
        }
      }
      textareaRef.current?.focus();
    },
    [setComposerText]
  );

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
    if (userIdRef.current) {
      persistDraftForTarget(id, '', null);
    }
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

  const handleRenameConversation = async (conv: Conversation, newTitle: string) => {
    const updated = await patchConversation(conv.id, { title: newTitle });
    setConversations((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
    notifySaved('Chat renamed');
  };

  const handleToggleArchiveConversation = async (conv: Conversation) => {
    const nextArchived = !conv.archived;
    const updated = await patchConversation(conv.id, { archived: nextArchived });
    setConversations((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
    notifySaved(nextArchived ? 'Chat archived' : 'Chat restored from archive', 'info');
  };

  const handleSetConversationRead = async (conv: Conversation, unread: boolean) => {
    const updated = unread
      ? await patchConversation(conv.id, { unreadCount: 1 })
      : await markConversationRead(conv.id);
    setConversations((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
  };

  // Global clipboard paste: attach images or files even when the composer is not focused
  useEffect(() => {
    if (!user || !fileUploadsEnabled) return;
    const onPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented) return;
      if (mainTab !== 'chat') return;
      if (settingsOpen || adminOpen || shareConvId || pendingDeleteConv || activeArtifactId) {
        return;
      }
      if (isEditableElement(e.target)) return;
      const files = extractClipboardFiles(e.clipboardData);
      if (files.length === 0) return;
      e.preventDefault();
      void handleFilesSelected(files);
      textareaRef.current?.focus();
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [
    user,
    fileUploadsEnabled,
    mainTab,
    settingsOpen,
    adminOpen,
    shareConvId,
    pendingDeleteConv,
    activeArtifactId,
    handleFilesSelected,
  ]);

  // Global keyboard shortcuts for navigation
  useEffect(() => {
    if (!user) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const hasModalOpen = Boolean(
        settingsOpen || adminOpen || shareConvId || pendingDeleteConv || activeArtifactId
      );
      const action = matchGlobalShortcut(e, {
        inEditable: isEditableElement(e.target),
        hasModalOpen,
      });
      if (!action) return;

      e.preventDefault();
      switch (action) {
        case 'new_chat':
          setMainTab('chat');
          void handleNewChat(null);
          requestAnimationFrame(() => textareaRef.current?.focus());
          break;
        case 'focus_search':
          setSidebarOpen(true);
          setSearchFocusToken((t) => t + 1);
          break;
        case 'toggle_sidebar':
          setSidebarOpen((v) => !v);
          break;
        case 'prev_chat':
        case 'next_chat': {
          const targetId = cycleConversationId(
            conversations,
            activeId,
            action === 'prev_chat' ? -1 : 1
          );
          if (targetId) {
            setMainTab('chat');
            void openConversation(targetId);
          }
          break;
        }
        case 'edit_last_prompt': {
          if (mainTab !== 'chat' || isStreaming) break;
          const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user');
          if (lastUserMsg) {
            setEditRequest((prev) => ({
              messageId: lastUserMsg.id,
              token: (prev?.token ?? 0) + 1,
            }));
          }
          break;
        }
        case 'open_settings':
          setSettingsTab('general');
          setSettingsOpen(true);
          break;
        case 'open_shortcuts':
          setSettingsTab('general');
          setSettingsOpen(true);
          setShortcutsFocusToken((t) => t + 1);
          break;
        case 'focus_composer':
          setMainTab('chat');
          requestAnimationFrame(() => textareaRef.current?.focus());
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    user,
    settingsOpen,
    adminOpen,
    shareConvId,
    pendingDeleteConv,
    activeArtifactId,
    mainTab,
    isStreaming,
    conversations,
    activeId,
    messages,
    handleNewChat,
    openConversation,
  ]);

  const handleSelectModel = async (model: UserModelOption) => {
    setSelectedModelId(model.id);
    const supported = model.thinkingLevels ?? [];
    const nextThinking =
      thinkingLevel && supported.includes(thinkingLevel)
        ? thinkingLevel
        : model.defaultThinkingLevel ?? supported[0] ?? null;
    setThinkingLevel(nextThinking);
    const previousPolicy =
      (activeId ? conversations.find((c) => c.id === activeId)?.permissionPolicy : undefined) ??
      permissionPolicy;
    const nextPolicy = clampPermissionPolicy(
      model.userPermissionPolicy ??
        defaultPermissionPolicyRef.current ??
        model.defaultPermissionPolicy ??
        permissionPolicy,
      model.maxPermissionPolicy
    );
    setPermissionPolicy(nextPolicy);
    if (activeId) {
      try {
        const updated = await patchConversation(activeId, {
          modelEntryId: model.id,
          thinkingLevel: nextThinking,
          permissionPolicy: nextPolicy,
        });
        setPermissionPolicy(updated.permissionPolicy);
        setConversations((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      } catch {
        setPermissionPolicy(previousPolicy);
      }
    }
  };

  const handleSelectThinkingLevel = async (level: ThinkingLevel) => {
    setThinkingLevel(level);
    if (activeId) {
      sendWs({ type: 'set_thinking_level', conversationId: activeId, thinkingLevel: level });
      await patchConversation(activeId, { thinkingLevel: level });
    }
  };

  const handleChangeDefaultModelId = (modelId: string | null) => {
    const clean = modelId?.trim() ? modelId.trim() : null;
    setDefaultModelId(clean);
    defaultModelIdRef.current = clean;
    if (userIdRef.current) {
      try {
        if (clean) {
          window.localStorage.setItem(`ensemble.defaultModelId.${userIdRef.current}`, clean);
        } else {
          window.localStorage.removeItem(`ensemble.defaultModelId.${userIdRef.current}`);
        }
      } catch {
        // ignore storage errors
      }
    }
    if (!activeIdRef.current && clean) {
      const target = modelMap.get(clean);
      if (target) {
        setSelectedModelId(target.id);
        const supported = target.thinkingLevels ?? [];
        setThinkingLevel(target.defaultThinkingLevel ?? supported[0] ?? null);
        setPermissionPolicy(
          clampPermissionPolicy(
            target.userPermissionPolicy ??
              defaultPermissionPolicyRef.current ??
              target.defaultPermissionPolicy ??
              'ask',
            target.maxPermissionPolicy
          )
        );
      }
    }
  };

  const handleChangeDefaultPermissionPolicy = (policy: PermissionPolicy) => {
    setDefaultPermissionPolicy(policy);
    defaultPermissionPolicyRef.current = policy;
    if (userIdRef.current) {
      try {
        window.localStorage.setItem(
          `ensemble.defaultPermissionPolicy.${userIdRef.current}`,
          policy
        );
      } catch {
        // ignore storage errors
      }
    }
    if (!activeId) {
      const currentModel = modelMap.get(selectedModelId);
      setPermissionPolicy(
        clampPermissionPolicy(
          currentModel?.userPermissionPolicy ?? policy,
          currentModel?.maxPermissionPolicy
        )
      );
    }
  };

  useEffect(() => {
    if (!user?.id) {
      setDefaultPermissionPolicy(null);
      return;
    }
    try {
      const saved = window.localStorage.getItem(
        `ensemble.defaultPermissionPolicy.${user.id}`
      );
      if (saved === 'ask' || saved === 'auto-read' || saved === 'auto-all') {
        setDefaultPermissionPolicy(saved);
        defaultPermissionPolicyRef.current = saved;
        if (!activeIdRef.current) {
          const currentModel = modelMap.get(selectedModelId);
          setPermissionPolicy(
            clampPermissionPolicy(
              currentModel?.userPermissionPolicy ?? saved,
              currentModel?.maxPermissionPolicy
            )
          );
        }
      } else {
        setDefaultPermissionPolicy(null);
      }
    } catch {
      setDefaultPermissionPolicy(null);
    }
  }, [user?.id, modelMap, selectedModelId]);

  const handleChangePermissionPolicy = async (policy: PermissionPolicy) => {
    const previousPolicy =
      (activeId ? conversations.find((c) => c.id === activeId)?.permissionPolicy : undefined) ??
      permissionPolicy;
    const clamped = clampPermissionPolicy(policy, maxAllowedPermissionPolicy);
    setPermissionPolicy(clamped);
    if (activeId) {
      try {
        const updated = await patchConversation(activeId, { permissionPolicy: clamped });
        setPermissionPolicy(updated.permissionPolicy);
        setConversations((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      } catch {
        setPermissionPolicy(previousPolicy);
      }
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

  const sendPrompt = async (
    text: string,
    deliveryMode: 'steer' | 'queue' = 'steer',
    opts?: { fromComposer?: boolean }
  ) => {
    const effectiveRawText = opts?.fromComposer ? composerTextRef.current : text;
    const trimmed = expandCustomPromptText(effectiveRawText);
    const readyItems = pendingAttachments.filter((p) => p.status === 'ready' && p.attachment);
    const stagedItems = pendingAttachments.filter((p) => p.status === 'staged' && p.file);
    const uploadingNow = pendingAttachments.some((p) => p.status === 'uploading');
    if (uploadingNow) return;
    if (!trimmed && readyItems.length === 0 && stagedItems.length === 0) return;
    if (!sendLockRef.current.tryAcquire()) return;
    setIsSendingPrompt(true);
    // Asked from the first sent message, while the browser still treats this as a user gesture.
    if (notificationsEnabledByAdmin && notificationsEnabled) requestNotificationPermission();

    const fromNewChat = !activeIdRef.current;
    const shouldClearComposer = Boolean(opts?.fromComposer) || fromNewChat;
    const initialDraftProjectId = draftProjectIdRef.current;
    const sendOpenSeq = openSeqRef.current;
    let targetConvId = activeIdRef.current;
    let attachedToView = true;
    inFlightSendRef.current = shouldClearComposer
      ? {
          fromNewChat,
          targetConvId,
          sentText: effectiveRawText,
        }
      : null;

    try {
      if (isRecordingVoice) {
        try {
          recognitionRef.current?.stop();
        } catch {
          // ignore
        }
        setIsRecordingVoice(false);
      }
      if (shouldClearComposer) {
        voiceBaseInputRef.current = '';
        setComposerText('');
        if (textareaRef.current) textareaRef.current.style.height = 'auto';
        clearDraftsForSend(targetConvId, fromNewChat);
      }
      setPromptPickerOpen(false);
      setMcpPickerOpen(false);
      setReferencedChatIds([]);
      setMobileToolsOpen(false);
      setMobileHeaderMenuOpen(false);

      if (!targetConvId) {
        if (creatingNewChatRef.current) return;
        creatingNewChatRef.current = true;
        try {
          const created = await createConversation({
            modelEntryId: selectedModelId || models[0]?.id,
            permissionPolicy,
            thinkingLevel,
            projectId: initialDraftProjectId ?? null,
            mcpServerIds: draftMcpServerIds,
            reuseEmpty: false,
          });
          targetConvId = created.id;
          attachedToView = shouldAttachCreatedConversation({
            startOpenSeq: sendOpenSeq,
            currentOpenSeq: openSeqRef.current,
            currentActiveId: activeIdRef.current,
          });
          setConversations((prev) => {
            const next = prev.some((c) => c.id === created.id)
              ? prev.map((c) => (c.id === created.id ? created : c))
              : [created, ...prev];
            return [...next].sort(
              (a, b) => Number(b.pinned ?? 0) - Number(a.pinned ?? 0) || b.updatedAt - a.updatedAt
            );
          });
          if (attachedToView) {
            activeIdRef.current = created.id;
            if (inFlightSendRef.current) {
              inFlightSendRef.current.targetConvId = created.id;
            }
            setActiveId(created.id);
            setDraftProjectId(null);
            setDraftMcpServerIds(null);
            if (shouldClearComposer) {
              clearDraftsForSend(created.id, true, effectiveRawText);
              if (
                composerTextRef.current.trim().length > 0 &&
                composerTextRef.current.trim() !== effectiveRawText.trim()
              ) {
                persistDraftForTarget(created.id, composerTextRef.current, null);
              }
            }
            if (userIdRef.current) {
              try {
                window.localStorage.setItem(
                  `ensemble.activeConversation.${userIdRef.current}`,
                  created.id
                );
              } catch {
                // ignore storage errors
              }
            }
            sendWs({ type: 'subscribe', conversationId: created.id });
          } else {
            inFlightSendRef.current = null;
          }
        } catch (err) {
          inFlightSendRef.current = null;
          const stillOnOriginView = shouldAttachCreatedConversation({
            startOpenSeq: sendOpenSeq,
            currentOpenSeq: openSeqRef.current,
            currentActiveId: activeIdRef.current,
          });
          if (stillOnOriginView && shouldClearComposer && composerTextRef.current === '') {
            setComposerText(effectiveRawText);
            persistDraftForTarget('', effectiveRawText, initialDraftProjectId);
          }
          throw err;
        } finally {
          creatingNewChatRef.current = false;
        }
      }

      const uploadedStaged: ChatAttachment[] = [];
      if (stagedItems.length > 0) {
        setPendingAttachments((prev) =>
          prev.map((p) => (p.status === 'staged' ? { ...p, status: 'uploading' } : p))
        );
        try {
          for (const item of stagedItems) {
            if (!item.file) continue;
            const { attachment } = await uploadConversationAttachment(targetConvId, item.file);
            uploadedStaged.push(attachment);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Attachment upload failed';
          notifySaved(msg, 'info');
          inFlightSendRef.current = null;
          const stillViewingTarget =
            attachedToView && activeIdRef.current === targetConvId;
          if (stillViewingTarget && shouldClearComposer && composerTextRef.current === '') {
            setComposerText(effectiveRawText);
            persistDraftForTarget(targetConvId, effectiveRawText, null);
          }
          setPendingAttachments((prev) =>
            prev.map((p) => (p.status === 'uploading' ? { ...p, status: 'staged' } : p))
          );
          return;
        }
      }

      const finalAttachments: ChatAttachment[] = [
        ...readyItems.map((p) => p.attachment!),
        ...uploadedStaged,
      ];
      clearPendingAttachments();
      if (shouldClearComposer && attachedToView) {
        clearDraftsForSend(targetConvId, fromNewChat, effectiveRawText);
      }

      const outgoingRefIds = chatCollaborationEnabled
        ? referencedChatIds.filter((id) => id !== targetConvId).slice(0, 5)
        : [];
      if (outgoingRefIds.length > 0) {
        setReferencedChatIds([]);
        }

      if (attachedToView && activeIdRef.current === targetConvId) {
        shouldAutoScrollRef.current = true;
        setShowScrollToBottom(false);
      }
      sendWs({
        type: 'send_prompt',
        conversationId: targetConvId,
        content: trimmed,
        attachments: finalAttachments.length > 0 ? finalAttachments : undefined,
        referencedConversationIds: outgoingRefIds.length > 0 ? outgoingRefIds : undefined,
        modelEntryId: selectedModelId,
        permissionPolicy,
        thinkingLevel: thinkingLevel ?? undefined,
        deliveryMode,
      });
    } finally {
      inFlightSendRef.current = null;
      sendLockRef.current.release();
      setIsSendingPrompt(false);
    }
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
    try {
      const res = await editConversationMessage(activeId, prevUser.id, {
        content: prevUser.content,
        attachments: prevUser.attachments ?? [],
        modelEntryId: selectedModelId || undefined,
        permissionPolicy,
        thinkingLevel,
      });
      if (res.messages.length > 0) {
        setMessages(res.messages);
        setConversations((prev) =>
          prev.map((c) => (c.id === activeId ? { ...c, messageCount: res.messages.length } : c))
        );
      }
      shouldAutoScrollRef.current = true;
    } catch (err) {
      notifySaved(
        err instanceof Error ? err.message : 'Failed to regenerate response',
        'info'
      );
    }
  };

  const handleEditUserMessage = async (
    userMessage: ChatMessage,
    newText: string,
    attachments: ChatAttachment[]
  ) => {
    if (!activeId || isStreaming) return;
    try {
      const res = await editConversationMessage(activeId, userMessage.id, {
        content: newText,
        attachments,
        modelEntryId: selectedModelId || undefined,
        permissionPolicy,
        thinkingLevel,
      });
      setMessages(res.messages);
      setConversations((prev) =>
        prev.map((c) => (c.id === activeId ? { ...c, messageCount: res.messages.length } : c))
      );
    } catch (err) {
      notifySaved(err instanceof Error ? err.message : 'Failed to edit message', 'info');
    }
  };

  const handleSwitchMessageVersion = async (targetMessageId: string) => {
    if (!activeId || isStreaming) return;
    try {
      const res = await switchConversationMessageVersion(activeId, targetMessageId);
      setMessages(res.messages);
      if (res.usage) setContextUsage(res.usage);
      setConversations((prev) =>
        prev.map((c) => (c.id === activeId ? { ...c, messageCount: res.messages.length } : c))
      );
    } catch (err) {
      notifySaved(err instanceof Error ? err.message : 'Failed to switch prompt version', 'info');
    }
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
      <div className="relative min-h-dvh w-full bg-[var(--cgpt-bg)]">
        <AuthView
          hasUsers={hasUsers}
          allowRegistration={allowRegistration}
          onAuthenticated={(authedUser) => {
            setShowLoginIntro(false);
            setUser(authedUser);
            setHasUsers(true);
            try {
              const next = new URLSearchParams(window.location.search).get('next');
              if (next && next.startsWith('/') && !next.startsWith('//')) {
                window.location.assign(next);
              }
            } catch {
              // ignore invalid redirect targets
            }
          }}
        />
        <AnimatePresence>
          {showLoginIntro && (
            <StartupAnimation
              key="login-startup-animation"
              onComplete={handleLoginIntroComplete}
            />
          )}
        </AnimatePresence>
      </div>
    );
  }

  const isEmpty =
    messages.length === 0 &&
    loadingConvId !== activeId &&
    !(activeConversation && (activeConversation.messageCount ?? 0) > 0);
  // Hold the messages list's enter animation until the switched-to conversation's
  // detail has arrived, so the fade-in always runs with content already in place.
  const messagesReady = loadingConvId !== activeId;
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
                    setComposerInput(nextVal);
                  } else {
                    setComposerInput(cmd.content);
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
                {userMcpServers.length > 0 && (
                  <span className="rounded-md bg-[var(--cgpt-surface)] px-1.5 py-0.5 text-[10px]">
                    {chatMcpOverride !== null ? 'Custom' : 'Default'}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                {userMcpServers.length > 0 && chatMcpOverride !== null && (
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
            {userMcpServers.length === 0 ? (
              <div className="space-y-2.5 rounded-xl px-3 py-4 text-center">
                <p className="text-xs text-[var(--cgpt-text-muted)]">
                  No MCP servers connected. Add one or install from Marketplace.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setMcpPickerOpen(false);
                    setSettingsTab('mcp');
                    setSettingsOpen(true);
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--cgpt-text)] px-3 text-xs font-medium text-[var(--cgpt-bg)] transition hover:opacity-90"
                >
                  <Plug className="h-3.5 w-3.5" />
                  Open MCP Settings
                </button>
              </div>
            ) : (
              <>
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
              </>
            )}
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
                      setComposerInput(input.trim() ? `${input.trim()}\n\n${nextVal}` : nextVal);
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

      <AnimatePresence>
        {mobileToolsOpen && !mcpPickerOpen && !promptPickerOpen && slashSuggestions.length === 0 && (
          <motion.div
            initial={{ opacity: 0, y: 6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.98 }}
            transition={{ type: 'spring', stiffness: 440, damping: 34 }}
            className="absolute inset-x-0 bottom-full z-30 mb-2 rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-popover)] p-2.5 shadow-xl sm:hidden"
          >
            <div className="mb-2 flex items-center justify-between px-1 text-[11px] font-medium text-[var(--cgpt-text-muted)]">
              <span>Tools &amp; Session Options</span>
              <button
                type="button"
                onClick={() => setMobileToolsOpen(false)}
                className="rounded-md p-1 text-[var(--cgpt-text-muted)] hover:text-[var(--cgpt-text)]"
                aria-label="Close tools menu"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="space-y-2">
              <div className="flex flex-wrap gap-1.5">
                {fileUploadsEnabled && (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileToolsOpen(false);
                      fileInputRef.current?.click();
                    }}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-3 text-xs font-medium text-[var(--cgpt-text)]"
                  >
                    <Paperclip className="h-3.5 w-3.5" />
                    <span>Attach file</span>
                  </button>
                )}
                {(customPromptsEnabled || customPrompts.length > 0) && (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileToolsOpen(false);
                      setMcpPickerOpen(false);
                      setPromptPickerOpen(true);
                    }}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-3 text-xs font-medium text-[var(--cgpt-text)]"
                  >
                    <BookOpen className="h-3.5 w-3.5" />
                    <span>Prompts</span>
                  </button>
                )}
                {customMcpEnabled && (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileToolsOpen(false);
                      setPromptPickerOpen(false);
                      setMcpPickerOpen(true);
                    }}
                    className={`inline-flex h-9 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium ${
                      chatMcpOverride !== null
                        ? 'border-sky-500/45 bg-sky-500/10 text-sky-400'
                        : 'border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text)]'
                    }`}
                  >
                    <Plug className="h-3.5 w-3.5" />
                    <span>
                      {userMcpServers.length > 0
                        ? `MCP (${effectiveChatMcpSet.size}/${userMcpServers.length})`
                        : 'MCP'}
                    </span>
                  </button>
                )}
              </div>

              {showToolPermissionsSelect && (
                <div>
                  <div className="mb-1 px-1 text-[10.5px] font-medium text-[var(--cgpt-text-muted)]">
                    Tool Permissions
                  </div>
                  <ThemedSelect<PermissionPolicy>
                    variant="field"
                    size="sm"
                    placement="top"
                    ariaLabel="Permission Policy"
                    icon={<Shield className="h-3.5 w-3.5" />}
                    value={clampedPermissionPolicy}
                    onChange={handleChangePermissionPolicy}
                    options={permissionOptions}
                  />
                </div>
              )}

              {runtimeState?.modes && runtimeState.modes.availableModes.length > 0 && (() => {
                const usesAgentPermissionModes =
                  isAgentPermissionModeList(runtimeState.modes.availableModes) &&
                  !showToolPermissionsSelect;
                const allowedModes = runtimeState.modes.availableModes.filter((m) => {
                  const implied = derivePermissionPolicyForMode(m.id, 'ask');
                  return !implied || isPermissionPolicyAllowed(implied, maxAllowedPermissionPolicy);
                });
                if (allowedModes.length === 0) return null;
                return (
                  <div>
                    <div className="mb-1 px-1 text-[10.5px] font-medium text-[var(--cgpt-text-muted)]">
                      {usesAgentPermissionModes ? 'Agent Mode & Permissions' : 'Session Mode'}
                    </div>
                    <ThemedSelect
                      variant="field"
                      size="sm"
                      placement="top"
                      ariaLabel={usesAgentPermissionModes ? 'Agent Mode & Permissions' : 'Session Mode'}
                      icon={
                        usesAgentPermissionModes ? (
                          <Shield className="h-3.5 w-3.5" />
                        ) : (
                          <SlidersHorizontal className="h-3.5 w-3.5" />
                        )
                      }
                      value={runtimeState.modes.currentModeId}
                      onChange={(modeId) =>
                        activeId && sendWs({ type: 'set_mode', conversationId: activeId, modeId })
                      }
                      options={allowedModes.map((m) => ({
                        value: m.id,
                        label: m.name,
                        description: m.description ?? undefined,
                      }))}
                    />
                  </div>
                );
              })()}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div
        onDragEnter={(e) => {
          const types = e.dataTransfer?.types;
          if (!types) return;
          if (chatCollaborationEnabled && types.includes('application/x-ensemble-chat-ref')) {
            e.preventDefault();
            setComposerChatDragOver(true);
            return;
          }
          if (fileUploadsEnabled && types.includes('Files')) {
            e.preventDefault();
            setComposerDragOver(true);
          }
        }}
        onDragOver={(e) => {
          const types = e.dataTransfer?.types;
          if (!types) return;
          if (chatCollaborationEnabled && types.includes('application/x-ensemble-chat-ref')) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'link';
            setComposerChatDragOver(true);
            return;
          }
          if (fileUploadsEnabled && types.includes('Files')) {
            e.preventDefault();
            setComposerDragOver(true);
          }
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node)) return;
          setComposerDragOver(false);
          setComposerChatDragOver(false);
        }}
        onDrop={(e) => {
          setComposerDragOver(false);
          setComposerChatDragOver(false);
          const chatRefRaw = e.dataTransfer?.getData('application/x-ensemble-chat-ref');
          if (chatRefRaw && chatCollaborationEnabled) {
            e.preventDefault();
            try {
              const parsed = JSON.parse(chatRefRaw) as { id?: string; title?: string };
              const refId = typeof parsed?.id === 'string' ? parsed.id.trim() : '';
              if (refId && refId !== activeId) {
                setReferencedChatIds((prev) => {
                  if (prev.includes(refId)) return prev;
                  if (prev.length >= 5) {
                    notifySaved('You can reference up to 5 chats per message', 'info');
                    return prev;
                  }
                  return [...prev, refId];
                });
                textareaRef.current?.focus();
              }
            } catch {
              // ignore invalid drag payload
            }
            return;
          }
          if (!fileUploadsEnabled) return;
          if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
            e.preventDefault();
            void handleFilesSelected(e.dataTransfer.files);
          }
        }}
        className={`relative rounded-[28px] border bg-[var(--cgpt-surface)] px-3.5 pb-2.5 pt-2 shadow-sm transition ${
          composerChatDragOver
            ? 'border-emerald-500 ring-2 ring-emerald-500/25'
            : composerDragOver
              ? 'border-sky-500 ring-2 ring-sky-500/20'
              : 'border-[var(--cgpt-border)] focus-within:border-black/20 dark:focus-within:border-white/20'
        }`}
      >
        {composerChatDragOver && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-[28px] bg-[var(--cgpt-surface)]/90 text-xs font-semibold text-emerald-500 backdrop-blur-[1px]">
            Drop chat here to reference it in this prompt
          </div>
        )}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              void handleFilesSelected(e.target.files);
            }
            e.target.value = '';
          }}
        />
        <AnimatePresence initial={false}>
          {referencedChatIds.length > 0 && chatCollaborationEnabled && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ type: 'spring', stiffness: 420, damping: 32 }}
              className="overflow-hidden"
            >
              <div className="flex flex-wrap gap-1.5 px-1 pb-1.5 pt-1">
                {referencedChatIds.map((refId) => {
                  const convItem = conversations.find((c) => c.id === refId);
                  if (!convItem) return null;
                  return (
                    <span
                      key={refId}
                      className="inline-flex max-w-[240px] items-center gap-1.5 rounded-full border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-1 text-[11.5px] text-[var(--cgpt-text)]"
                    >
                      <MessagesSquare className="h-3 w-3 shrink-0 text-[var(--cgpt-text-secondary)]" />
                      <span className="truncate">{convItem.title}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setReferencedChatIds((prev) => prev.filter((id) => id !== refId))
                        }
                        aria-label={`Remove reference to ${convItem.title}`}
                        className="rounded-md p-0.5 text-[var(--cgpt-text-muted)] hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  );
                })}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        <AnimatePresence initial={false}>
          {pendingAttachments.length > 0 && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              transition={{ type: 'spring', stiffness: 420, damping: 32 }}
              className="overflow-hidden"
            >
              <div className="flex flex-wrap gap-2 px-1 pb-2 pt-1">
                {pendingAttachments.map((item) => {
                  const thumbSrc =
                    item.previewUrl ||
                    (item.attachment?.category === 'image' && activeId
                      ? `/api/conversations/${encodeURIComponent(
                          activeId
                        )}/files/download?path=${encodeURIComponent(item.attachment.workspacePath)}`
                      : undefined);
                  const category = item.attachment?.category;
                  const ChipIcon =
                    category === 'database' || /\.(db|sqlite|sqlite3|duckdb|parquet)$/i.test(item.name)
                      ? Database
                      : category === 'video' || item.mimeType.startsWith('video/')
                        ? Film
                        : category === 'doc' || /\.(pdf|docx|xlsx|pptx)$/i.test(item.name)
                          ? FileText
                          : FileIcon;

                  return (
                    <motion.div
                      key={item.localId}
                      layout
                      initial={{ opacity: 0, scale: 0.92 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.9 }}
                      transition={{ type: 'spring', stiffness: 460, damping: 32 }}
                      className={`group relative flex items-center gap-2 rounded-2xl border px-2.5 py-1.5 text-xs ${
                        item.status === 'error'
                          ? 'border-rose-500/40 bg-rose-500/10 text-rose-400'
                          : 'border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text)]'
                      }`}
                    >
                      {thumbSrc ? (
                        <button
                          type="button"
                          onClick={() =>
                            openImage({
                              src: thumbSrc,
                              alt: item.name,
                              filename: item.name,
                            })
                          }
                          title={`Preview ${item.name}`}
                          className="h-9 w-9 shrink-0 cursor-zoom-in overflow-hidden rounded-xl"
                        >
                          <img
                            src={thumbSrc}
                            alt={item.name}
                            className="h-9 w-9 object-cover"
                          />
                        </button>
                      ) : (
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--cgpt-surface)] text-[var(--cgpt-text-secondary)]">
                          <ChipIcon className="h-4 w-4" />
                        </div>
                      )}
                      <div className="min-w-0 max-w-[160px]">
                        <div className="truncate font-medium">{item.name}</div>
                        <div className="truncate text-[10px] text-[var(--cgpt-text-muted)]">
                          {item.status === 'uploading'
                            ? 'Uploading...'
                            : item.status === 'error'
                              ? item.error || 'Error'
                              : item.attachment
                                ? item.attachment.attachedToContext
                                  ? 'Context + /workspace/uploads'
                                  : '/workspace/uploads only'
                                : 'Ready to upload'}
                        </div>
                      </div>
                      {item.status === 'uploading' ? (
                        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--cgpt-text-muted)]" />
                      ) : (
                        <button
                          type="button"
                          onClick={() => removePendingAttachment(item.localId)}
                          aria-label={`Remove ${item.name}`}
                          className="ml-0.5 rounded-md p-1 text-[var(--cgpt-text-muted)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </motion.div>
                  );
                })}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        <AnimatePresence initial={false}>
          {(isRecordingVoice || transcribingVoice) && (
            <DictationBar
              key="dictation-bar"
              active={isRecordingVoice}
              transcribing={transcribingVoice}
              stream={recordingStream}
              onDiscard={handleDiscardVoice}
              onFinish={() => void handleToggleVoice()}
            />
          )}
        </AnimatePresence>
        <LiveMarkdownPrompt
          value={input}
          textareaRef={textareaRef}
          cursorRequest={promptCursorRequest}
          onPaste={(e) => {
            if (!fileUploadsEnabled) return;
            const files = extractClipboardFiles(e.clipboardData);
            if (files.length > 0) {
              e.preventDefault();
              void handleFilesSelected(files);
            }
          }}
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
          onChange={(rawNextValue, rawCursor) => {
            let nextValue = rawNextValue;
            let nextCursor: number | null = null;
            if (markdownAutoFormatEnabled && typeof rawCursor === 'number') {
              const autoFence = applyMarkdownAutoFenceOnChange(input, nextValue, rawCursor);
              if (autoFence) {
                nextValue = autoFence.value;
                nextCursor = autoFence.cursor;
              } else if (nextValue.length === input.length + 1 && nextValue[rawCursor - 1] === '\n') {
                // Fallback for mobile IMEs that insert '\n' without firing keydown Enter.
                const beforeNl = nextValue.slice(0, rawCursor - 1) + nextValue.slice(rawCursor);
                const cont = applyMarkdownEnterContinuation(beforeNl, rawCursor - 1, rawCursor - 1);
                if (cont) {
                  nextValue = cont.value;
                  nextCursor = cont.cursor;
                }
              }
            }
            setComposerInput(nextValue);
            if (nextCursor !== null) {
              const pos = nextCursor;
              setPromptCursorRequest((prev) => ({
                start: pos,
                end: pos,
                nonce: (prev?.nonce ?? 0) + 1,
              }));
            }
          }}
          onKeyDown={(e, selStart, selEnd) => {
            if (e.key !== 'Shift' && e.key !== 'Control' && e.key !== 'Alt' && e.key !== 'Meta') {
              if (!e.nativeEvent.isComposing && e.nativeEvent.code && lastInputPointerTypeRef.current !== 'touch') {
                lastInputPointerTypeRef.current = 'keyboard';
              }
            }
            if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
              const lower = e.key.toLowerCase();
              if (lower === 'b') {
                e.preventDefault();
                applyComposerFormat('bold', selStart, selEnd);
                return;
              }
              if (lower === 'i') {
                e.preventDefault();
                applyComposerFormat('italic', selStart, selEnd);
                return;
              }
              if (lower === 'e') {
                e.preventDefault();
                applyComposerFormat('code', selStart, selEnd);
                return;
              }
            }
            if (e.key === 'Enter') {
              if (e.altKey) {
                return;
              }
              if (e.ctrlKey || e.metaKey) {
                if (isOnscreenKeyboardInput(e)) return;
                e.preventDefault();
                if (e.repeat) return;
                void sendPrompt(input, e.ctrlKey && isStreaming ? 'queue' : 'steer', {
                  fromComposer: true,
                });
                return;
              }
              const insideFence =
                markdownAutoFormatEnabled &&
                !e.shiftKey &&
                isCursorInsideCodeFence(input, selStart);
              if (e.shiftKey || isOnscreenKeyboardInput(e) || insideFence) {
                if (markdownAutoFormatEnabled && !e.nativeEvent.isComposing) {
                  const cont = applyMarkdownEnterContinuation(input, selStart, selEnd);
                  if (cont) {
                    e.preventDefault();
                    setComposerInput(cont.value);
                    setPromptCursorRequest((prev) => ({
                      start: cont.cursor,
                      end: cont.cursor,
                      nonce: (prev?.nonce ?? 0) + 1,
                    }));
                    return;
                  }
                }
                if (insideFence) {
                  e.preventDefault();
                  const nextValue = `${input.slice(0, selStart)}\n${input.slice(selEnd)}`;
                  const nextPos = selStart + 1;
                  setComposerInput(nextValue);
                  setPromptCursorRequest((prev) => ({
                    start: nextPos,
                    end: nextPos,
                    nonce: (prev?.nonce ?? 0) + 1,
                  }));
                } else {
                  e.preventDefault();
                  const nextValue = `${input.slice(0, selStart)}\n${input.slice(selEnd)}`;
                  const nextPos = selStart + 1;
                  setComposerInput(nextValue);
                  setPromptCursorRequest((prev) => ({
                    start: nextPos,
                    end: nextPos,
                    nonce: (prev?.nonce ?? 0) + 1,
                  }));
                }
                return;
              }
              e.preventDefault();
              if (e.repeat) return;
              void sendPrompt(input, 'steer', { fromComposer: true });
              return;
            }
            if (
              e.key === 'ArrowUp' &&
              !e.shiftKey &&
              !e.altKey &&
              !e.ctrlKey &&
              !e.metaKey &&
              !e.nativeEvent.isComposing &&
              input.length === 0 &&
              selStart === 0 &&
              selEnd === 0 &&
              slashSuggestions.length === 0 &&
              !promptPickerOpen &&
              !mcpPickerOpen &&
              !mobileToolsOpen &&
              !isStreaming
            ) {
              const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user');
              if (lastUserMsg) {
                e.preventDefault();
                setEditRequest((prev) => ({
                  messageId: lastUserMsg.id,
                  token: (prev?.token ?? 0) + 1,
                }));
              }
            }
          }}
          placeholder={
            isStreaming
              ? 'Steer active response (Enter) · Hold Ctrl to queue'
              : 'Ask anything'
          }
        />

        <div className="mt-1 flex items-center justify-between gap-2">
          {/* Mobile compact trigger + active status pill */}
          <div className="flex min-w-0 items-center gap-1.5 sm:hidden">
            <motion.button
              type="button"
              whileTap={{ scale: 0.92 }}
              onClick={() => {
                setPromptPickerOpen(false);
                setMcpPickerOpen(false);
                setMobileToolsOpen((v) => !v);
              }}
              aria-label="Tools and options"
              className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border transition ${
                mobileToolsOpen
                  ? 'border-[var(--cgpt-text)] bg-[var(--cgpt-text)] text-[var(--cgpt-bg)]'
                  : 'border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/70 text-[var(--cgpt-text-secondary)] hover:text-[var(--cgpt-text)]'
              }`}
            >
              <Plus
                className={`h-4 w-4 transition-transform duration-200 ${
                  mobileToolsOpen ? 'rotate-45' : ''
                }`}
              />
            </motion.button>
            {fileUploadsEnabled && (
              <motion.button
                type="button"
                whileTap={{ scale: 0.92 }}
                onClick={() => fileInputRef.current?.click()}
                aria-label="Attach files"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
              >
                <Paperclip className="h-4 w-4" />
              </motion.button>
            )}
            <button
              type="button"
              onClick={() => {
                setPromptPickerOpen(false);
                setMcpPickerOpen(false);
                setMobileToolsOpen((v) => !v);
              }}
              className="inline-flex h-8 min-w-0 items-center gap-1 rounded-lg border border-[var(--cgpt-border)] px-2.5 text-[11.5px] font-medium text-[var(--cgpt-text-secondary)]"
            >
              <Shield className="h-3 w-3 shrink-0" />
              <span className="truncate">
                {(() => {
                  const permLabel =
                    permissionOptions.find((o) => o.value === clampedPermissionPolicy)?.label ??
                    'Ask';
                  const modeName = runtimeState?.modes?.availableModes.find(
                    (m) => m.id === runtimeState.modes?.currentModeId
                  )?.name;
                  if (modeName) {
                    return showToolPermissionsSelect ? `${permLabel} · ${modeName}` : modeName;
                  }
                  return permLabel;
                })()}
              </span>
            </button>
          </div>

          {/* Desktop inline composer controls */}
          <div className="hidden flex-wrap items-center gap-1.5 sm:flex">
            {fileUploadsEnabled && (
              <motion.button
                type="button"
                whileTap={{ scale: 0.92 }}
                onClick={() => fileInputRef.current?.click()}
                aria-label="Attach files"
                title="Attach files (/workspace/uploads)"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
              >
                <Paperclip className="h-4 w-4" />
              </motion.button>
            )}
            {showToolPermissionsSelect && (
              <ThemedSelect<PermissionPolicy>
                variant="pill"
                placement="top"
                ariaLabel="Permission Policy"
                icon={<Shield className="h-3.5 w-3.5" />}
                value={clampedPermissionPolicy}
                onChange={handleChangePermissionPolicy}
                menuWidthClass="min-w-[230px]"
                options={permissionOptions}
              />
            )}

            {(customPromptsEnabled || customPrompts.length > 0) && (
              <button
                type="button"
                onClick={() => {
                  setMcpPickerOpen(false);
                  setPromptPickerOpen((v) => !v);
                }}
                className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition ${
                  promptPickerOpen
                    ? 'border-[var(--cgpt-text)] bg-[var(--cgpt-text)] text-[var(--cgpt-bg)]'
                    : 'border-[var(--cgpt-border)] text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]'
                }`}
                title="Insert a custom prompt (or type /slug)"
              >
                <BookOpen className="h-3.5 w-3.5" />
                <span>Prompts</span>
              </button>
            )}

            {customMcpEnabled && (
              <button
                type="button"
                onClick={() => {
                  setPromptPickerOpen(false);
                  setMcpPickerOpen((v) => !v);
                }}
                className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition ${
                  mcpPickerOpen
                    ? 'border-[var(--cgpt-text)] bg-[var(--cgpt-text)] text-[var(--cgpt-bg)]'
                    : chatMcpOverride !== null
                      ? 'border-sky-500/45 bg-sky-500/10 text-sky-400 hover:bg-sky-500/15'
                      : 'border-[var(--cgpt-border)] text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]'
                }`}
                title="Select MCP servers enabled for this chat"
              >
                <Plug className="h-3.5 w-3.5" />
                <span>MCP</span>
                {userMcpServers.length > 0 && (
                  <span className="rounded-full bg-[var(--cgpt-bg)]/50 px-1.5 py-0.2 text-[10.5px] tabular-nums">
                    {effectiveChatMcpSet.size}/{userMcpServers.length}
                  </span>
                )}
              </button>
            )}

            {runtimeState?.modes && runtimeState.modes.availableModes.length > 0 && (() => {
              const usesAgentPermissionModes =
                isAgentPermissionModeList(runtimeState.modes.availableModes) &&
                !showToolPermissionsSelect;
              const allowedModes = runtimeState.modes.availableModes.filter((m) => {
                const implied = derivePermissionPolicyForMode(m.id, 'ask');
                return !implied || isPermissionPolicyAllowed(implied, maxAllowedPermissionPolicy);
              });
              if (allowedModes.length === 0) return null;
              return (
                <ThemedSelect
                  variant="pill"
                  placement="top"
                  ariaLabel={usesAgentPermissionModes ? 'Agent Mode & Permissions' : 'Session Mode'}
                  icon={
                    usesAgentPermissionModes ? (
                      <Shield className="h-3.5 w-3.5" />
                    ) : (
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                    )
                  }
                  value={runtimeState.modes.currentModeId}
                  onChange={(modeId) =>
                    activeId && sendWs({ type: 'set_mode', conversationId: activeId, modeId })
                  }
                  menuWidthClass="min-w-[210px]"
                  options={allowedModes.map((m) => ({
                    value: m.id,
                    label: m.name,
                    description: m.description ?? undefined,
                  }))}
                />
              );
            })()}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {voiceInputEnabled && (
              <motion.button
                type="button"
                whileTap={{ scale: 0.92 }}
                disabled={transcribingVoice}
                onClick={() => void handleToggleVoice()}
                aria-label={
                  transcribingVoice
                    ? 'Transcribing audio'
                    : isRecordingVoice
                      ? 'Stop voice input'
                      : 'Start voice input'
                }
                title={
                  transcribingVoice
                    ? 'Transcribing audio...'
                    : isRecordingVoice
                      ? 'Stop voice dictation'
                      : 'Voice input'
                }
                className={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition disabled:opacity-60 ${
                  isRecordingVoice
                    ? 'bg-rose-500/15 text-rose-500'
                    : 'text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]'
                }`}
              >
                {isRecordingVoice && (
                  <span className="absolute inset-0 animate-ping rounded-lg bg-rose-500/25" />
                )}
                {transcribingVoice ? (
                  <Loader2 className="relative z-10 h-[18px] w-[18px] animate-spin" />
                ) : isRecordingVoice ? (
                  <MicOff className="relative z-10 h-[18px] w-[18px]" />
                ) : (
                  <Mic className="relative z-10 h-[18px] w-[18px]" />
                )}
              </motion.button>
            )}

            {contextIndicatorEnabled && (
              <ContextRingPopover
                usage={contextUsage}
                draftText={input}
                autoCompactEnabled={autoCompactEnabled}
                isStreaming={isStreaming}
                hasConversation={Boolean(activeId)}
                onCompact={handleCompactContext}
              />
            )}
            <AnimatePresence initial={false} mode="popLayout">
              {isStreaming &&
                (input.trim().length > 0 ||
                  pendingAttachments.some((p) => p.status === 'ready' || p.status === 'staged')) && (
                <SteerQueueButton
                  onTrigger={(mode) => void sendPrompt(input, mode, { fromComposer: true })}
                />
              )}
            </AnimatePresence>

            {isStreaming ? (
              <motion.button
                type="button"
                whileTap={{ scale: 0.92 }}
                onClick={() => {
                  if (!activeId) return;
                  if (progressClearTimerRef.current) {
                    window.clearTimeout(progressClearTimerRef.current);
                    progressClearTimerRef.current = null;
                  }
                  setContainerProgress(null);
                  setRuntimeState((cur) =>
                    cur && cur.conversationId === activeId
                      ? {
                          ...cur,
                          status: cur.status === 'connecting' ? 'idle' : cur.status,
                          progress: null,
                          notice: null,
                        }
                      : cur
                  );
                  sendWs({ type: 'cancel_turn', conversationId: activeId });
                }}
                aria-label="Stop generating"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--cgpt-text)] text-[var(--cgpt-bg)] transition hover:opacity-85"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
              </motion.button>
            ) : !input.trim() &&
              !pendingAttachments.some((p) => p.status === 'ready' || p.status === 'staged') &&
              !pendingAttachments.some((p) => p.status === 'uploading') &&
              liveVoiceEnabled &&
              !isRecordingVoice &&
              !transcribingVoice ? (
              <motion.button
                key={liveCallState ? 'live-hangup-btn' : 'live-call-btn'}
                type="button"
                initial={{ scale: 0.9, opacity: 0.7 }}
                animate={{ scale: 1, opacity: 1 }}
                whileTap={{ scale: 0.92 }}
                transition={{ type: 'spring', stiffness: 450, damping: 32 }}
                onClick={handleToggleLiveCall}
                aria-label={liveCallState ? 'End live call' : 'Call live voice model'}
                title={liveCallState ? 'End live call' : 'Call live voice model'}
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition ${
                  liveCallState
                    ? 'bg-rose-600 text-white hover:bg-rose-500'
                    : 'bg-[var(--cgpt-text)] text-[var(--cgpt-bg)] hover:opacity-85'
                }`}
              >
                {liveCallState ? (
                  <PhoneOff className="h-4 w-4" />
                ) : (
                  <Phone className="h-4 w-4" />
                )}
              </motion.button>
            ) : (
              <motion.button
                type="button"
                whileTap={{ scale: 0.92 }}
                disabled={
                  isSendingPrompt ||
                  pendingAttachments.some((p) => p.status === 'uploading') ||
                  (!input.trim() &&
                    !pendingAttachments.some((p) => p.status === 'ready' || p.status === 'staged'))
                }
                onClick={(e) =>
                  void sendPrompt(input, e.ctrlKey ? 'queue' : 'steer', { fromComposer: true })
                }
                aria-label="Send message"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--cgpt-text)] text-[var(--cgpt-bg)] transition hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-25"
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
        searchFocusToken={searchFocusToken}
        user={user}
        models={models}
        conversations={conversations}
        projects={projects}
        projectsEnabled={projectsEnabled}
        activeConversationId={activeId}
        activeProjectId={activeProjectId}
        runningConversationIds={runningConversationIds}
        activeMainTab={mainTab}
        darkMode={darkMode}
        draftsByConversation={
          draftsEnabled
            ? Object.fromEntries(
                Object.entries(storedDrafts.byConversation).map(([k, v]) => [k, v.text])
              )
            : undefined
        }
        newChatDraft={draftsEnabled ? storedDrafts.newChat : null}
        isNewChatActive={mainTab === 'chat' && !activeId}
        onSelectNewChatDraft={() => {
          void handleNewChat(storedDrafts.newChat?.projectId ?? null, { restoreDraft: true });
          if (window.innerWidth < 768) setSidebarOpen(false);
        }}
        onDiscardNewChatDraft={discardNewChatDraft}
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
        onDeleteConversation={(id) => {
          const target = conversations.find((c) => c.id === id) ?? null;
          setPendingDeleteConv(target);
        }}
        onTogglePin={handleTogglePin}
        onRenameConversation={handleRenameConversation}
        onToggleArchive={handleToggleArchiveConversation}
        onSetConversationRead={handleSetConversationRead}
        sharingEnabled={chatSharingEnabled}
        chatCollaborationEnabled={chatCollaborationEnabled}
        onShareConversation={(conv) => setShareConvId(conv.id)}
        onOpenAdmin={() => setAdminOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenShortcuts={() => {
          setSettingsTab('general');
          setSettingsOpen(true);
          setShortcutsFocusToken((t) => t + 1);
        }}
        onLogout={async () => {
          stopLiveCall();
          stopSpeaking();
          setSpeakingMessageId(null);
          try {
            recognitionRef.current?.abort();
          } catch {
            // ignore
          }
          setIsRecordingVoice(false);
          await logoutAccount();
          setUser(null);
          setConversations([]);
          setProjects([]);
          setActiveProjectId(null);
          setMessages([]);
          setContextUsage(null);
          storedDraftsRef.current = createEmptyDraftsMap();
          setStoredDrafts(createEmptyDraftsMap());
          setComposerText('');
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
        <header className="relative z-20 flex min-h-14 shrink-0 items-center justify-between gap-1 border-b border-[var(--cgpt-border)]/60 bg-[var(--cgpt-bg)] px-2 pt-[env(safe-area-inset-top)] sm:border-b-0 sm:bg-transparent sm:px-3">
          <div className="flex min-w-0 flex-1 items-center gap-0.5 sm:flex-initial sm:gap-1">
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
                      className="flex h-10 w-10 items-center justify-center rounded-xl text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)] sm:h-9 sm:w-9 sm:rounded-lg"
                    >
                      <PanelLeft className="h-5 w-5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleNewChat()}
                      aria-label="New chat"
                      className="hidden h-9 w-9 items-center justify-center rounded-lg text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)] sm:flex"
                    >
                      <SquarePen className="h-[18px] w-[18px]" />
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            <div className="min-w-0 flex-1 sm:flex-initial">
              <ModelPicker
                models={models}
                selectedModelId={selectedModelId}
                thinkingLevel={thinkingLevel}
                splitByProvider={modelPickerSplitByProvider}
                userId={user.id}
                openRequestId={modelPickerOpenRequest}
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
            </div>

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

          <div className="flex shrink-0 items-center gap-0.5 pr-0.5 sm:gap-1 sm:pr-1">
            {/* Mobile right actions: New Chat + Artifacts + Share + compact More actions sheet */}
            <div className="flex items-center gap-0.5 sm:hidden">
              <button
                type="button"
                onClick={() => handleNewChat()}
                aria-label="New chat"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]"
              >
                <SquarePen className="h-[18px] w-[18px]" />
              </button>

              {artifactsEnabled && artifacts.length > 0 && mainTab === 'chat' && (
                <button
                  type="button"
                  onClick={() => {
                    if (browserPanelOpen) {
                      setBrowserPanelOpen(false);
                      setActiveArtifactId((cur) => cur ?? artifacts[0]?.id ?? null);
                    } else {
                      setActiveArtifactId((cur) => (cur ? null : artifacts[0]?.id ?? null));
                    }
                  }}
                  aria-label={`Artifacts (${artifacts.length})`}
                  title={`Artifacts (${artifacts.length})`}
                  className={`relative flex h-10 w-10 items-center justify-center rounded-xl transition ${
                    activeArtifact && !browserPanelOpen
                      ? 'bg-[var(--cgpt-surface)] text-[var(--cgpt-text)]'
                      : 'text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]'
                  }`}
                >
                  <Sparkles className="h-[18px] w-[18px]" />
                  <span className="absolute right-1 top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[var(--cgpt-text)] px-1 text-[9.5px] font-semibold leading-none text-[var(--cgpt-bg)]">
                    {artifacts.length}
                  </span>
                </button>
              )}

              {activeId && chatSharingEnabled && (
                <button
                  type="button"
                  onClick={() => setShareConvId(activeId)}
                  aria-label="Share chat"
                  title={
                    activeConversation?.shareMode === 'public'
                      ? 'Shared with anyone with link'
                      : activeConversation?.shareMode === 'registered'
                        ? 'Shared with registered users only'
                        : 'Share chat'
                  }
                  className={`flex h-10 w-10 items-center justify-center rounded-xl transition ${
                    activeConversation?.shareMode
                      ? 'bg-sky-500/10 text-sky-500 hover:bg-sky-500/15 dark:text-sky-400'
                      : 'text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]'
                  }`}
                >
                  <Share2 className="h-[18px] w-[18px]" />
                </button>
              )}

              {activeId && portForwardingEnabled && (
                <PortForwardPopover
                  conversationId={activeId}
                  enabled={portForwardingEnabled}
                  forwards={forwards}
                  onForwardsChange={(next) => syncForwardsWithNotification(next, true)}
                  open={mobilePortsOpen}
                  onOpenChange={setMobilePortsOpen}
                  hideTrigger
                />
              )}

              {(() => {
                const headerProjId = activeConversation?.projectId ?? draftProjectId;
                const proj = headerProjId ? projects.find((p) => p.id === headerProjId) : null;
                const activeForwardCount = forwards.filter((f) => f.status === 'active').length;
                const showBrowserItem = browserEnabledByAdmin && Boolean(activeId) && mainTab === 'chat';
                const showWorkspaceItem = workspaceExplorerEnabled && Boolean(activeId);
                const showPortsItem = portForwardingEnabled && Boolean(activeId);
                const hasMoreItems =
                  showBrowserItem || showWorkspaceItem || showPortsItem || Boolean(proj) || containerIsActive;
                if (!hasMoreItems) return null;
                const hasActiveIndicator =
                  containerIsActive || browserState?.status === 'running' || activeForwardCount > 0;

                return (
                  <div ref={mobileHeaderMenuRef} className="relative">
                    <button
                      type="button"
                      onClick={() => setMobileHeaderMenuOpen((v) => !v)}
                      aria-label="More chat actions"
                      aria-expanded={mobileHeaderMenuOpen}
                      className={`relative flex h-10 w-10 items-center justify-center rounded-xl transition ${
                        mobileHeaderMenuOpen || mainTab === 'workspace' || mobilePortsOpen || browserPanelOpen
                          ? 'bg-[var(--cgpt-surface)] text-[var(--cgpt-text)]'
                          : 'text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]'
                      }`}
                    >
                      <MoreHorizontal className="h-5 w-5" />
                      {hasActiveIndicator && (
                        <span className="absolute right-2 top-2 h-1.5 w-1.5 rounded-full bg-emerald-500" />
                      )}
                    </button>

                    <AnimatePresence>
                      {mobileHeaderMenuOpen && (
                        <motion.div
                          initial={{ opacity: 0, y: -6, scale: 0.96 }}
                          animate={{ opacity: 1, y: 0, scale: 1 }}
                          exit={{ opacity: 0, y: -4, scale: 0.96 }}
                          transition={{ type: 'spring', stiffness: 440, damping: 34 }}
                          className="absolute right-0 top-full z-50 mt-1.5 w-52 overflow-hidden rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-popover)] p-1.5 shadow-2xl shadow-black/30"
                        >
                          {showBrowserItem && (
                            <button
                              type="button"
                              onClick={() => {
                                setMobileHeaderMenuOpen(false);
                                if (browserPanelOpen) {
                                  setBrowserPanelOpen(false);
                                  setActiveArtifactId(null);
                                } else {
                                  setBrowserPanelOpen(true);
                                }
                              }}
                              className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-left text-[13px] font-medium text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)]"
                            >
                              <span className="flex items-center gap-2">
                                <Globe className="h-4 w-4 shrink-0 text-[var(--cgpt-text-secondary)]" />
                                <span>Browser</span>
                              </span>
                              {browserState?.status === 'running' && (
                                <span
                                  className={`h-2 w-2 rounded-full ${
                                    browserState.agentActive ? 'animate-pulse bg-sky-400' : 'bg-emerald-500'
                                  }`}
                                />
                              )}
                            </button>
                          )}

                          {showWorkspaceItem && (
                            <button
                              type="button"
                              onClick={() => {
                                setMobileHeaderMenuOpen(false);
                                setMainTab((t) => (t === 'workspace' ? 'chat' : 'workspace'));
                              }}
                              className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-left text-[13px] font-medium text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)]"
                            >
                              <span className="flex items-center gap-2">
                                <SquareTerminal className="h-4 w-4 shrink-0 text-[var(--cgpt-text-secondary)]" />
                                <span>{mainTab === 'workspace' ? 'Back to Chat' : 'Files & Terminal'}</span>
                              </span>
                            </button>
                          )}

                          {showPortsItem && (
                            <button
                              type="button"
                              onClick={() => {
                                setMobileHeaderMenuOpen(false);
                                setMobilePortsOpen(true);
                              }}
                              className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-left text-[13px] font-medium text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)]"
                            >
                              <span className="flex items-center gap-2">
                                <Network className="h-4 w-4 shrink-0 text-[var(--cgpt-text-secondary)]" />
                                <span>Ports</span>
                              </span>
                              {activeForwardCount > 0 && (
                                <span className="rounded-full bg-[var(--cgpt-surface)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--cgpt-text-secondary)]">
                                  {activeForwardCount}
                                </span>
                              )}
                            </button>
                          )}

                          {proj && (
                            <button
                              type="button"
                              onClick={() => {
                                setMobileHeaderMenuOpen(false);
                                setActiveProjectId(proj.id);
                                setMainTab('project');
                              }}
                              className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-[13px] font-medium text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)]"
                            >
                              <Folder className="h-4 w-4 shrink-0 text-[var(--cgpt-text-secondary)]" />
                              <span className="truncate">{proj.name}</span>
                            </button>
                          )}

                          {containerIsActive && (
                            <button
                              type="button"
                              onClick={() => {
                                setMobileHeaderMenuOpen(false);
                                setPendingEndChat(true);
                              }}
                              className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-[13px] font-medium text-rose-400 transition hover:bg-rose-500/10"
                            >
                              <Power className="h-4 w-4 shrink-0" />
                              <span>End chat container</span>
                            </button>
                          )}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                );
              })()}
            </div>

            {/* Desktop inline header actions */}
            <div className="hidden items-center gap-1 sm:flex">
              {activeId && chatSharingEnabled && (
                <motion.button
                  type="button"
                  initial={{ opacity: 0, scale: 0.94 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                  onClick={() => setShareConvId(activeId)}
                  title={
                    activeConversation?.shareMode === 'public'
                      ? 'Shared with anyone with link'
                      : activeConversation?.shareMode === 'registered'
                        ? 'Shared with registered users only'
                        : 'Share chat'
                  }
                  className={`inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-[12.5px] font-medium transition ${
                    activeConversation?.shareMode
                      ? 'bg-sky-500/10 text-sky-500 hover:bg-sky-500/15 dark:text-sky-400'
                      : 'text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]'
                  }`}
                >
                  <Share2 className="h-3.5 w-3.5 shrink-0" />
                  <span>Share</span>
                </motion.button>
              )}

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
                      onClick={() => {
                        if (browserPanelOpen) {
                          setBrowserPanelOpen(false);
                          setActiveArtifactId((cur) => cur ?? artifacts[0]?.id ?? null);
                        } else {
                          setActiveArtifactId((cur) => (cur ? null : artifacts[0]?.id ?? null));
                        }
                      }}
                      className={`inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-[12.5px] font-medium transition ${
                        activeArtifact && !browserPanelOpen
                          ? 'bg-[var(--cgpt-surface)] text-[var(--cgpt-text)]'
                          : 'text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]'
                      }`}
                    >
                      <Sparkles className="h-3.5 w-3.5 shrink-0" />
                      <span>Artifacts ({artifacts.length})</span>
                    </button>
                  </motion.div>
                )}

                {browserEnabledByAdmin && activeId && mainTab === 'chat' && (
                  <motion.div
                    key="header-browser-btn"
                    initial={{ width: 0, opacity: 0, scale: 0.92 }}
                    animate={{ width: 'auto', opacity: 1, scale: 1 }}
                    exit={{ width: 0, opacity: 0, scale: 0.92 }}
                    transition={{ type: 'spring', stiffness: 400, damping: 34 }}
                    className="overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (browserPanelOpen) {
                          setBrowserPanelOpen(false);
                          setActiveArtifactId(null);
                        } else {
                          setBrowserPanelOpen(true);
                        }
                      }}
                      className={`inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-[12.5px] font-medium transition ${
                        browserPanelOpen
                          ? 'bg-[var(--cgpt-surface)] text-[var(--cgpt-text)]'
                          : 'text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]'
                      }`}
                      title="Browser"
                    >
                      <Globe className="h-3.5 w-3.5 shrink-0" />
                      <span>Browser</span>
                      {browserState?.status === 'running' && (
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            browserState.agentActive ? 'animate-pulse bg-sky-400' : 'bg-emerald-500'
                          }`}
                        />
                      )}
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
                      <span>Workspace</span>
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
                      <span>End chat</span>
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>
        </header>

        {/* Live Connection Lost / Offline Banner */}
        <AnimatePresence initial={false}>
          {wsConnectionState !== 'connected' && (
            <motion.div
              key="ws-connection-banner"
              initial={{ height: 0, opacity: 0, y: -6 }}
              animate={{ height: 'auto', opacity: 1, y: 0 }}
              exit={{ height: 0, opacity: 0, y: -6 }}
              transition={{ type: 'spring', stiffness: 360, damping: 32 }}
              className="shrink-0 overflow-hidden"
            >
              <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-3 pb-2 pt-1.5 sm:px-4">
                <div className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-popover)] px-3 py-1.5 text-xs text-[var(--cgpt-text)]">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      wsConnectionState === 'offline' ? 'bg-rose-500' : 'animate-pulse bg-amber-400'
                    }`}
                  />
                  <span className="truncate">
                    {wsConnectionState === 'offline'
                      ? 'Offline — waiting for network connection. Chats will sync automatically.'
                      : 'Connection lost — reconnecting and syncing chats…'}
                  </span>
                  <button
                    type="button"
                    onClick={() => wsRetryNowRef.current?.()}
                    className="ml-auto inline-flex h-7 shrink-0 items-center justify-center rounded-md border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 text-[11.5px] font-medium leading-none text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)]"
                  >
                    Retry
                  </button>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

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
            layout
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ type: 'spring', stiffness: 360, damping: 32, mass: 0.9 }}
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
            layout
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ type: 'spring', stiffness: 360, damping: 32, mass: 0.9 }}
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
          layout
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={{ type: 'spring', stiffness: 360, damping: 32, mass: 0.9 }}
          className="flex min-h-0 flex-1 overflow-hidden"
        >
          {/* Single persistent flex column so the composer smoothly slides UP from bottom to center on New Chat */}
          <div className="relative flex min-w-0 flex-1 flex-col">
            {/* Empty-state heading and starter chips live in a non-scrolling overlay anchored to the
                composer's centred position, so their exit never shifts the message list or scroll. */}
            <AnimatePresence initial={false}>
              {isEmpty && (
                <motion.div
                  key="empty-state"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0, transition: { duration: 0.16, ease: 'easeOut' } }}
                  transition={{ duration: 0.18, ease: 'easeOut' }}
                  className="pointer-events-none absolute inset-0 z-10 flex flex-col"
                >
                  {/* These flex regions mirror the column's upper area and empty footer exactly:
                      min-h-0 + only-padding base sizes keep the heading above and chips below
                      the measured composer box, wherever it sits. */}
                  <div className="relative min-h-0 flex-1 pb-4 pt-3 sm:pb-6 sm:pt-4">
                    <div className="absolute inset-x-0 bottom-0 px-3 pb-5 sm:px-4 sm:pb-7">
                      <h1 className="mx-auto w-full max-w-[48rem] text-center text-[24px] font-semibold tracking-tight text-[var(--cgpt-text)] sm:text-[32px]">
                        What can I help with?
                      </h1>
                    </div>
                  </div>
                  <div aria-hidden style={{ height: composerHeight }} className="shrink-0" />
                  <div className="min-h-0 flex-1 px-3 pb-[max(2.5rem,env(safe-area-inset-bottom))] sm:px-4 sm:pb-16">
                    <div className="flex justify-center pt-4">
                      <div
                        className={`flex max-w-[48rem] flex-wrap items-center justify-center gap-1.5 sm:gap-2 ${
                          isEmpty ? 'pointer-events-auto' : 'pointer-events-none'
                        }`}
                      >
                        {STARTER_CHIPS.map((chip) => {
                          const Icon = chip.icon;
                          return (
                            <button
                              key={chip.label}
                              type="button"
                              disabled={isSendingPrompt}
                              onClick={() => void sendPrompt(chip.prompt)}
                              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--cgpt-border)] bg-transparent px-3 text-[12.5px] text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)] disabled:cursor-not-allowed disabled:opacity-50 sm:h-9 sm:gap-2 sm:px-3.5 sm:text-[13px]"
                            >
                              <Icon className="h-3.5 w-3.5 shrink-0" />
                              <span>{chip.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
            <div
              ref={messagesScrollRef}
              tabIndex={-1}
              onScroll={handleMessagesScroll}
              onWheel={(e) => {
                if (e.deltaY < 0) {
                  unstickAutoScroll();
                }
              }}
              onTouchStart={(e) => {
                if (e.touches.length === 1) {
                  const touch = e.touches[0];
                  touchStartYRef.current = touch.clientY;
                  const target = e.target as HTMLElement | null;
                  const interactive = Boolean(
                    target?.closest('button, a, input, textarea, select, [contenteditable="true"]')
                  );
                  if (
                    mainTab === 'chat' &&
                    !activeId &&
                    isEmpty &&
                    !interactive &&
                    (messagesScrollRef.current?.scrollTop ?? 0) <= 0
                  ) {
                    newChatPullRef.current = {
                      startX: touch.clientX,
                      startY: touch.clientY,
                      triggered: false,
                    };
                  } else {
                    newChatPullRef.current = null;
                  }
                }
              }}
              onTouchMove={(e) => {
                if (e.touches.length === 1 && touchStartYRef.current !== null) {
                  const touch = e.touches[0];
                  // Finger moving down means user is scrolling UP toward earlier messages.
                  if (touch.clientY - touchStartYRef.current > 4) {
                    unstickAutoScroll();
                  }
                  const pull = newChatPullRef.current;
                  if (pull && !pull.triggered && mainTab === 'chat' && !activeId && isEmpty) {
                    const dy = touch.clientY - pull.startY;
                    const dx = touch.clientX - pull.startX;
                    if (dy >= 64 && Math.abs(dy) > Math.abs(dx) * 1.2) {
                      pull.triggered = true;
                      setModelPickerOpenRequest((n) => n + 1);
                    }
                  }
                }
              }}
              onTouchEnd={() => {
                touchStartYRef.current = null;
                newChatPullRef.current = null;
              }}
              onTouchCancel={() => {
                touchStartYRef.current = null;
                newChatPullRef.current = null;
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowUp' || e.key === 'PageUp' || e.key === 'Home') {
                  unstickAutoScroll();
                }
              }}
              className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-4 pt-3 outline-none sm:px-4 sm:pb-6 sm:pt-4"
            >
              <AnimatePresence initial={false}>
                {!isEmpty && messagesReady ? (
                  <motion.div
                    key="messages-list"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.16 }}
                    className="mx-auto max-w-[48rem] space-y-5 pb-2 sm:space-y-6 sm:pb-4"
                  >
                    {messages.map((msg) => (
                      <MessageItem
                        key={msg.id}
                        message={msg}
                        animateIn={!historicalMessageIdsRef.current.has(msg.id)}
                        modelIcon={modelMap.get(msg.modelEntryId ?? selectedModelId)?.iconKey}
                        artifacts={artifacts}
                        activeArtifactId={activeArtifactId}
                        tasksEnabled={tasksEnabled}
                        ttsEnabled={ttsEnabled}
                        fileUploadsEnabled={fileUploadsEnabled}
                        isStreamingConversation={isStreaming}
                        isSpeaking={speakingMessageId === msg.id}
                        isSpeakLoading={loadingSpeakMessageId === msg.id}
                        onToggleSpeak={
                          msg.role === 'assistant'
                            ? (text) => handleToggleSpeak(msg.id, text)
                            : undefined
                        }
                        onOpenArtifact={(art) => {
                          setBrowserPanelOpen(false);
                          setActiveArtifactId(art.id);
                        }}
                        onOpenWorkspaceFile={
                          workspaceExplorerEnabled ? handleOpenWorkspaceFile : undefined
                        }
                        onCopy={(text) => copyToClipboard(text)}
                        onRegenerate={
                          msg.role === 'assistant' ? () => handleRegenerate(msg) : undefined
                        }
                        onEditUserMessage={
                          msg.role === 'user'
                            ? (newText, nextAttachments) =>
                                void handleEditUserMessage(msg, newText, nextAttachments)
                            : undefined
                        }
                        editRequestToken={
                          editRequest?.messageId === msg.id ? editRequest.token : undefined
                        }
                        onSwitchMessageVersion={
                          msg.role === 'user'
                            ? (targetId) => void handleSwitchMessageVersion(targetId)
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
                ) : null}
              </AnimatePresence>
            </div>

            {/* z-[15] lifts the composer's transform stacking context above the empty-state
                overlay (z-10) so bottom-full popups aren't trapped beneath it, while staying
                below the header (z-20) so header dropdowns render on top. */}
            <motion.div
              ref={setComposerWrapperEl}
              layout="position"
              transition={{ type: 'spring', stiffness: 380, damping: 36, mass: 0.9 }}
              style={{ willChange: 'transform' }}
              className="relative z-[15] shrink-0 bg-[var(--cgpt-bg)] px-3 pt-1 sm:px-4"
            >
              <AnimatePresence>
                {!isEmpty && showScrollToBottom && (
                  <motion.button
                    type="button"
                    initial={{ opacity: 0, y: 6, scale: 0.9 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 6, scale: 0.9 }}
                    transition={{ type: 'spring', stiffness: 450, damping: 32 }}
                    onClick={() => scrollMessagesToBottom(true)}
                    aria-label="Scroll to bottom"
                    title="Scroll to latest message"
                    className="absolute -top-11 left-1/2 z-20 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-popover)] text-[var(--cgpt-text)] shadow-lg shadow-black/15 transition hover:bg-[var(--cgpt-surface-hover)]"
                  >
                    <ArrowDown className="h-4 w-4" />
                  </motion.button>
                )}
              </AnimatePresence>
              <AnimatePresence initial={false}>
                {liveCallState && (
                  <LiveCallBanner
                    state={liveCallState}
                    videoStream={liveClientRef.current?.getVideoStream() ?? null}
                    onToggleMute={() => {
                      if (liveClientRef.current) {
                        liveClientRef.current.setMuted(!liveCallState.muted);
                      }
                    }}
                    onToggleCamera={() => {
                      if (liveClientRef.current) {
                        void liveClientRef.current.setCameraEnabled(!liveCallState.cameraEnabled);
                      }
                    }}
                    onSwitchCamera={() => {
                      if (liveClientRef.current) {
                        void liveClientRef.current.switchCamera();
                      }
                    }}
                    onInterrupt={() => liveClientRef.current?.interrupt()}
                    onClearTranscript={() => liveClientRef.current?.clearTranscriptHistory()}
                    onHangUp={stopLiveCall}
                  />
                )}
              </AnimatePresence>
              {composerElement}
            </motion.div>

            <div
              className={
                isEmpty
                  ? 'relative flex-1 px-3 pb-[max(2.5rem,env(safe-area-inset-bottom))] sm:px-4 sm:pb-16'
                  : 'relative shrink-0 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-1 sm:px-4 sm:pb-3 sm:pt-2'
              }
            >
              <AnimatePresence initial={false}>
                {!isEmpty && (
                  <motion.p
                    key="chat-disclaimer"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0, transition: { duration: 0.08 } }}
                    transition={{ duration: 0.16, ease: 'easeOut' }}
                    className="hidden text-center text-[11.5px] text-[var(--cgpt-text-muted)] sm:block"
                  >
                    Each chat runs in an isolated container with persistent workspace storage.
                  </motion.p>
                )}
              </AnimatePresence>
            </div>
          </div>

          <AnimatePresence initial={false}>
            {(() => {
              const showBrowser = browserEnabledByAdmin && Boolean(activeId) && browserPanelOpen;
              const showArtifact = artifactsEnabled && Boolean(activeArtifact) && !showBrowser;
              if (!showBrowser && !showArtifact) return null;
              const activeRightTab: RightPanelTab = showBrowser ? 'browser' : 'artifacts';
              const closeRightPanel = () => {
                setBrowserPanelOpen(false);
                setActiveArtifactId(null);
              };

              return (
                <RightPanelDock key="right-panel-dock" activeTab={activeRightTab}>
                  {({ isAnimating, draggingWidth }) => (
                    <AnimatePresence mode="wait" initial={false}>
                      {activeRightTab === 'artifacts' && activeArtifact ? (
                        <motion.div
                          key="right-panel-artifacts"
                          initial={{ opacity: 0 }}
                          animate={{ opacity: 1 }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.12 }}
                          className="flex min-h-0 flex-1 flex-col overflow-hidden"
                        >
                          <ArtifactViewer
                            artifact={activeArtifact}
                            artifacts={artifacts}
                            onSelectArtifact={(art) => setActiveArtifactId(art.id)}
                            onRefreshArtifact={handleRefreshArtifact}
                            onOpenInWorkspace={(filePath) => handleOpenWorkspaceFile(filePath)}
                            onClose={closeRightPanel}
                            embedded
                            disablePointerEvents={isAnimating || draggingWidth}
                          />
                        </motion.div>
                      ) : activeId ? (
                        <motion.div
                          key="right-panel-browser"
                          initial={{ opacity: 0 }}
                          animate={{ opacity: 1 }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.12 }}
                          className="flex min-h-0 flex-1 flex-col overflow-hidden"
                        >
                          <BrowserViewer
                            conversationId={activeId}
                            state={
                              browserState ?? {
                                conversationId: activeId,
                                status: 'stopped',
                                containerName: null,
                                url: '',
                                title: '',
                                agentActive: false,
                                currentTool: null,
                                startedAt: null,
                                lastActiveAt: null,
                                idleTimeoutMinutes: 15,
                                error: null,
                              }
                            }
                            onStart={async () => {
                              const res = await startBrowserSession(activeId);
                              setBrowserState(res.state);
                            }}
                            onStop={async () => {
                              const res = await stopBrowserSession(activeId);
                              setBrowserState(res.state);
                            }}
                            onClose={closeRightPanel}
                            embedded
                          />
                        </motion.div>
                      ) : null}
                    </AnimatePresence>
                  )}
                </RightPanelDock>
              );
            })()}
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
        shortcutsFocusToken={shortcutsFocusToken}
        user={user}
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
        permissionPolicy={defaultPermissionPolicy ?? permissionPolicy}
        onChangePermissionPolicy={handleChangeDefaultPermissionPolicy}
        defaultModelId={defaultModelId}
        onChangeDefaultModelId={handleChangeDefaultModelId}
        notificationsEnabledByAdmin={notificationsEnabledByAdmin}
        notificationsEnabled={notificationsEnabled}
        notificationEvents={notificationEvents}
        onChangeNotificationEvents={(next) => {
          setNotificationEvents(next);
          if (user?.id) saveNotificationEvents(user.id, next);
        }}
        onChangeNotificationsEnabled={(next) => {
          setNotificationsEnabled(next);
          if (user?.id) {
            try {
              window.localStorage.setItem(`ensemble.notifications.${user.id}`, next ? '1' : '0');
            } catch {
              // ignore storage errors
            }
          }
        }}
        notificationSoundEnabled={notificationSoundEnabled}
        onChangeNotificationSoundEnabled={(next) => {
          setNotificationSoundEnabled(next);
          if (user?.id) {
            try {
              window.localStorage.setItem(
                `ensemble.notificationSound.${user.id}`,
                next ? '1' : '0'
              );
            } catch {
              // ignore storage errors
            }
          }
        }}
        markdownAutoFormatEnabled={markdownAutoFormatEnabled}
        onChangeMarkdownAutoFormatEnabled={(next) => {
          setMarkdownAutoFormatEnabled(next);
          if (user?.id) {
            try {
              window.localStorage.setItem(
                `ensemble.markdownAutoFormat.${user.id}`,
                next ? '1' : '0'
              );
            } catch {
              // ignore storage errors
            }
          }
        }}
        onModelsUpdated={refreshModels}
        onPromptsUpdated={refreshPrompts}
        onSkillsUpdated={refreshSkills}
        onMcpUpdated={refreshMcpServers}
        onConversationShareChanged={(updated) => {
          setConversations((prev) =>
            prev.map((c) => (c.id === updated.id ? updated : c))
          );
        }}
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

      <ShareDialog
        open={Boolean(shareConversation)}
        conversation={shareConversation}
        allowPublicSharing={allowPublicChatSharing}
        onClose={() => setShareConvId(null)}
        onUpdated={(updated) => {
          setConversations((prev) =>
            prev.map((c) => (c.id === updated.id ? updated : c))
          );
        }}
      />

      <ConfirmDialog
        open={pendingEndChat}
        title="End active chat container?"
        description="Stop this chat container? Workspace files and history are preserved."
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
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--cgpt-border)] px-2.5 text-[11px] font-medium hover:bg-[var(--cgpt-surface)]"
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
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--cgpt-text)] px-3 text-[11px] font-semibold text-[var(--cgpt-bg)] hover:opacity-90"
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
