import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Activity,
  ArrowLeft,
  Box,
  CheckCircle2,
  ChevronRight,
  Globe,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Terminal,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type { ContainerMode, HarnessConfig, ProviderKind } from '../../shared/types';
import {
  fetchContainers,
  killContainer,
  probeHarness,
  removeHarness,
  saveHarness,
  type ManagedContainerInfo,
} from '../lib/api';
import { ThemedSelect } from './ThemedSelect';
import { ConfirmDialog } from './ConfirmDialog';

interface HarnessesModalProps {
  open: boolean;
  harnesses: HarnessConfig[];
  onClose: () => void;
  onHarnessesChanged: () => Promise<void>;
  onUseHarness: (harness: HarnessConfig) => void;
}

export function HarnessesModal({
  open,
  harnesses,
  onClose,
  onHarnessesChanged,
  onUseHarness,
}: HarnessesModalProps) {
  const [selectedId, setSelectedId] = useState<string>('ensemble-sandbox');
  const [creating, setCreating] = useState(false);
  const [mobileView, setMobileView] = useState<'list' | 'editor'>('list');

  const [name, setName] = useState('');
  const [kind, setKind] = useState<ProviderKind>('acp');
  const [description, setDescription] = useState('');
  const [accentColor, setAccentColor] = useState('#ea580c');
  const [command, setCommand] = useState('');
  const [argsText, setArgsText] = useState('');
  const [defaultCwd, setDefaultCwd] = useState('');
  const [containerMode, setContainerMode] = useState<ContainerMode>('docker');
  const [containerImage, setContainerImage] = useState('ensemble-acp-session:latest');
  const [containerMemory, setContainerMemory] = useState('512m');
  const [containerCpus, setContainerCpus] = useState('1');
  const [containers, setContainers] = useState<ManagedContainerInfo[]>([]);
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [modelsText, setModelsText] = useState('');
  const [defaultModel, setDefaultModel] = useState('');

  const [saving, setSaving] = useState(false);
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<{
    ok: boolean;
    protocolVersion?: number;
    agentInfo?: { name?: string; title?: string; version?: string } | null;
    agentCapabilities?: unknown;
    error?: string;
    durationMs: number;
  } | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [confirmDeleteHarness, setConfirmDeleteHarness] = useState(false);
  const [pendingStopContainer, setPendingStopContainer] = useState<string | null>(null);

  const current = creating ? null : harnesses.find((h) => h.id === selectedId) ?? harnesses[0];

  const refreshContainers = async () => {
    setContainers(await fetchContainers());
  };

  useEffect(() => {
    if (!open) return;
    setMobileView('list');
    setProbeResult(null);
    setFeedback(null);
    refreshContainers();
    if (!creating && current) {
      setName(current.name);
      setKind(current.kind);
      setDescription(current.description);
      setAccentColor(current.accentColor);
      setCommand(current.command ?? '');
      setArgsText((current.args ?? []).join(' '));
      setDefaultCwd(current.defaultCwd ?? '');
      setContainerMode(current.containerMode ?? 'docker');
      setContainerImage(current.containerImage ?? 'ensemble-acp-session:latest');
      setContainerMemory(current.containerMemory ?? '512m');
      setContainerCpus(current.containerCpus ?? '1');
      setBaseUrl(current.baseUrl ?? '');
      setApiKey(current.apiKey ?? '');
      setModelsText((current.models ?? []).join(', '));
      setDefaultModel(current.defaultModel ?? '');
    }
  }, [open, selectedId, creating, current?.id]);

  const startCreate = (newKind: ProviderKind) => {
    setCreating(true);
    setMobileView('editor');
    setProbeResult(null);
    setFeedback(null);
    setName(newKind === 'acp' ? 'Custom ACP Harness' : 'Custom API Provider');
    setKind(newKind);
    setDescription(
      newKind === 'acp'
        ? 'Spawns an official ACP-compliant subprocess over stdio.'
        : 'OpenAI-compatible or Anthropic REST endpoint.'
    );
    setAccentColor(newKind === 'acp' ? '#ea580c' : '#3b82f6');
    setCommand('');
    setArgsText('');
    setDefaultCwd('');
    setContainerMode('docker');
    setContainerImage('ensemble-acp-session:latest');
    setContainerMemory('512m');
    setContainerCpus('1');
    setBaseUrl(newKind === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1');
    setApiKey('');
    setModelsText(newKind === 'anthropic' ? 'claude-sonnet-4-5' : 'gpt-4o, gpt-4.1');
    setDefaultModel(newKind === 'anthropic' ? 'claude-sonnet-4-5' : 'gpt-4o');
  };

  const handleSave = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const parsedArgs = argsText
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const parsedModels = modelsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const saved = await saveHarness({
        id: creating ? undefined : current?.id,
        name: name.trim() || 'Untitled Harness',
        kind,
        description,
        badge: kind === 'acp' ? (current?.builtIn ? current.badge : 'Custom ACP') : 'Direct API',
        accentColor,
        command: kind === 'acp' ? command.trim() : undefined,
        args: kind === 'acp' ? parsedArgs : undefined,
        defaultCwd: kind === 'acp' ? defaultCwd.trim() || undefined : undefined,
        containerMode: kind === 'acp' ? containerMode : 'local',
        containerImage: kind === 'acp' ? containerImage.trim() || 'ensemble-acp-session:latest' : undefined,
        containerMemory: kind === 'acp' ? containerMemory.trim() || '512m' : undefined,
        containerCpus: kind === 'acp' ? containerCpus.trim() || '1' : undefined,
        baseUrl: kind !== 'acp' ? baseUrl.trim() : undefined,
        apiKey: kind !== 'acp' ? apiKey.trim() : undefined,
        models: kind !== 'acp' ? parsedModels : undefined,
        defaultModel: kind !== 'acp' ? defaultModel.trim() || parsedModels[0] : undefined,
        enabled: true,
      });
      await onHarnessesChanged();
      setCreating(false);
      setSelectedId(saved.id);
      setFeedback('Saved configuration');
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const handleProbe = async () => {
    if (!current) return;
    setProbing(true);
    setProbeResult(null);
    try {
      const res = await probeHarness(current.id, defaultCwd || undefined);
      setProbeResult(res);
    } catch (err) {
      setProbeResult({
        ok: false,
        error: err instanceof Error ? err.message : 'Probe failed',
        durationMs: 0,
      });
    } finally {
      setProbing(false);
    }
  };

  const handleDelete = async () => {
    if (!current || current.builtIn) return;
    await removeHarness(current.id);
    await onHarnessesChanged();
    setSelectedId('ensemble-sandbox');
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-0 backdrop-blur-sm sm:items-center sm:p-4"
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ type: 'spring', stiffness: 420, damping: 34 }}
            onClick={(e) => e.stopPropagation()}
            className="flex h-[92dvh] w-full max-w-4xl flex-col overflow-hidden rounded-t-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text)] shadow-2xl sm:h-[82vh] sm:rounded-2xl md:flex-row"
          >
            {/* Left list */}
            <div
              className={`${
                mobileView === 'list' ? 'flex' : 'hidden md:flex'
              } min-h-0 flex-1 w-full shrink-0 flex-col border-b border-[var(--cgpt-border)] bg-[var(--cgpt-sidebar)] md:w-72 md:flex-none md:border-b-0 md:border-r`}
            >
              <div className="flex items-center justify-between px-4 py-4">
                <div>
                  <h2 className="text-sm font-semibold">Harnesses Studio</h2>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    Official ACP + LibreChat APIs
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-xl p-1.5 text-zinc-400 hover:bg-black/5 md:hidden dark:hover:bg-white/10"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="flex gap-1.5 px-3 pb-3">
                <button
                  type="button"
                  onClick={() => startCreate('acp')}
                  className="flex flex-1 items-center justify-center gap-1 rounded-xl bg-[var(--cgpt-text)] px-2.5 py-2 text-[11.5px] font-semibold text-[var(--cgpt-bg)] transition hover:opacity-85"
                >
                  <Plus className="h-3.5 w-3.5" />
                  ACP Agent
                </button>
                <button
                  type="button"
                  onClick={() => startCreate('openai-compatible')}
                  className="flex flex-1 items-center justify-center gap-1 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)] px-2.5 py-2 text-[11.5px] font-semibold text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  API Endpoint
                </button>
              </div>

              <div className="flex-1 space-y-1 overflow-y-auto px-2.5 pb-4">
                {harnesses.map((h) => {
                  const active = !creating && h.id === current?.id;
                  return (
                    <button
                      key={h.id}
                      type="button"
                      onClick={() => {
                        setCreating(false);
                        setSelectedId(h.id);
                        setMobileView('editor');
                      }}
                      className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-3 text-left transition md:py-2.5 ${
                        active
                          ? 'bg-[var(--cgpt-surface)] font-medium'
                          : 'hover:bg-[var(--cgpt-surface-hover)]/60'
                      }`}
                    >
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text)]">
                        {h.kind === 'acp' ? (
                          <Terminal className="h-3.5 w-3.5" />
                        ) : (
                          <Globe className="h-3.5 w-3.5" />
                        )}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13px] font-semibold md:text-[12.5px]">{h.name}</div>
                        <div className="flex items-center gap-1.5 text-[11px] text-zinc-500 md:text-[10.5px] dark:text-zinc-400">
                          <span>{h.badge}</span>
                          {h.kind === 'acp' && (
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                h.detected ? 'bg-emerald-500' : 'bg-zinc-400'
                              }`}
                            />
                          )}
                        </div>
                      </div>
                      <ChevronRight className="h-4 w-4 shrink-0 text-[var(--cgpt-text-muted)] md:hidden" />
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Right editor */}
            <div
              className={`${
                mobileView === 'editor' ? 'flex' : 'hidden md:flex'
              } min-h-0 flex-1 flex-col overflow-hidden`}
            >
              <div className="flex items-center justify-between gap-2 border-b border-[var(--cgpt-border)] px-4 py-3.5 sm:px-6 sm:py-4">
                <div className="flex min-w-0 items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setMobileView('list')}
                    aria-label="Back to providers"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)] md:hidden"
                  >
                    <ArrowLeft className="h-4 w-4" />
                  </button>
                  <ShieldCheck className="hidden h-5 w-5 shrink-0 text-orange-500 sm:block" />
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-semibold">
                      {creating ? 'Add New Provider' : current?.name}
                    </h3>
                    <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                      {kind === 'acp'
                        ? 'Spawns official harness binary over JSON-RPC 2.0 stdio'
                        : 'LibreChat-style REST endpoint for your own API keys or Ollama'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close studio"
                  className="rounded-xl p-1.5 text-zinc-400 hover:bg-black/5 hover:text-zinc-700 dark:hover:bg-white/10 dark:hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="flex-1 space-y-4 overflow-y-auto p-4 text-xs sm:p-6">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1.5 block font-semibold text-zinc-600 dark:text-zinc-300">
                      Display Name
                    </label>
                    <input
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className="w-full rounded-xl border border-black/10 bg-black/[0.025] px-3 py-2.5 text-[13px] outline-none focus:border-orange-500 dark:border-white/10 dark:bg-white/[0.04]"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block font-semibold text-zinc-600 dark:text-zinc-300">
                      Connection Type
                    </label>
                    <ThemedSelect<ProviderKind>
                      value={kind}
                      disabled={!creating}
                      onChange={setKind}
                      ariaLabel="Connection Type"
                      menuWidthClass="w-full min-w-[240px]"
                      options={[
                        {
                          value: 'acp',
                          label: 'Official ACP Harness (stdio)',
                          description: 'Runs official CLI over JSON-RPC 2.0',
                        },
                        {
                          value: 'openai-compatible',
                          label: 'OpenAI-Compatible / Ollama / LiteLLM',
                          description: 'REST API endpoint with custom models',
                        },
                        {
                          value: 'anthropic',
                          label: 'Anthropic Messages API',
                          description: 'Direct Anthropic API key endpoint',
                        },
                      ]}
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1.5 block font-semibold text-zinc-600 dark:text-zinc-300">
                    Description
                  </label>
                  <input
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    className="w-full rounded-xl border border-black/10 bg-black/[0.025] px-3 py-2.5 text-[13px] outline-none focus:border-orange-500 dark:border-white/10 dark:bg-white/[0.04]"
                  />
                </div>

                {kind === 'acp' ? (
                  <>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div>
                        <label className="mb-1.5 block font-semibold text-zinc-600 dark:text-zinc-300">
                          Executable Command
                        </label>
                        <input
                          value={command}
                          onChange={(e) => setCommand(e.target.value)}
                          placeholder="e.g. opencode, npx, antigravity-acp"
                          className="w-full rounded-xl border border-black/10 bg-black/[0.025] px-3 py-2.5 font-mono text-[12.5px] outline-none focus:border-orange-500 dark:border-white/10 dark:bg-white/[0.04]"
                        />
                      </div>
                      <div>
                        <label className="mb-1.5 block font-semibold text-zinc-600 dark:text-zinc-300">
                          Arguments (space-separated)
                        </label>
                        <input
                          value={argsText}
                          onChange={(e) => setArgsText(e.target.value)}
                          placeholder="e.g. -y @agentclientprotocol/claude-agent-acp"
                          className="w-full rounded-xl border border-black/10 bg-black/[0.025] px-3 py-2.5 font-mono text-[12.5px] outline-none focus:border-orange-500 dark:border-white/10 dark:bg-white/[0.04]"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="mb-1.5 block font-semibold text-zinc-600 dark:text-zinc-300">
                        Default Working Directory (cwd)
                      </label>
                      <input
                        value={defaultCwd}
                        onChange={(e) => setDefaultCwd(e.target.value)}
                        placeholder="/path/to/workspace"
                        className="w-full rounded-xl border border-black/10 bg-black/[0.025] px-3 py-2.5 font-mono text-[12.5px] outline-none focus:border-orange-500 dark:border-white/10 dark:bg-white/[0.04]"
                      />
                    </div>

                    <div className="rounded-2xl border border-black/8 bg-black/[0.02] p-3.5 dark:border-white/8 dark:bg-white/[0.03]">
                      <div className="mb-2.5 flex items-center gap-2 font-semibold text-zinc-800 dark:text-zinc-100">
                        <Box className="h-4 w-4 text-blue-500" />
                        <span>Per-Session Container Isolation</span>
                      </div>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                            Execution Mode
                          </label>
                          <ThemedSelect<ContainerMode>
                            value={containerMode}
                            onChange={setContainerMode}
                            ariaLabel="Execution Mode"
                            menuWidthClass="w-full min-w-[240px]"
                            options={[
                              {
                                value: 'docker',
                                label: 'Separate Lightweight Docker Container',
                                description: 'Dedicated container per ACP session',
                              },
                              {
                                value: 'local',
                                label: 'Direct Process (No Container)',
                                description: 'Spawn directly inside host/control plane',
                              },
                            ]}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                            Session Image
                          </label>
                          <input
                            value={containerImage}
                            onChange={(e) => setContainerImage(e.target.value)}
                            disabled={containerMode !== 'docker'}
                            className="w-full rounded-xl border border-black/10 bg-white px-2.5 py-2 font-mono text-xs outline-none focus:border-orange-500 disabled:opacity-50 dark:border-white/10 dark:bg-zinc-900"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                            Memory Limit
                          </label>
                          <input
                            value={containerMemory}
                            onChange={(e) => setContainerMemory(e.target.value)}
                            disabled={containerMode !== 'docker'}
                            placeholder="512m"
                            className="w-full rounded-xl border border-black/10 bg-white px-2.5 py-2 font-mono text-xs outline-none focus:border-orange-500 disabled:opacity-50 dark:border-white/10 dark:bg-zinc-900"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                            CPU Limit
                          </label>
                          <input
                            value={containerCpus}
                            onChange={(e) => setContainerCpus(e.target.value)}
                            disabled={containerMode !== 'docker'}
                            placeholder="1"
                            className="w-full rounded-xl border border-black/10 bg-white px-2.5 py-2 font-mono text-xs outline-none focus:border-orange-500 disabled:opacity-50 dark:border-white/10 dark:bg-zinc-900"
                          />
                        </div>
                      </div>
                    </div>

                    <div className="rounded-2xl border border-black/8 bg-black/[0.02] p-3.5 dark:border-white/8 dark:bg-white/[0.03]">
                      <div className="mb-2 flex items-center justify-between">
                        <span className="font-semibold text-zinc-800 dark:text-zinc-100">
                          Active ACP Session Containers ({containers.length})
                        </span>
                        <button
                          type="button"
                          onClick={refreshContainers}
                          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-zinc-500 hover:bg-black/5 dark:text-zinc-400 dark:hover:bg-white/10"
                        >
                          <RefreshCw className="h-3 w-3" />
                          Refresh
                        </button>
                      </div>
                      {containers.length === 0 ? (
                        <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                          No active ACP session containers running. Starting a chat spawns a dedicated container automatically.
                        </div>
                      ) : (
                        <div className="space-y-1.5">
                          {containers.map((c) => (
                            <div
                              key={c.name}
                              className="flex items-center justify-between rounded-xl border border-black/8 bg-white/70 px-3 py-2 text-[11px] dark:border-white/8 dark:bg-black/30"
                            >
                              <div className="min-w-0">
                                <div className="truncate font-mono font-semibold text-zinc-800 dark:text-zinc-100">
                                  {c.name}
                                </div>
                                <div className="truncate text-zinc-500 dark:text-zinc-400">
                                  {c.image} • {c.status}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => setPendingStopContainer(c.name)}
                                className="rounded-lg px-2 py-1 font-medium text-rose-500 hover:bg-rose-500/10"
                              >
                                Stop
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {!creating && current && (
                      <div className="rounded-2xl border border-black/8 bg-black/[0.02] p-3.5 dark:border-white/8 dark:bg-white/[0.03]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <div className="font-semibold text-zinc-800 dark:text-zinc-100">
                              Binary Detection:{' '}
                              <span
                                className={
                                  current.detected ? 'text-emerald-500' : 'text-amber-500'
                                }
                              >
                                {current.detected ? `Found (${current.detectedPath})` : 'Not found in PATH'}
                              </span>
                            </div>
                            {current.installHint && (
                              <div className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                                {current.installHint}
                              </div>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={handleProbe}
                            disabled={probing}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-black/10 bg-white px-3 py-2 text-xs font-semibold transition hover:bg-black/5 disabled:opacity-50 dark:border-white/12 dark:bg-white/[0.08] dark:hover:bg-white/[0.14]"
                          >
                            {probing ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-orange-500" />
                            ) : (
                              <Activity className="h-3.5 w-3.5 text-orange-500" />
                            )}
                            Test ACP Handshake
                          </button>
                        </div>

                        {probeResult && (
                          <motion.div
                            initial={{ opacity: 0, y: 4 }}
                            animate={{ opacity: 1, y: 0 }}
                            className={`mt-3 rounded-xl border p-3 ${
                              probeResult.ok
                                ? 'border-emerald-500/30 bg-emerald-500/10'
                                : 'border-rose-500/30 bg-rose-500/10'
                            }`}
                          >
                            <div className="flex items-center gap-2 font-semibold">
                              {probeResult.ok ? (
                                <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                              ) : (
                                <XCircle className="h-4 w-4 text-rose-500" />
                              )}
                              <span>
                                {probeResult.ok
                                  ? `Handshake OK in ${probeResult.durationMs}ms (ACP v${probeResult.protocolVersion})`
                                  : `Handshake Failed (${probeResult.durationMs}ms)`}
                              </span>
                            </div>
                            {probeResult.agentInfo && (
                              <div className="mt-1 font-mono text-[11px] text-zinc-600 dark:text-zinc-300">
                                Agent: {probeResult.agentInfo.title || probeResult.agentInfo.name}{' '}
                                {probeResult.agentInfo.version ? `v${probeResult.agentInfo.version}` : ''}
                              </div>
                            )}
                            {probeResult.error && (
                              <div className="mt-1 font-mono text-[11px] text-rose-600 dark:text-rose-300">
                                {probeResult.error}
                              </div>
                            )}
                          </motion.div>
                        )}
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div>
                        <label className="mb-1.5 block font-semibold text-zinc-600 dark:text-zinc-300">
                          Base URL
                        </label>
                        <input
                          value={baseUrl}
                          onChange={(e) => setBaseUrl(e.target.value)}
                          placeholder="http://localhost:11434/v1"
                          className="w-full rounded-xl border border-black/10 bg-black/[0.025] px-3 py-2.5 font-mono text-[12.5px] outline-none focus:border-orange-500 dark:border-white/10 dark:bg-white/[0.04]"
                        />
                      </div>
                      <div>
                        <label className="mb-1.5 block font-semibold text-zinc-600 dark:text-zinc-300">
                          API Key (optional for local Ollama)
                        </label>
                        <input
                          type="password"
                          value={apiKey}
                          onChange={(e) => setApiKey(e.target.value)}
                          placeholder="sk-..."
                          className="w-full rounded-xl border border-black/10 bg-black/[0.025] px-3 py-2.5 font-mono text-[12.5px] outline-none focus:border-orange-500 dark:border-white/10 dark:bg-white/[0.04]"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div>
                        <label className="mb-1.5 block font-semibold text-zinc-600 dark:text-zinc-300">
                          Models (comma-separated)
                        </label>
                        <input
                          value={modelsText}
                          onChange={(e) => setModelsText(e.target.value)}
                          placeholder="gpt-4o, llama3.2, qwen2.5-coder"
                          className="w-full rounded-xl border border-black/10 bg-black/[0.025] px-3 py-2.5 font-mono text-[12.5px] outline-none focus:border-orange-500 dark:border-white/10 dark:bg-white/[0.04]"
                        />
                      </div>
                      <div>
                        <label className="mb-1.5 block font-semibold text-zinc-600 dark:text-zinc-300">
                          Default Model
                        </label>
                        <input
                          value={defaultModel}
                          onChange={(e) => setDefaultModel(e.target.value)}
                          placeholder="gpt-4o"
                          className="w-full rounded-xl border border-black/10 bg-black/[0.025] px-3 py-2.5 font-mono text-[12.5px] outline-none focus:border-orange-500 dark:border-white/10 dark:bg-white/[0.04]"
                        />
                      </div>
                    </div>
                  </>
                )}

                {feedback && (
                  <div className="rounded-xl bg-emerald-500/10 px-3 py-2 font-medium text-emerald-600 dark:text-emerald-400">
                    {feedback}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--cgpt-border)] px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-3.5">
                <div>
                  {!creating && current && !current.builtIn && (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteHarness(true)}
                      className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium text-rose-500 transition hover:bg-rose-500/10"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Delete
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {!creating && current && (
                    <button
                      type="button"
                      onClick={() => {
                        onUseHarness(current);
                        onClose();
                      }}
                      className="rounded-xl border border-black/10 px-3.5 py-2 text-xs font-semibold transition hover:bg-black/5 dark:border-white/12 dark:hover:bg-white/10"
                    >
                      Use in Current Chat
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleSave}
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[var(--cgpt-text)] px-4 py-2 text-xs font-semibold text-[var(--cgpt-bg)] transition hover:opacity-85 disabled:opacity-50"
                  >
                    {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                    {creating ? 'Create Provider' : 'Save Changes'}
                  </button>
                </div>
              </div>
            </div>
          </motion.div>

          <ConfirmDialog
            open={confirmDeleteHarness}
            title="Delete provider?"
            description={
              current
                ? `Remove "${current.name}" from your configured harnesses and endpoints?`
                : ''
            }
            confirmLabel="Delete"
            destructive
            onCancel={() => setConfirmDeleteHarness(false)}
            onConfirm={async () => {
              setConfirmDeleteHarness(false);
              await handleDelete();
            }}
          />

          <ConfirmDialog
            open={Boolean(pendingStopContainer)}
            title="Stop session container?"
            description={
              pendingStopContainer
                ? `Force stop and remove container "${pendingStopContainer}"? Any active ACP turn inside it will terminate.`
                : ''
            }
            confirmLabel="Stop Container"
            destructive
            onCancel={() => setPendingStopContainer(null)}
            onConfirm={async () => {
              const nameToStop = pendingStopContainer;
              setPendingStopContainer(null);
              if (nameToStop) {
                await killContainer(nameToStop);
                refreshContainers();
              }
            }}
          />
        </motion.div>
      )}
    </AnimatePresence>
  );
}
