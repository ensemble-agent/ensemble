import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AnimatePresence, animate, motion, useMotionValue } from 'framer-motion';
import {
  Activity,
  AlertCircle,
  Brain,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Database,
  File as FileIcon,
  FileCode2,
  FileText,
  Film,
  Loader2,
  Paperclip,
  Pause,
  Pencil,
  Play,
  RotateCcw,
  ShieldAlert,
  Square,
  Terminal,
  Volume2,
  VolumeX,
  Workflow,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import type {
  ArtifactItem,
  ChatAttachment,
  ChatMessage,
  ModelIconKey,
  PermissionRequestItem,
  ToolCallItem,
} from '../../shared/types';
import { buildChatTimeline } from '../../shared/chat-timeline';
import { extractSpeakableMessageText } from '../../shared/speech-text';
import { useImageLightbox } from './ImageLightbox';
import {
  getSpeechPlaybackState,
  seekSpeechAudio,
  setSpeechPlaybackRate,
  subscribeSpeechPlayback,
  togglePauseSpeaking,
} from '../lib/tts';
import { parseWorkspaceLinkHref } from '../lib/workspaceLinks';
import { uploadConversationAttachment } from '../lib/api';
import { extractClipboardFiles } from '../lib/clipboard';
import { computeEditTextareaMetrics } from './messageEdit';
import { artifactIcon } from './ArtifactViewer';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ModelIcon } from './ModelIcon';
import { TaskProgressCard } from './TaskProgressCard';

interface MessageItemProps {
  message: ChatMessage;
  modelIcon?: ModelIconKey;
  artifacts?: ArtifactItem[];
  activeArtifactId?: string | null;
  tasksEnabled?: boolean;
  ttsEnabled?: boolean;
  fileUploadsEnabled?: boolean;
  isStreamingConversation?: boolean;
  isSpeaking?: boolean;
  isSpeakLoading?: boolean;
  onToggleSpeak?: (text: string) => void;
  onOpenArtifact?: (artifact: ArtifactItem) => void;
  onOpenWorkspaceFile?: (path: string, line?: number) => void;
  onCopy: (text: string) => Promise<boolean> | boolean | void;
  onRegenerate?: () => void;
  onEditUserMessage?: (newText: string, attachments: ChatAttachment[]) => void;
  onSwitchMessageVersion?: (targetMessageId: string) => void;
  onResolvePermission?: (requestId: string, optionId?: string, cancelled?: boolean) => void;
  /** Increment to programmatically open inline editing on a user message. */
  editRequestToken?: number;
  /** Animate the message in. False for history loaded on conversation open. */
  animateIn?: boolean;
}

function ArtifactCard({
  artifact,
  isActive,
  onOpen,
}: {
  artifact: ArtifactItem;
  isActive: boolean;
  onOpen: () => void;
}) {
  const Icon = artifactIcon(artifact.type);
  return (
    <motion.button
      type="button"
      whileTap={{ scale: 0.99 }}
      onClick={onOpen}
      className={`group flex w-full max-w-md items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-left transition ${
        isActive
          ? 'border-[var(--cgpt-text)]/40 bg-[var(--cgpt-surface)] shadow-sm'
          : 'border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/55 hover:border-[var(--cgpt-text)]/25 hover:bg-[var(--cgpt-surface)]'
      }`}
    >
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text)]">
          <Icon className="h-4.5 w-4.5" />
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="truncate text-[13.5px] font-semibold text-[var(--cgpt-text)]">
              {artifact.title}
            </span>
            <span className="shrink-0 rounded-full border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--cgpt-text-secondary)]">
              v{artifact.version}
            </span>
          </div>
          <div className="truncate font-mono text-[11px] text-[var(--cgpt-text-muted)]">
            {artifact.filePath}
          </div>
        </div>
      </div>
      <span className="shrink-0 rounded-full border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--cgpt-text-secondary)] transition group-hover:text-[var(--cgpt-text)]">
        {isActive ? 'Viewing' : 'Open'}
      </span>
    </motion.button>
  );
}

function extractRawOutputSummary(rawOutput: unknown): {
  exitCode: number | null;
  displayText: string | null;
} {
  if (rawOutput === undefined || rawOutput === null) {
    return { exitCode: null, displayText: null };
  }
  if (typeof rawOutput === 'string') {
    return { exitCode: null, displayText: rawOutput };
  }
  if (typeof rawOutput !== 'object' || Array.isArray(rawOutput)) {
    return { exitCode: null, displayText: JSON.stringify(rawOutput, null, 2) };
  }
  const obj = rawOutput as Record<string, unknown>;
  const rawExit = obj.exit_code ?? obj.exitCode;
  const exitCode = typeof rawExit === 'number' && Number.isFinite(rawExit) ? rawExit : null;

  const textField = [
    obj.formatted_output,
    obj.aggregated_output,
    obj.stdout,
    obj.output,
    obj.text,
    obj.resultString,
    obj.mcp_tool_output,
    obj.result,
    obj.preview,
    obj.error,
  ].find((v) => typeof v === 'string' && v.length > 0) as string | undefined;

  if (!textField && Array.isArray(obj.content)) {
    const mcpTexts = obj.content
      .map((item) => {
        if (!item || typeof item !== 'object') return null;
        const b = item as Record<string, unknown>;
        if (typeof b.text === 'string' && b.text.length > 0) return b.text;
        if (b.resource && typeof b.resource === 'object') {
          const r = b.resource as Record<string, unknown>;
          if (typeof r.text === 'string' && r.text.length > 0) return r.text;
        }
        return null;
      })
      .filter((v): v is string => Boolean(v));
    if (mcpTexts.length > 0) {
      return { exitCode, displayText: mcpTexts.join('\n') };
    }
  }

  const stderrField = typeof obj.stderr === 'string' && obj.stderr.length > 0 ? obj.stderr : null;

  const remainingKeys = Object.keys(obj).filter(
    (k) =>
      k !== 'exit_code' &&
      k !== 'exitCode' &&
      k !== 'formatted_output' &&
      k !== 'aggregated_output' &&
      k !== 'stdout' &&
      k !== 'stderr' &&
      k !== 'output' &&
      k !== 'text' &&
      k !== 'resultString' &&
      k !== 'mcp_tool_output' &&
      k !== 'result' &&
      k !== 'preview' &&
      k !== 'error'
  );

  if (textField || stderrField) {
    const combined = [textField, stderrField ? `stderr:\n${stderrField}` : null]
      .filter(Boolean)
      .join('\n');
    return { exitCode, displayText: combined };
  }

  if (exitCode !== null && remainingKeys.length === 0) {
    return { exitCode, displayText: null };
  }

  return { exitCode, displayText: JSON.stringify(rawOutput, null, 2) };
}

type PermissionOutcome = 'Accepted' | 'Declined' | 'Cancelled';

function permissionOutcome(perm: PermissionRequestItem): PermissionOutcome {
  if (perm.status === 'cancelled') return 'Cancelled';
  const chosen = perm.options.find((o) => o.optionId === perm.selectedOptionId);
  return chosen?.kind.startsWith('reject') ? 'Declined' : 'Accepted';
}

type TimelineToolCall = ToolCallItem & { permissionOutcome?: PermissionOutcome };

function ToolCallRow({
  tool,
  onOpenWorkspaceFile,
}: {
  tool: TimelineToolCall;
  onOpenWorkspaceFile?: (path: string, line?: number) => void;
}) {
  const { openImage } = useImageLightbox();
  const [expanded, setExpanded] = useState(false);
  const contentParts = tool.content ?? [];
  const hasContent = contentParts.length > 0;
  const { exitCode, displayText: rawOutputText } = extractRawOutputSummary(tool.rawOutput);
  const duplicateRawOutput =
    hasContent &&
    Boolean(rawOutputText) &&
    contentParts.some((p) => p.type === 'text' && p.text?.trim() === rawOutputText?.trim());

  return (
    <div className="overflow-hidden rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/55">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="flex h-10 w-full items-center justify-between gap-3 px-3.5 text-left text-[13px] transition hover:bg-[var(--cgpt-surface-hover)]/50"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="text-[var(--cgpt-text-secondary)]">
            {tool.kind === 'read' ? (
              <FileText className="h-4 w-4" />
            ) : tool.kind === 'execute' ? (
              <Terminal className="h-4 w-4" />
            ) : (
              <Wrench className="h-4 w-4" />
            )}
          </span>
          <span className="truncate font-medium text-[var(--cgpt-text)]">{tool.title}</span>
          {tool.name && (
            <span className="hidden truncate font-mono text-[11px] text-[var(--cgpt-text-muted)] sm:inline">
              {tool.name}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {tool.permissionOutcome && (
            <span
              className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                tool.permissionOutcome === 'Accepted'
                  ? 'bg-emerald-500/10 text-emerald-500'
                  : 'bg-rose-500/15 text-rose-400'
              }`}
            >
              {tool.permissionOutcome}
            </span>
          )}
          {exitCode !== null && (
            <span
              className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] ${
                exitCode === 0
                  ? 'bg-emerald-500/10 text-emerald-500'
                  : 'bg-rose-500/15 text-rose-400'
              }`}
            >
              exit {exitCode}
            </span>
          )}
          {tool.status === 'completed' ? (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
          ) : tool.status === 'failed' ? (
            <XCircle className="h-3.5 w-3.5 text-rose-500" />
          ) : (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--cgpt-text-secondary)]" />
          )}
          <ChevronRight
            className={`h-3.5 w-3.5 text-[var(--cgpt-text-muted)] transition-transform duration-200 ${
              expanded ? 'rotate-90' : ''
            }`}
          />
        </div>
      </button>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 420, damping: 36 }}
            className="overflow-hidden border-t border-[var(--cgpt-border)]"
          >
            <div className="space-y-2 p-3 font-mono text-[11.5px]">
              {tool.locations && tool.locations.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {tool.locations.map((loc, idx) => {
                    const parsed = onOpenWorkspaceFile ? parseWorkspaceLinkHref(loc.path) : null;
                    if (parsed && onOpenWorkspaceFile) {
                      return (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => onOpenWorkspaceFile(parsed.path, loc.line ?? parsed.line)}
                          className="rounded-md bg-[var(--cgpt-bg)] px-2 py-0.5 text-[11px] text-[var(--cgpt-text-secondary)] underline decoration-[var(--cgpt-border)] underline-offset-2 hover:text-[var(--cgpt-text)]"
                        >
                          {loc.path}
                          {loc.line ? `:${loc.line}` : ''}
                        </button>
                      );
                    }
                    return (
                      <span
                        key={idx}
                        className="rounded-md bg-[var(--cgpt-bg)] px-2 py-0.5 text-[11px] text-[var(--cgpt-text-secondary)]"
                      >
                        {loc.path}
                        {loc.line ? `:${loc.line}` : ''}
                      </span>
                    );
                  })}
                </div>
              )}
              {tool.rawInput !== undefined && (
                <div>
                  <div className="mb-1 text-[10px] font-sans font-semibold uppercase tracking-wider text-[var(--cgpt-text-muted)]">
                    Input
                  </div>
                  <pre className="max-h-40 overflow-auto rounded-lg bg-[var(--cgpt-code-bg)] p-2.5 text-[var(--cgpt-text-secondary)]">
                    {typeof tool.rawInput === 'string'
                      ? tool.rawInput
                      : JSON.stringify(tool.rawInput, null, 2)}
                  </pre>
                </div>
              )}
              {hasContent && (
                <div className="space-y-2">
                  <div className="text-[10px] font-sans font-semibold uppercase tracking-wider text-[var(--cgpt-text-muted)]">
                    Output
                  </div>
                  {contentParts.map((part, idx) => {
                    if (part.type === 'diff') {
                      return (
                        <div
                          key={idx}
                          className="overflow-hidden rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-code-bg)]"
                        >
                          <div className="border-b border-[var(--cgpt-border)] px-2.5 py-1 text-[10.5px] text-[var(--cgpt-text-secondary)]">
                            {part.path}
                          </div>
                          <pre className="max-h-52 overflow-auto p-2.5 text-[11px] leading-relaxed">
                            {part.oldText ? (
                              <span className="block text-rose-400">
                                {part.oldText
                                  .split('\n')
                                  .map((l) => `- ${l}`)
                                  .join('\n')}
                              </span>
                            ) : null}
                            {part.newText ? (
                              <span className="block text-emerald-400">
                                {part.newText
                                  .split('\n')
                                  .map((l) => `+ ${l}`)
                                  .join('\n')}
                              </span>
                            ) : null}
                          </pre>
                        </div>
                      );
                    }
                    if (part.type === 'image' && part.text) {
                      return (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => openImage({ src: part.text!, alt: tool.title })}
                          title="Click to zoom image"
                          className="block cursor-zoom-in rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cgpt-text-muted)]"
                        >
                          <img
                            src={part.text}
                            alt={tool.title}
                            className="max-h-56 rounded-lg border border-[var(--cgpt-border)] object-contain transition hover:border-[var(--cgpt-text-muted)]"
                          />
                        </button>
                      );
                    }
                    if (part.text) {
                      return (
                        <pre
                          key={idx}
                          className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--cgpt-code-bg)] p-2.5 text-[var(--cgpt-text-secondary)]"
                        >
                          {part.text}
                        </pre>
                      );
                    }
                    return null;
                  })}
                </div>
              )}
              {rawOutputText && !duplicateRawOutput && (
                <div>
                  {!hasContent && (
                    <div className="mb-1 text-[10px] font-sans font-semibold uppercase tracking-wider text-[var(--cgpt-text-muted)]">
                      Output
                    </div>
                  )}
                  <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--cgpt-code-bg)] p-2.5 text-[var(--cgpt-text-secondary)]">
                    {rawOutputText}
                  </pre>
                </div>
              )}
              {!hasContent && !rawOutputText && exitCode !== null && (
                <div className="rounded-lg bg-[var(--cgpt-code-bg)] px-2.5 py-2 text-[11px] text-[var(--cgpt-text-muted)]">
                  Completed with exit code {exitCode} (no output produced).
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function PermissionCard({
  perm,
  onResolve,
}: {
  perm: PermissionRequestItem;
  onResolve?: (requestId: string, optionId?: string, cancelled?: boolean) => void;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 6, scale: 0.99 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: 'spring', stiffness: 420, damping: 34 }}
      className="rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)] p-4"
    >
      <div className="flex items-start gap-3">
        <ShieldAlert className="mt-0.5 h-4.5 w-4.5 shrink-0 text-[var(--cgpt-text)]" />
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-semibold text-[var(--cgpt-text)]">
            {perm.toolCall.title || perm.toolCall.name || 'Permission Request'}
          </div>
          <div className="mt-0.5 text-[12.5px] text-[var(--cgpt-text-secondary)]">
            This ACP harness needs your approval before running this action.
          </div>

          {perm.toolCall.rawInput !== undefined && (
            <pre className="mt-2.5 max-h-28 overflow-auto rounded-xl bg-[var(--cgpt-code-bg)] p-2.5 font-mono text-[11.5px] text-[var(--cgpt-text-secondary)]">
              {JSON.stringify(perm.toolCall.rawInput, null, 2)}
            </pre>
          )}

          {onResolve && (
            <div className="mt-3 flex flex-wrap gap-2">
              {perm.options.map((opt) => {
                const isReject = opt.kind.startsWith('reject');
                return (
                  <button
                    key={opt.optionId}
                    type="button"
                    onClick={() => onResolve(perm.requestId, opt.optionId, false)}
                    className={`rounded-full px-4 py-1.5 text-[12.5px] font-medium transition ${
                      isReject
                        ? 'border border-[var(--cgpt-border)] bg-transparent text-[var(--cgpt-text)] hover:bg-[var(--cgpt-surface-hover)]'
                        : 'bg-[var(--cgpt-text)] text-[var(--cgpt-bg)] hover:opacity-85'
                    }`}
                  >
                    {opt.name}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => onResolve(perm.requestId, undefined, true)}
                className="rounded-full px-3 py-1.5 text-[12.5px] text-[var(--cgpt-text-muted)] transition hover:text-[var(--cgpt-text)]"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>
    </motion.div>
  );
}

type WorkSectionEntry =
  | {
      type: 'thought';
      id: string;
      text: string;
      isStreaming: boolean;
    }
  | {
      type: 'tool_call';
      id: string;
      tool: ToolCallItem;
    };

function ThoughtWorkRow({ text, isStreaming }: { text: string; isStreaming: boolean }) {
  const [expanded, setExpanded] = useState(false);
  if (!text.trim()) return null;

  return (
    <div className="overflow-hidden rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/55">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="flex h-10 w-full items-center justify-between gap-3 px-3.5 text-left text-[13px] transition hover:bg-[var(--cgpt-surface-hover)]/50"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="text-[var(--cgpt-text-secondary)]">
            <Brain className="h-4 w-4" />
          </span>
          <span
            className={`truncate font-medium text-[var(--cgpt-text)] ${
              isStreaming ? 'thinking-shimmer' : ''
            }`}
          >
            {isStreaming ? 'Thinking' : 'Reasoning'}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {isStreaming && (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--cgpt-text-secondary)]" />
          )}
          <ChevronRight
            className={`h-3.5 w-3.5 text-[var(--cgpt-text-muted)] transition-transform duration-200 ${
              expanded ? 'rotate-90' : ''
            }`}
          />
        </div>
      </button>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 420, damping: 36 }}
            className="overflow-hidden border-t border-[var(--cgpt-border)]"
          >
            <div className="max-h-72 overflow-auto break-words [overflow-wrap:anywhere] whitespace-pre-wrap p-3 text-[13px] leading-relaxed text-[var(--cgpt-text-muted)]">
              {text}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function WorkSection({
  entries,
  isLive,
  onOpenWorkspaceFile,
}: {
  entries: WorkSectionEntry[];
  isLive: boolean;
  onOpenWorkspaceFile?: (path: string, line?: number) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [collapseSettled, setCollapseSettled] = useState(true);
  const [contentHeight, setContentHeight] = useState(
    () => entries.length * 42 + Math.max(0, entries.length - 1) * 6 + 12
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const wasExpandedRef = useRef(false);
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const prevExpandedRef = useRef(expanded);
  const prevContentHeightRef = useRef(contentHeight);
  const animationIdRef = useRef(0);
  const height = useMotionValue(Math.min(151, contentHeight + 1));

  useLayoutEffect(() => {
    if (expanded) {
      wasExpandedRef.current = true;
      return;
    }
    const el = scrollRef.current;
    if (!el) return;
    if (wasExpandedRef.current) {
      wasExpandedRef.current = false;
      stickToBottomRef.current = true;
    }
    if (stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  });

  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    const syncHeight = () => {
      const next = el.offsetHeight;
      setContentHeight((prev) => (Math.abs(prev - next) > 0.5 ? next : prev));
    };
    syncHeight();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(syncHeight);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const target = expanded ? contentHeight + 1 : Math.min(151, contentHeight + 1);
    const expandedChanged = prevExpandedRef.current !== expanded;
    const contentChanged = prevContentHeightRef.current !== contentHeight;
    prevExpandedRef.current = expanded;
    prevContentHeightRef.current = contentHeight;

    const runAnimation = (nextTarget: number) => {
      const animationId = ++animationIdRef.current;
      const controls = animate(height, nextTarget, {
        type: 'spring',
        stiffness: 420,
        damping: 36,
      });
      void controls.finished
        .then(() => {
          if (animationId !== animationIdRef.current) return;
          if (!expandedRef.current) setCollapseSettled(true);
        })
        .catch(() => {});
    };

    if (expandedChanged) {
      if (Math.abs(height.get() - target) < 0.5) {
        animationIdRef.current += 1;
        height.set(target);
        if (!expanded) setCollapseSettled(true);
        return;
      }
      runAnimation(target);
      return;
    }

    if (!contentChanged) return;
    if (expanded) {
      animationIdRef.current += 1;
      height.set(target);
    } else if (Math.abs(height.get() - target) > 0.5) {
      runAnimation(target);
    }
  }, [expanded, contentHeight, height]);

  const toggleExpanded = () => {
    setCollapseSettled(false);
    setExpanded((prev) => !prev);
  };

  return (
    <div className="min-w-0 max-w-full overflow-hidden rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/25">
      <button
        type="button"
        onClick={toggleExpanded}
        aria-expanded={expanded}
        title={expanded ? 'Collapse work' : 'Expand all work'}
        className="flex w-full min-w-0 items-center justify-between gap-3 px-3.5 py-2.5 text-left transition hover:bg-[var(--cgpt-surface-hover)]/40"
      >
        <div className="flex min-w-0 items-center gap-2">
          <Workflow className="h-4 w-4 shrink-0 text-[var(--cgpt-text-secondary)]" />
          <span
            className={`text-[13px] font-medium text-[var(--cgpt-text)] ${
              isLive ? 'thinking-shimmer' : ''
            }`}
          >
            Work
          </span>
          <span className="shrink-0 rounded-full border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--cgpt-text-secondary)]">
            {entries.length}
          </span>
          {entries.length > 3 && (
            <span className="hidden truncate text-[11.5px] text-[var(--cgpt-text-muted)] sm:inline">
              {expanded ? `All ${entries.length} steps` : `Latest 3 of ${entries.length}`}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {isLive && (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--cgpt-text-secondary)]" />
          )}
          <span className="hidden text-[11.5px] text-[var(--cgpt-text-muted)] sm:inline">
            {expanded ? 'Collapse' : 'Expand'}
          </span>
          <ChevronRight
            className={`h-3.5 w-3.5 text-[var(--cgpt-text-muted)] transition-transform duration-200 ${
              expanded ? 'rotate-90' : ''
            }`}
          />
        </div>
      </button>

      <motion.div
        style={{ height }}
        className="flex flex-col justify-end overflow-hidden border-t border-[var(--cgpt-border)]"
      >
        <div
          ref={scrollRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
            stickToBottomRef.current = distance <= 8;
          }}
          className={
            !expanded && collapseSettled
              ? 'max-h-[150px] overflow-y-auto overscroll-contain'
              : ''
          }
        >
          <div ref={contentRef} className="space-y-1.5 p-1.5">
            {entries.map((entry) =>
              entry.type === 'thought' ? (
                <ThoughtWorkRow
                  key={entry.id}
                  text={entry.text}
                  isStreaming={entry.isStreaming}
                />
              ) : (
                <ToolCallRow
                  key={entry.id}
                  tool={entry.tool}
                  onOpenWorkspaceFile={onOpenWorkspaceFile}
                />
              )
            )}
          </div>
        </div>
      </motion.div>
    </div>
  );
}

function formatAudioDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function InlineSpeechPlayerBar({
  isLoading,
  onStop,
}: {
  isLoading: boolean;
  onStop: () => void;
}) {
  const playback = useSyncExternalStore(subscribeSpeechPlayback, getSpeechPlaybackState);
  const [scrubTime, setScrubTime] = useState<number | null>(null);

  const effectiveTime = scrubTime ?? playback.currentTime;
  const duration = playback.duration > 0 ? playback.duration : 0;
  const progressPct =
    duration > 0 ? Math.min(100, Math.max(0, (effectiveTime / duration) * 100)) : 0;
  const speedPct = ((playback.playbackRate - 0.5) / 2.5) * 100;

  return (
    <motion.div
      initial={{ height: 0, opacity: 0, y: 4 }}
      animate={{ height: 'auto', opacity: 1, y: 0 }}
      exit={{ height: 0, opacity: 0 }}
      transition={{ type: 'spring', stiffness: 400, damping: 34 }}
      className="overflow-hidden"
    >
      <div
        data-no-swipe
        className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/80 px-3 py-2 text-xs text-[var(--cgpt-text)]"
      >
        <div className="flex min-w-0 flex-1 basis-full items-center gap-2 sm:basis-auto">
          {isLoading ? (
            <>
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-sky-400" />
              <span className="truncate text-[11.5px] font-medium text-[var(--cgpt-text-secondary)]">
                Synthesizing audio…
              </span>
              <div className="flex-1" />
            </>
          ) : playback.mode === 'openai' ? (
            <>
              <button
                type="button"
                onClick={togglePauseSpeaking}
                aria-label={playback.status === 'paused' ? 'Resume playback' : 'Pause playback'}
                title={playback.status === 'paused' ? 'Resume' : 'Pause'}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)]"
              >
                {playback.status === 'paused' ? (
                  <Play className="h-3 w-3 translate-x-[0.5px]" />
                ) : (
                  <Pause className="h-3 w-3" />
                )}
              </button>
              <span className="w-8 shrink-0 font-mono text-[11px] tabular-nums text-[var(--cgpt-text-secondary)]">
                {formatAudioDuration(effectiveTime)}
              </span>
              <input
                type="range"
                min={0}
                max={duration > 0 ? duration : 1}
                step={0.02}
                disabled={!playback.seekable}
                value={Math.min(effectiveTime, duration > 0 ? duration : 1)}
                onPointerDown={() => setScrubTime(playback.currentTime)}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setScrubTime(val);
                  seekSpeechAudio(val);
                }}
                onPointerUp={() => setScrubTime(null)}
                onPointerCancel={() => setScrubTime(null)}
                onBlur={() => setScrubTime(null)}
                aria-label="Audio progress"
                data-no-swipe
                style={{
                  background: `linear-gradient(to right, var(--cgpt-text) ${progressPct}%, var(--cgpt-border) ${progressPct}%)`,
                }}
                className="ensemble-range min-w-[80px] flex-1 disabled:opacity-50"
              />
              <span className="w-8 shrink-0 text-right font-mono text-[11px] tabular-nums text-[var(--cgpt-text-muted)]">
                {formatAudioDuration(duration)}
              </span>
            </>
          ) : (
            <span className="flex-1 truncate text-[11.5px] font-medium text-[var(--cgpt-text-secondary)]">
              Reading aloud…
            </span>
          )}

          <button
            type="button"
            onClick={onStop}
            aria-label="Stop audio"
            title="Stop"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
          >
            <Square className="h-2.5 w-2.5 fill-current" />
          </button>
        </div>

        <div className="flex w-full items-center gap-2 sm:w-auto">
          <span className="shrink-0 text-[11px] font-medium text-[var(--cgpt-text-muted)]">
            Speed
          </span>
          <input
            type="range"
            min={0.5}
            max={3}
            step={0.1}
            value={playback.playbackRate}
            onChange={(e) => setSpeechPlaybackRate(Number(e.target.value))}
            aria-label="Playback speed"
            data-no-swipe
            style={{
              background: `linear-gradient(to right, var(--cgpt-text) ${speedPct}%, var(--cgpt-border) ${speedPct}%)`,
            }}
            className="ensemble-range min-w-0 flex-1 sm:w-24 sm:flex-initial"
          />
          <button
            type="button"
            onClick={() => setSpeechPlaybackRate(1)}
            title="Reset speed to 1.0x"
            className="w-9 shrink-0 rounded-md border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-1 py-0.5 text-center font-mono text-[10.5px] font-medium tabular-nums text-[var(--cgpt-text-secondary)] transition hover:text-[var(--cgpt-text)]"
          >
            {playback.playbackRate.toFixed(1)}x
          </button>
        </div>
      </div>
    </motion.div>
  );
}

function UserMessageEditor({
  conversationId,
  draft,
  attachments,
  fileUploadsEnabled = false,
  onChange,
  onChangeAttachments,
  onCancel,
  onSubmit,
}: {
  conversationId: string;
  draft: string;
  attachments: ChatAttachment[];
  fileUploadsEnabled?: boolean;
  onChange: (value: string) => void;
  onChangeAttachments: (next: ChatAttachment[]) => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { openImage } = useImageLightbox();
  const [uploadingCount, setUploadingCount] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;

  const resizeTextarea = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : undefined;
    const { height, overflowY } = computeEditTextareaMetrics(el.scrollHeight, viewportHeight);
    el.style.height = `${height}px`;
    el.style.overflowY = overflowY;
  };

  useLayoutEffect(() => {
    resizeTextarea();
  }, [draft]);

  useEffect(() => {
    const el = textareaRef.current;
    if (el) {
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
    }
    const onResize = () => resizeTextarea();
    window.addEventListener('resize', onResize);
    let lastWidth = el?.clientWidth ?? 0;
    const observer =
      el && typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver((entries) => {
            const nextWidth = entries[0]?.contentRect.width ?? el.clientWidth;
            if (Math.abs(nextWidth - lastWidth) > 0.5) {
              lastWidth = nextWidth;
              resizeTextarea();
            }
          })
        : null;
    if (el && observer) {
      observer.observe(el);
    }
    return () => {
      window.removeEventListener('resize', onResize);
      observer?.disconnect();
    };
  }, []);

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0 || !fileUploadsEnabled) return;
    setUploadError(null);
    setUploadingCount((c) => c + files.length);
    for (const file of files) {
      try {
        const res = await uploadConversationAttachment(conversationId, file);
        onChangeAttachments([...attachmentsRef.current, res.attachment]);
      } catch (err) {
        setUploadError(err instanceof Error ? err.message : 'Failed to upload attachment');
      } finally {
        setUploadingCount((c) => Math.max(0, c - 1));
      }
    }
  };

  const formatAttSize = (bytes: number) =>
    bytes < 1024
      ? `${bytes} B`
      : bytes < 1024 * 1024
        ? `${(bytes / 1024).toFixed(1)} KB`
        : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

  const canSubmit = uploadingCount === 0 && (draft.trim().length > 0 || attachments.length > 0);

  return (
    <motion.div
      key="user-edit-box"
      initial={{ opacity: 0, scale: 0.985 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.985 }}
      transition={{ type: 'spring', stiffness: 440, damping: 34 }}
      className="flex w-full flex-col rounded-3xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)] p-3.5 sm:p-4"
    >
      {attachments.length > 0 && (
        <div className="mb-2.5 flex flex-wrap gap-2">
          {attachments.map((att) => {
            const downloadUrl = `/api/conversations/${encodeURIComponent(
              conversationId
            )}/files/download?path=${encodeURIComponent(att.workspacePath)}`;
            const CategoryIcon =
              att.category === 'database'
                ? Database
                : att.category === 'text'
                  ? FileCode2
                  : att.category === 'doc'
                    ? FileText
                    : att.category === 'video'
                      ? Film
                      : FileIcon;
            return (
              <div
                key={att.id}
                className="group/edit-att relative flex max-w-[220px] items-center gap-2 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2 py-1.5 pr-6"
              >
                {att.category === 'image' ? (
                  <button
                    type="button"
                    onClick={() =>
                      openImage({
                        src: `${downloadUrl}&inline=1`,
                        alt: att.name,
                        filename: att.name,
                        downloadUrl,
                      })
                    }
                    title={`View ${att.name}`}
                    className="h-8 w-8 shrink-0 cursor-zoom-in overflow-hidden rounded-lg"
                  >
                    <img
                      src={downloadUrl}
                      alt={att.name}
                      className="h-8 w-8 object-cover"
                    />
                  </button>
                ) : (
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--cgpt-surface)] text-[var(--cgpt-text-secondary)]">
                    <CategoryIcon className="h-4 w-4" />
                  </div>
                )}
                <div className="min-w-0">
                  <div className="truncate text-[11.5px] font-medium text-[var(--cgpt-text)]">
                    {att.name}
                  </div>
                  <div className="text-[10px] text-[var(--cgpt-text-muted)]">
                    {formatAttSize(att.size)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onChangeAttachments(attachments.filter((a) => a.id !== att.id))}
                  aria-label={`Remove ${att.name}`}
                  title={`Remove ${att.name}`}
                  className="absolute right-1 top-1 flex h-4.5 w-4.5 items-center justify-center rounded-full bg-[var(--cgpt-surface)] text-[var(--cgpt-text-muted)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>
      )}
      {uploadError && (
        <div className="mb-2 rounded-lg bg-rose-500/10 px-2.5 py-1.5 text-[11.5px] text-rose-400">
          {uploadError}
        </div>
      )}
      <textarea
        ref={textareaRef}
        value={draft}
        onChange={(e) => onChange(e.target.value)}
        onPaste={(e) => {
          if (!fileUploadsEnabled) return;
          const files = extractClipboardFiles(e.clipboardData);
          if (files.length > 0) {
            e.preventDefault();
            void handleUploadFiles(files);
          }
        }}
        aria-label="Edit message"
        rows={3}
        className="max-h-[min(50dvh,360px)] w-full min-w-0 resize-none bg-transparent text-[15.5px] leading-[1.6] text-[var(--cgpt-text)] outline-none"
      />
      <div className="mt-2.5 flex shrink-0 items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {fileUploadsEnabled && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files && e.target.files.length > 0) {
                    void handleUploadFiles(e.target.files);
                  }
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploadingCount > 0}
                aria-label="Add attachment"
                title="Add image or file attachment"
                className="inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--cgpt-border)] px-2.5 text-xs font-medium text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)] disabled:opacity-50"
              >
                {uploadingCount > 0 ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Paperclip className="h-3.5 w-3.5" />
                )}
                <span>{uploadingCount > 0 ? 'Uploading...' : 'Attach'}</span>
              </button>
            </>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-full border border-[var(--cgpt-border)] px-3.5 py-1.5 text-xs font-medium text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!canSubmit}
            onClick={onSubmit}
            className="rounded-full bg-[var(--cgpt-text)] px-3.5 py-1.5 text-xs font-medium text-[var(--cgpt-bg)] transition hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Send
          </button>
        </div>
      </div>
    </motion.div>
  );
}

export function MessageItem({
  message,
  modelIcon = 'spark',
  artifacts = [],
  activeArtifactId = null,
  tasksEnabled = true,
  ttsEnabled = true,
  fileUploadsEnabled = false,
  isStreamingConversation = false,
  isSpeaking = false,
  isSpeakLoading = false,
  onToggleSpeak,
  onOpenArtifact,
  onOpenWorkspaceFile,
  onCopy,
  onRegenerate,
  onEditUserMessage,
  onSwitchMessageVersion,
  onResolvePermission,
  editRequestToken,
  animateIn = true,
}: MessageItemProps) {
  const { openImage } = useImageLightbox();
  const [copied, setCopied] = useState(false);
  const [traceOpen, setTraceOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(message.content);
  const [draftAttachments, setDraftAttachments] = useState<ChatAttachment[]>(
    message.attachments ?? []
  );
  const lastEditRequestRef = useRef<number | undefined>(editRequestToken);

  useEffect(() => {
    if (
      editRequestToken !== undefined &&
      editRequestToken !== lastEditRequestRef.current &&
      message.role === 'user' &&
      onEditUserMessage
    ) {
      lastEditRequestRef.current = editRequestToken;
      setDraft(message.content);
      setDraftAttachments(message.attachments ?? []);
      setEditing(true);
    }
  }, [editRequestToken, message.role, message.content, message.attachments, onEditUserMessage]);

  const versionCount = message.versionCount ?? 1;
  const versionIndex = message.versionIndex ?? 0;
  const siblingIds = message.siblingIds ?? [message.id];
  const hasMultipleVersions = versionCount > 1 && siblingIds.length > 1;

  const copyableContent =
    message.content ||
    (message.blocks ?? [])
      .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
      .map((b) => b.text)
      .join('');
  const speakableContent = extractSpeakableMessageText(message);

  const handleCopy = async () => {
    const res = await onCopy(copyableContent);
    if (res === false) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  if (message.role === 'user') {
    return (
      <motion.div
        initial={animateIn ? { opacity: 0, y: 8 } : false}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 420, damping: 36 }}
        className="group flex justify-end"
      >
        <div className="w-full min-w-0 space-y-1">
          <AnimatePresence mode="wait" initial={false}>
            {editing ? (
              <UserMessageEditor
                key="user-edit-box"
                conversationId={message.conversationId}
                draft={draft}
                attachments={draftAttachments}
                fileUploadsEnabled={fileUploadsEnabled}
                onChange={setDraft}
                onChangeAttachments={setDraftAttachments}
                onCancel={() => {
                  setEditing(false);
                  setDraft(message.content);
                  setDraftAttachments(message.attachments ?? []);
                }}
                onSubmit={() => {
                  const trimmed = draft.trim();
                  if (!trimmed && draftAttachments.length === 0) return;
                  setEditing(false);
                  if (onEditUserMessage) onEditUserMessage(trimmed, draftAttachments);
                }}
              />
            ) : (
              <motion.div
                key="user-bubble"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.14 }}
                className="ml-auto flex max-w-[90%] flex-col items-end gap-2 sm:max-w-[75%]"
              >
                {message.attachments && message.attachments.length > 0 && (
                  <div className="flex max-w-full flex-wrap justify-end gap-2">
                    {message.attachments.map((att: ChatAttachment) => {
                      const downloadUrl = `/api/conversations/${encodeURIComponent(
                        message.conversationId
                      )}/files/download?path=${encodeURIComponent(att.workspacePath)}`;
                      const openAttachment = () => {
                        if (onOpenWorkspaceFile) {
                          onOpenWorkspaceFile(att.workspacePath);
                        } else {
                          window.open(downloadUrl, '_blank', 'noopener,noreferrer');
                        }
                      };
                      const sizeLabel =
                        att.size < 1024
                          ? `${att.size} B`
                          : att.size < 1024 * 1024
                            ? `${(att.size / 1024).toFixed(1)} KB`
                            : `${(att.size / (1024 * 1024)).toFixed(1)} MB`;

                      if (att.category === 'image') {
                        return (
                          <button
                            key={att.id}
                            type="button"
                            onClick={() =>
                              openImage({
                                src: `${downloadUrl}&inline=1`,
                                alt: att.name,
                                filename: att.name,
                                downloadUrl,
                                onOpenFile: onOpenWorkspaceFile
                                  ? () => onOpenWorkspaceFile(att.workspacePath)
                                  : undefined,
                              })
                            }
                            title={`Click to zoom ${att.name} (/workspace/${att.workspacePath})`}
                            className="group/att relative cursor-zoom-in overflow-hidden rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)] text-left transition hover:border-[var(--cgpt-text-muted)]"
                          >
                            <img
                              src={downloadUrl}
                              alt={att.name}
                              loading="lazy"
                              className="max-h-56 max-w-[260px] object-cover"
                            />
                            <div className="flex items-center justify-between gap-2 px-2.5 py-1 text-[11px] text-[var(--cgpt-text-secondary)]">
                              <span className="truncate font-medium text-[var(--cgpt-text)]">{att.name}</span>
                              <span className="shrink-0 opacity-75">{sizeLabel}</span>
                            </div>
                          </button>
                        );
                      }

                      if (att.category === 'video') {
                        return (
                          <div
                            key={att.id}
                            className="overflow-hidden rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]"
                          >
                            <video
                              src={downloadUrl}
                              controls
                              preload="metadata"
                              className="max-h-56 max-w-[300px] bg-black"
                            />
                            <button
                              type="button"
                              onClick={openAttachment}
                              className="flex w-full items-center justify-between gap-2 px-2.5 py-1 text-left text-[11px] text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)]"
                            >
                              <span className="flex min-w-0 items-center gap-1.5 font-medium text-[var(--cgpt-text)]">
                                <Film className="h-3.5 w-3.5 shrink-0 text-[var(--cgpt-text-secondary)]" />
                                <span className="truncate">{att.name}</span>
                              </span>
                              <span className="shrink-0 opacity-75">{sizeLabel}</span>
                            </button>
                          </div>
                        );
                      }

                      const CategoryIcon =
                        att.category === 'database'
                          ? Database
                          : att.category === 'text'
                            ? FileCode2
                            : att.category === 'doc'
                              ? FileText
                              : FileIcon;

                      return (
                        <button
                          key={att.id}
                          type="button"
                          onClick={openAttachment}
                          title={`Open /workspace/${att.workspacePath}`}
                          className="flex max-w-[260px] items-center gap-2.5 rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)] px-3 py-2 text-left transition hover:bg-[var(--cgpt-surface-hover)]"
                        >
                          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--cgpt-bg)] text-[var(--cgpt-text-secondary)]">
                            <CategoryIcon className="h-4 w-4" />
                          </div>
                          <div className="min-w-0">
                            <div className="truncate text-xs font-medium text-[var(--cgpt-text)]">
                              {att.name}
                            </div>
                            <div className="text-[10.5px] text-[var(--cgpt-text-muted)]">
                              {sizeLabel} · {att.attachedToContext ? 'In context' : 'In /workspace/uploads'}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
                {message.content.trim().length > 0 && (
                  <div className="max-w-full overflow-hidden rounded-[24px] bg-[var(--cgpt-surface)] px-4 py-2.5 text-[15.5px] leading-[1.6] text-[var(--cgpt-text)] sm:px-5">
                    <div className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{message.content}</div>
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>

          {!editing && (
            <div className="flex items-center justify-end gap-1">
              {hasMultipleVersions && onSwitchMessageVersion && (
                <div className="flex items-center gap-0.5 rounded-lg px-1 py-0.5 text-[11.5px] font-medium text-[var(--cgpt-text-secondary)]">
                  <button
                    type="button"
                    disabled={versionIndex <= 0 || isStreamingConversation}
                    onClick={() => {
                      const prevId = siblingIds[versionIndex - 1];
                      if (prevId) onSwitchMessageVersion(prevId);
                    }}
                    aria-label="Previous prompt version"
                    title="Previous version"
                    className="rounded-md p-1 transition hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)] disabled:cursor-not-allowed disabled:opacity-35"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <span className="min-w-[28px] text-center tabular-nums">
                    {versionIndex + 1}/{versionCount}
                  </span>
                  <button
                    type="button"
                    disabled={versionIndex >= siblingIds.length - 1 || isStreamingConversation}
                    onClick={() => {
                      const nextId = siblingIds[versionIndex + 1];
                      if (nextId) onSwitchMessageVersion(nextId);
                    }}
                    aria-label="Next prompt version"
                    title="Next version"
                    className="rounded-md p-1 transition hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)] disabled:cursor-not-allowed disabled:opacity-35"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
              <div className="flex justify-end gap-0.5 opacity-80 transition-opacity duration-150 sm:opacity-0 sm:group-hover:opacity-100">
                <button
                  type="button"
                  onClick={handleCopy}
                  title="Copy"
                  className="rounded-lg p-1.5 text-[var(--cgpt-text-muted)] transition hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]"
                >
                  {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                </button>
                {onEditUserMessage && (
                  <button
                    type="button"
                    onClick={() => {
                      setDraft(message.content);
                      setDraftAttachments(message.attachments ?? []);
                      setEditing(true);
                    }}
                    title="Edit message"
                    className="rounded-lg p-1.5 text-[var(--cgpt-text-muted)] transition hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </motion.div>
    );
  }

  const hasBlocks = Boolean(message.blocks && message.blocks.length > 0);
  const hasPlan = Boolean(message.plan && message.plan.length > 0);
  const hasTrace = Boolean(message.trace && message.trace.length > 0);
  const timeline = buildChatTimeline(message);
  const permissions = message.permissions ?? [];
  const toolById = new Map<string, TimelineToolCall>(
    (message.toolCalls ?? []).map((t) => [t.toolCallId, t])
  );
  // Only unanswered prompts of a live turn stay on screen; answers become a label on the tool call.
  const pendingPermissions = message.isStreaming
    ? permissions.filter((p) => p.status === 'pending')
    : [];
  const answeredWithoutToolRow: PermissionRequestItem[] = [];
  for (const perm of permissions) {
    if (perm.status === 'pending') continue;
    const tool = toolById.get(perm.toolCall.toolCallId);
    if (tool) toolById.set(tool.toolCallId, { ...tool, permissionOutcome: permissionOutcome(perm) });
    else answeredWithoutToolRow.push(perm);
  }
  const artifactById = new Map(artifacts.map((a) => [a.id, a]));
  const blockArtifactIds = new Set(
    (message.blocks ?? [])
      .filter((b): b is Extract<typeof b, { type: 'artifact' }> => b.type === 'artifact')
      .map((b) => b.artifactId)
  );
  const trailingMessageArtifacts = artifacts.filter(
    (a) => a.messageId === message.id && !blockArtifactIds.has(a.id)
  );

  return (
    <motion.div
      initial={animateIn ? { opacity: 0, y: 10 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ type: 'spring', stiffness: 400, damping: 36 }}
      className="group flex flex-col gap-2 sm:flex-row sm:items-start sm:gap-4"
    >
      {/* ChatGPT-style crisp model avatar (inline compact header on mobile, side gutter on desktop) */}
      <div className="flex items-center gap-2 sm:block">
        <div
          aria-label={message.modelDisplayName ?? 'Ensemble'}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] sm:mt-0.5 sm:h-7 sm:w-7"
        >
          <ModelIcon iconKey={modelIcon} className="h-3.5 w-3.5" />
        </div>
        {message.modelDisplayName && (
          <span className="truncate text-[12px] font-medium text-[var(--cgpt-text-secondary)] sm:hidden">
            {message.modelDisplayName}
          </span>
        )}
      </div>

      <div className="min-w-0 w-full flex-1 space-y-3">
        {/* Execution Plan / Tasks */}
        <AnimatePresence initial={false}>
          {tasksEnabled && hasPlan && (
            <motion.div
              initial={{ height: 0, opacity: 0, y: 4 }}
              animate={{ height: 'auto', opacity: 1, y: 0 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 380, damping: 34 }}
              className="overflow-hidden"
            >
              <TaskProgressCard
                entries={message.plan!}
                isStreaming={Boolean(message.isStreaming)}
                variant="card"
              />
            </motion.div>
          )}
        </AnimatePresence>

        {/* Chronological interleaved timeline: collapsible Work sections (reasoning + tool calls) split by agent text */}
        {timeline.map((segment) => {
          if (segment.type === 'work') {
            const entries: WorkSectionEntry[] = [];
            for (const item of segment.items) {
              if (item.type === 'thought') {
                entries.push({
                  type: 'thought',
                  id: item.id,
                  text: item.text,
                  isStreaming: item.isStreaming,
                });
              } else {
                const tool = toolById.get(item.toolCallId);
                if (tool) {
                  entries.push({
                    type: 'tool_call',
                    id: item.id,
                    tool,
                  });
                }
              }
            }
            if (entries.length === 0) return null;
            return (
              <WorkSection
                key={segment.id}
                entries={entries}
                isLive={segment.isLive}
                onOpenWorkspaceFile={onOpenWorkspaceFile}
              />
            );
          }
          if (segment.type === 'artifact') {
            const art = artifactById.get(segment.artifactId);
            if (!art || !onOpenArtifact) return null;
            return (
              <ArtifactCard
                key={`artifact-card:${art.id}`}
                artifact={art}
                isActive={activeArtifactId === art.id}
                onOpen={() => onOpenArtifact(art)}
              />
            );
          }
          return segment.text ? (
            <MarkdownRenderer
              key={segment.id}
              content={segment.text}
              conversationId={message.conversationId}
              onOpenWorkspaceFile={onOpenWorkspaceFile}
            />
          ) : null;
        })}

        {hasBlocks && trailingMessageArtifacts.length > 0 && onOpenArtifact && (
          <div className="space-y-2">
            {trailingMessageArtifacts.map((art) => (
              <ArtifactCard
                key={art.id}
                artifact={art}
                isActive={activeArtifactId === art.id}
                onOpen={() => onOpenArtifact(art)}
              />
            ))}
          </div>
        )}

        {answeredWithoutToolRow.map((perm) => (
          <div
            key={perm.requestId}
            className="flex items-center gap-1.5 text-[12px] text-[var(--cgpt-text-muted)]"
          >
            <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">
              {perm.toolCall.title || perm.toolCall.name || 'Permission request'}
            </span>
            <span className="shrink-0">· {permissionOutcome(perm)}</span>
          </div>
        ))}

        {pendingPermissions.length > 0 && (
          <div className="space-y-2">
            {pendingPermissions.map((perm) => (
              <PermissionCard key={perm.requestId} perm={perm} onResolve={onResolvePermission} />
            ))}
          </div>
        )}

        {!message.content &&
          message.isStreaming &&
          !message.error &&
          (!message.blocks || message.blocks.every((b) => b.type !== 'text')) && (
            <div className="flex items-center gap-1.5 py-2">
              <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-[var(--cgpt-text)]" />
            </div>
          )}

        <AnimatePresence initial={false}>
          {message.error && (
            <motion.div
              initial={{ height: 0, opacity: 0, y: 4 }}
              animate={{ height: 'auto', opacity: 1, y: 0 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 400, damping: 34 }}
              className="overflow-hidden"
            >
              <div className="flex items-start gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-500">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="min-w-0 flex-1 whitespace-pre-wrap break-words">{message.error}</div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* ChatGPT-style compact bottom action icons */}
        <AnimatePresence initial={false}>
          {!message.isStreaming && (
            <motion.div
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16, ease: 'easeOut' }}
              className="flex items-center gap-1 pt-0.5"
            >
            {copyableContent && (
              <button
                type="button"
                onClick={handleCopy}
                title="Copy"
                className="rounded-lg p-1.5 text-[var(--cgpt-text-muted)] transition hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]"
              >
                {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
              </button>
            )}
            {ttsEnabled && onToggleSpeak && speakableContent && (
              <button
                type="button"
                onClick={() => onToggleSpeak(speakableContent)}
                aria-label={isSpeaking ? 'Stop speaking' : 'Read aloud'}
                title={isSpeaking ? 'Stop reading' : 'Read aloud'}
                className={`rounded-lg p-1.5 transition ${
                  isSpeaking || isSpeakLoading
                    ? 'bg-[var(--cgpt-surface)] text-[var(--cgpt-text)]'
                    : 'text-[var(--cgpt-text-muted)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]'
                }`}
              >
                {isSpeakLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                ) : isSpeaking ? (
                  <VolumeX className="h-4 w-4 text-sky-400" />
                ) : (
                  <Volume2 className="h-4 w-4" />
                )}
              </button>
            )}
            {onRegenerate && (
              <button
                type="button"
                onClick={onRegenerate}
                title="Regenerate"
                className="rounded-lg p-1.5 text-[var(--cgpt-text-muted)] transition hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]"
              >
                <RotateCcw className="h-4 w-4" />
              </button>
            )}
            {hasTrace && (
              <button
                type="button"
                onClick={() => setTraceOpen((v) => !v)}
                title="Inspect ACP JSON-RPC Trace"
                className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] transition ${
                  traceOpen
                    ? 'bg-[var(--cgpt-surface)] text-[var(--cgpt-text)]'
                    : 'text-[var(--cgpt-text-muted)] hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]'
                }`}
              >
                <Activity className="h-3.5 w-3.5" />
                <span>ACP ({message.trace!.length})</span>
              </button>
            )}
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence initial={false}>
          {!message.isStreaming && ttsEnabled && onToggleSpeak && speakableContent && (isSpeaking || isSpeakLoading) && (
            <InlineSpeechPlayerBar
              isLoading={isSpeakLoading}
              onStop={() => onToggleSpeak(speakableContent)}
            />
          )}
        </AnimatePresence>

        <AnimatePresence>
          {traceOpen && hasTrace && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 420, damping: 36 }}
              className="overflow-hidden rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-code-bg)]"
            >
              <div className="max-h-56 space-y-1 overflow-y-auto p-3 font-mono text-[11px]">
                {message.trace!.map((entry, idx) => (
                  <div key={idx} className="flex items-start gap-2 leading-snug">
                    <span className="shrink-0 text-[var(--cgpt-text-muted)]">{entry.direction}</span>
                    <span className="shrink-0 font-semibold text-[var(--cgpt-text)]">{entry.method}</span>
                    <span className="text-[var(--cgpt-text-secondary)]">{entry.summary}</span>
                  </div>
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </motion.div>
  );
}
