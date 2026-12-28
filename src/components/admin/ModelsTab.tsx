import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ChevronDown,
  Loader2,
  Pencil,
  Plus,
  ScanSearch,
  Search,
  SlidersHorizontal,
  Trash2,
  RotateCcw,
  X,
} from 'lucide-react';
import {
  MODEL_ICON_OPTIONS,
  THINKING_LEVEL_ORDER,
  groupModelsByProvider,
  resolveModelProviderGroup,
  sortThinkingLevels,
} from '../../../shared/model-providers';
import type {
  ModelAccessScope,
  ModelEntry,
  ModelIconKey,
  PermissionPolicy,
  ProviderAccount,
  ProviderConfig,
  ThinkingLevel,
} from '../../../shared/types';
import {
  adminBulkDeleteModels,
  adminBulkUpdateModels,
  adminDeleteModel,
  adminSaveModel,
  adminScanProviderModels,
  adminResetModel,
  previewFormattedModelName,
  previewModelIcon,
} from '../../lib/api';
import { notifySaved } from '../../lib/toast';
import { ModelIcon } from '../ModelIcon';
import { ThemedSelect } from '../ThemedSelect';
import {
  ADMIN_BADGE,
  ADMIN_BTN,
  ADMIN_CARD,
  ADMIN_INPUT,
  ADMIN_TEXTAREA,
  AdminCheckbox,
  MODEL_ACCESS_OPTIONS,
} from './adminUi';

const THINKING_LEVELS = THINKING_LEVEL_ORDER;

function formatThinkingOptionLabel(lvl: ThinkingLevel): string {
  return lvl === 'xhigh' ? 'XHigh' : lvl;
}

interface ModelsTabProps {
  providers: ProviderConfig[];
  models: ModelEntry[];
  accounts: ProviderAccount[];
  onReload: () => Promise<void>;
  onModelsUpdated: () => Promise<void>;
  onConfirm: (opts: {
    title: string;
    description: string;
    label: string;
    run: () => Promise<void>;
  }) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

export function ModelsTab({
  providers,
  models,
  accounts,
  onReload,
  onModelsUpdated,
  onConfirm,
  onDirtyChange,
}: ModelsTabProps) {
  const [providerFilter, setProviderFilter] = useState<string>('all');
  const [accessFilter, setAccessFilter] = useState<ModelAccessScope | 'all_scopes'>('all_scopes');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const [showAddDrawer, setShowAddDrawer] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanNote, setScanNote] = useState<string | null>(null);
  const [overwriteEdited, setOverwriteEdited] = useState(false);

  // Add model form
  const [addProviderId, setAddProviderId] = useState<string>(providers[0]?.id || 'ensemble-sandbox');
  const [rawModelId, setRawModelId] = useState('');
  const [customDisplayName, setCustomDisplayName] = useState('');
  const [customIconKey, setCustomIconKey] = useState<ModelIconKey | 'auto'>('auto');
  const [modelProviderGroup, setModelProviderGroup] = useState('');
  const [modelDescription, setModelDescription] = useState('');
  const [modelAccessScope, setModelAccessScope] = useState<ModelAccessScope>('all');
  const [modelSystemPrompt, setModelSystemPrompt] = useState('');
  const [modelTemperature, setModelTemperature] = useState('');
  const [modelContextWindow, setModelContextWindow] = useState('');
  const [modelThinkingLevels, setModelThinkingLevels] = useState<ThinkingLevel[]>([
    'low',
    'medium',
    'high',
  ]);
  const [modelDefaultThinking, setModelDefaultThinking] = useState<ThinkingLevel>('medium');
  const [modelAccountId, setModelAccountId] = useState('');
  const [modelDefaultPerm, setModelDefaultPerm] = useState<PermissionPolicy | ''>('');
  const [modelMaxPerm, setModelMaxPerm] = useState<PermissionPolicy | ''>('');

  // Inline single-model full edit
  const [editingModel, setEditingModel] = useState<{
    id: string;
    displayName: string;
    providerGroup: string;
    description: string;
    temperature: string;
    systemPrompt: string;
    contextWindowTokens: string;
    thinkingLevels: ThinkingLevel[];
    defaultThinkingLevel: ThinkingLevel | '';
    defaultPermissionPolicy: PermissionPolicy | '';
    maxPermissionPolicy: PermissionPolicy | '';
  } | null>(null);

  // Bulk edit controls
  const [bulkIcon, setBulkIcon] = useState<ModelIconKey | '__keep__'>('__keep__');
  const [bulkAccess, setBulkAccess] = useState<ModelAccessScope | '__keep__'>('__keep__');
  const [bulkGroupInput, setBulkGroupInput] = useState('');
  const [showBulkSpecs, setShowBulkSpecs] = useState(false);
  const [bulkDescription, setBulkDescription] = useState('');
  const [bulkTemperature, setBulkTemperature] = useState('');
  const [bulkSystemPrompt, setBulkSystemPrompt] = useState('');
  const [bulkContextWindow, setBulkContextWindow] = useState('');
  const [bulkThinkingLevels, setBulkThinkingLevels] = useState<ThinkingLevel[]>([]);
  const [bulkDefaultThinking, setBulkDefaultThinking] = useState<ThinkingLevel | ''>('');
  const [bulkDefaultPerm, setBulkDefaultPerm] = useState<PermissionPolicy | '' | '__keep__'>('__keep__');
  const [bulkMaxPerm, setBulkMaxPerm] = useState<PermissionPolicy | '' | '__keep__'>('__keep__');
  const [bulkBusy, setBulkBusy] = useState(false);

  useEffect(() => {
    const dirty = Boolean(editingModel || (showAddDrawer && rawModelId.trim().length > 0));
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [editingModel, showAddDrawer, rawModelId, onDirtyChange]);

  const iconOptionsWithIcons = useMemo(
    () =>
      MODEL_ICON_OPTIONS.map((opt) => ({
        value: opt.value,
        label: opt.label,
        icon: <ModelIcon iconKey={opt.value} className="h-3.5 w-3.5" />,
      })),
    []
  );

  const providerMap = useMemo(() => new Map(providers.map((p) => [p.id, p])), [providers]);

  const filteredModels = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return models.filter((m) => {
      if (providerFilter !== 'all' && m.providerId !== providerFilter) return false;
      if (accessFilter !== 'all_scopes' && m.accessScope !== accessFilter) return false;
      if (!q) return true;
      const groupLabel = resolveModelProviderGroup(m).label.toLowerCase();
      const provName = providerMap.get(m.providerId)?.name.toLowerCase() ?? '';
      return (
        m.displayName.toLowerCase().includes(q) ||
        m.rawModelId.toLowerCase().includes(q) ||
        groupLabel.includes(q) ||
        provName.includes(q)
      );
    });
  }, [models, providerFilter, accessFilter, searchQuery, providerMap]);

  const groupedModels = useMemo(() => groupModelsByProvider(filteredModels), [filteredModels]);

  const visibleIds = useMemo(() => filteredModels.map((m) => m.id), [filteredModels]);
  const allVisibleSelected =
    visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id));

  const toggleSelectId = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectGroup = (groupModelIds: string[]) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const everySelected = groupModelIds.every((id) => next.has(id));
      for (const id of groupModelIds) {
        if (everySelected) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const id of visibleIds) next.delete(id);
      } else {
        for (const id of visibleIds) next.add(id);
      }
      return next;
    });
  };

  const handleScan = async () => {
    const targets =
      providerFilter !== 'all'
        ? providers.filter((p) => p.id === providerFilter)
        : providers.filter((p) => p.enabled);
    if (targets.length === 0) return;
    setScanning(true);
    setScanNote(null);
    try {
      let totalAdded = 0;
      const errors: string[] = [];
      for (const p of targets) {
        try {
          const res = await adminScanProviderModels(p.id, overwriteEdited);
          totalAdded += res.added.length;
          if (res.error) errors.push(`${p.name}: ${res.error}`);
        } catch (err) {
          errors.push(`${p.name}: ${err instanceof Error ? err.message : 'Scan failed'}`);
        }
      }
      await onReload();
      await onModelsUpdated();
      setScanNote(
        errors.length > 0
          ? `Scanned ${totalAdded} model(s). Notes: ${errors.join(' · ')}`
          : `Scanned ${totalAdded} model(s) with automatic brand logos & provider groups.`
      );
      notifySaved('Models refreshed');
    } finally {
      setScanning(false);
    }
  };

  const handleAddModel = async () => {
    const targetProviderId =
      providerFilter !== 'all' ? providerFilter : addProviderId || providers[0]?.id;
    if (!targetProviderId || !rawModelId.trim()) return;
    const parsedTemp = modelTemperature.trim() === '' ? undefined : Number(modelTemperature);
    const parsedCtx = modelContextWindow.trim() === '' ? undefined : Number(modelContextWindow);
    await adminSaveModel({
      rawModelId: rawModelId.trim(),
      providerId: targetProviderId,
      accountId: targetProviderId === 'ensemble-sandbox' ? modelAccountId || null : undefined,
      displayName: customDisplayName.trim() || undefined,
      iconKey: customIconKey === 'auto' ? undefined : customIconKey,
      providerGroup: modelProviderGroup.trim() || null,
      description: modelDescription.trim() || undefined,
      accessScope: modelAccessScope,
      enabled: modelAccessScope !== 'hidden',
      systemPrompt: modelSystemPrompt.trim() || undefined,
      temperature: Number.isFinite(parsedTemp) ? parsedTemp : undefined,
      contextWindowTokens:
        parsedCtx !== undefined && Number.isFinite(parsedCtx) && parsedCtx > 0
          ? Math.round(parsedCtx)
          : undefined,
      thinkingLevels:
        modelThinkingLevels.length > 0 ? sortThinkingLevels(modelThinkingLevels) : null,
      defaultThinkingLevel:
        modelDefaultThinking && modelThinkingLevels.includes(modelDefaultThinking)
          ? modelDefaultThinking
          : modelThinkingLevels[0] ?? null,
      defaultPermissionPolicy: modelDefaultPerm || null,
      maxPermissionPolicy: modelMaxPerm || null,
      source: 'manual',
    });
    setRawModelId('');
    setCustomDisplayName('');
    setCustomIconKey('auto');
    setModelProviderGroup('');
    setModelDescription('');
    setModelAccessScope('all');
    setModelSystemPrompt('');
    setModelTemperature('');
    setModelContextWindow('');
    setModelAccountId('');
    setModelDefaultPerm('');
    setModelMaxPerm('');
    setShowAddDrawer(false);
    await onReload();
    await onModelsUpdated();
    notifySaved('Model added');
  };

  const applyBulkPatch = async (
    patch: Parameters<typeof adminBulkUpdateModels>[1],
    toastMessage: string
  ) => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setBulkBusy(true);
    try {
      await adminBulkUpdateModels(ids, patch);
      await onReload();
      await onModelsUpdated();
      notifySaved(toastMessage);
    } finally {
      setBulkBusy(false);
    }
  };

  const previewName = customDisplayName.trim() || previewFormattedModelName(rawModelId);
  const previewIcon = customIconKey === 'auto' ? previewModelIcon(rawModelId) : customIconKey;
  const effectiveAddProviderId =
    providerFilter !== 'all' ? providerFilter : addProviderId || providers[0]?.id || 'ensemble-sandbox';
  const addProviderAccounts = accounts.filter((a) => a.providerId === effectiveAddProviderId);

  return (
    <div className="space-y-4">
      {/* Top Normalized Toolbar */}
      <div className={`${ADMIN_CARD} space-y-3`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[var(--cgpt-text)]">
              Model Catalog, Logos &amp; Permissions ({filteredModels.length}/{models.length})
            </h3>
            <p className="mt-0.5 text-xs text-[var(--cgpt-text-muted)]">
              Group models by lab, assign icons, set access, or bulk-edit settings.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex h-8 items-center gap-1.5 text-xs text-[var(--cgpt-text-secondary)]">
              <AdminCheckbox
                checked={overwriteEdited}
                onChange={() => setOverwriteEdited((v) => !v)}
                ariaLabel="Scan also overwrites edited models"
              />
              <span>Overwrite edited</span>
            </div>
            <button
              type="button"
              onClick={handleScan}
              disabled={scanning}
              className={ADMIN_BTN.secondary}
            >
              {scanning ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ScanSearch className="h-3.5 w-3.5" />
              )}
              <span>Scan Models</span>
            </button>
            <button
              type="button"
              onClick={() => setShowAddDrawer((v) => !v)}
              className={ADMIN_BTN.primary}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{showAddDrawer ? 'Close Form' : 'Add Model'}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
          <div className="relative sm:col-span-5">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--cgpt-text-muted)]" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter models by name, ID, lab, or provider..."
              className={`${ADMIN_INPUT} pl-8 pr-7`}
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--cgpt-text-muted)] hover:text-[var(--cgpt-text)]"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <div className="sm:col-span-3">
            <ThemedSelect
              size="sm"
              ariaLabel="Filter by harness provider"
              value={providerFilter}
              onChange={setProviderFilter}
              options={[
                { value: 'all', label: `All Providers (${models.length})` },
                ...providers.map((p) => ({
                  value: p.id,
                  label: p.name,
                  icon: (
                    <ModelIcon
                      iconKey={previewModelIcon(`${p.id} ${p.name}`)}
                      className="h-3.5 w-3.5"
                    />
                  ),
                })),
              ]}
            />
          </div>

          <div className="sm:col-span-2">
            <ThemedSelect<ModelAccessScope | 'all_scopes'>
              size="sm"
              ariaLabel="Filter by permission"
              value={accessFilter}
              onChange={setAccessFilter}
              options={[
                { value: 'all_scopes', label: 'All Permissions' },
                ...MODEL_ACCESS_OPTIONS,
              ]}
            />
          </div>

          <div className="flex items-center justify-end sm:col-span-2">
            <button
              type="button"
              onClick={toggleSelectAllVisible}
              disabled={visibleIds.length === 0}
              className={`${ADMIN_BTN.secondary} w-full`}
            >
              <AdminCheckbox
                checked={allVisibleSelected}
                indeterminate={selectedIds.size > 0 && !allVisibleSelected}
                onChange={toggleSelectAllVisible}
                ariaLabel="Select all visible models"
              />
              <span>{allVisibleSelected ? 'Deselect All' : 'Select All'}</span>
            </button>
          </div>
        </div>

        {scanNote && (
          <div className="rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-3 py-2 text-xs text-[var(--cgpt-text-secondary)]">
            {scanNote}
          </div>
        )}
      </div>

      {/* Add Model Drawer */}
      <AnimatePresence initial={false}>
        {showAddDrawer && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 400, damping: 34 }}
            className="overflow-hidden"
          >
            <div className={`${ADMIN_CARD} space-y-3`}>
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold text-[var(--cgpt-text)]">Add Custom Model</h4>
                {rawModelId.trim() && (
                  <div className="flex items-center gap-2 text-xs text-[var(--cgpt-text-secondary)]">
                    <ModelIcon iconKey={previewIcon} className="h-4 w-4" />
                    <span className="font-medium text-[var(--cgpt-text)]">{previewName}</span>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
                {providerFilter === 'all' && (
                  <ThemedSelect
                    size="sm"
                    ariaLabel="Target provider"
                    value={addProviderId}
                    onChange={setAddProviderId}
                    options={providers.map((p) => ({ value: p.id, label: p.name }))}
                  />
                )}
                <input
                  value={rawModelId}
                  onChange={(e) => setRawModelId(e.target.value)}
                  placeholder="Raw Model ID (e.g. glm-4.5)"
                  className={`${ADMIN_INPUT} font-mono`}
                />
                <input
                  value={customDisplayName}
                  onChange={(e) => setCustomDisplayName(e.target.value)}
                  placeholder={previewName || 'Auto display name'}
                  className={ADMIN_INPUT}
                />
                <ThemedSelect
                  size="sm"
                  ariaLabel="Model Icon"
                  value={customIconKey}
                  onChange={(v) => setCustomIconKey(v as ModelIconKey | 'auto')}
                  options={[
                    {
                      value: 'auto',
                      label: `Auto (${previewModelIcon(rawModelId)})`,
                      icon: <ModelIcon iconKey={previewModelIcon(rawModelId)} className="h-3.5 w-3.5" />,
                    },
                    ...iconOptionsWithIcons,
                  ]}
                />
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
                <ThemedSelect<ModelAccessScope>
                  size="sm"
                  ariaLabel="Model permission"
                  value={modelAccessScope}
                  onChange={setModelAccessScope}
                  options={MODEL_ACCESS_OPTIONS}
                />
                <input
                  value={modelProviderGroup}
                  onChange={(e) => setModelProviderGroup(e.target.value)}
                  placeholder="Group override (optional)"
                  className={ADMIN_INPUT}
                />
                <input
                  value={modelDescription}
                  onChange={(e) => setModelDescription(e.target.value)}
                  placeholder="Description (shown in model picker)"
                  className={ADMIN_INPUT}
                />
                <input
                  type="number"
                  min={0}
                  max={2}
                  step={0.1}
                  value={modelTemperature}
                  onChange={(e) => setModelTemperature(e.target.value)}
                  placeholder="Temperature (0.0 - 2.0)"
                  className={ADMIN_INPUT}
                />
                <input
                  value={modelSystemPrompt}
                  onChange={(e) => setModelSystemPrompt(e.target.value)}
                  placeholder="Optional system prompt"
                  className={ADMIN_INPUT}
                />
                <input
                  type="number"
                  min={1024}
                  step={1024}
                  value={modelContextWindow}
                  onChange={(e) => setModelContextWindow(e.target.value)}
                  placeholder="Context window tokens (optional)"
                  className={ADMIN_INPUT}
                />
                <ThemedSelect<PermissionPolicy | ''>
                  size="sm"
                  ariaLabel="Default tool permission policy"
                  value={modelDefaultPerm}
                  onChange={(v) => setModelDefaultPerm(v as PermissionPolicy | '')}
                  options={[
                    { value: '', label: 'Perm Default: Inherit Provider' },
                    { value: 'ask', label: 'Perm Default: Ask' },
                    { value: 'auto-read', label: 'Perm Default: Auto reads' },
                    { value: 'auto-all', label: 'Perm Default: Auto all' },
                  ]}
                />
                <ThemedSelect<PermissionPolicy | ''>
                  size="sm"
                  ariaLabel="Max tool permission policy"
                  value={modelMaxPerm}
                  onChange={(v) => setModelMaxPerm(v as PermissionPolicy | '')}
                  options={[
                    { value: '', label: 'Perm Cap: Inherit Provider' },
                    { value: 'auto-all', label: 'Perm Cap: Up to Auto all' },
                    { value: 'auto-read', label: 'Perm Cap: Auto reads' },
                    { value: 'ask', label: 'Perm Cap: Ask only' },
                  ]}
                />
              </div>

              {effectiveAddProviderId === 'ensemble-sandbox' && addProviderAccounts.length > 0 && (
                <div className="max-w-md">
                  <ThemedSelect
                    size="sm"
                    value={modelAccountId}
                    onChange={setModelAccountId}
                    options={[
                      { value: '', label: 'API Route: Auto (Priority & Failover)' },
                      ...addProviderAccounts
                        .filter((a) => a.baseUrl || a.hasApiKey)
                        .map((a) => ({
                          value: a.id,
                          label: `API: ${a.label}`,
                          description: a.baseUrl || undefined,
                        })),
                    ]}
                  />
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="text-[var(--cgpt-text-secondary)]">Thinking:</span>
                  {THINKING_LEVELS.map((lvl) => {
                    const active = modelThinkingLevels.includes(lvl);
                    return (
                      <button
                        key={lvl}
                        type="button"
                        onClick={() =>
                          setModelThinkingLevels((prev) =>
                            prev.includes(lvl) ? prev.filter((x) => x !== lvl) : [...prev, lvl]
                          )
                        }
                        className={`h-7 rounded-lg border px-2 capitalize transition ${
                          active
                            ? 'border-[var(--cgpt-text)] bg-[var(--cgpt-text)] text-[var(--cgpt-bg)]'
                            : 'border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface)]'
                        }`}
                      >
                        {formatThinkingOptionLabel(lvl)}
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-2">
                  {modelThinkingLevels.length > 0 && (
                    <div className="w-36">
                      <ThemedSelect<ThinkingLevel>
                        size="sm"
                        value={
                          modelDefaultThinking && modelThinkingLevels.includes(modelDefaultThinking)
                            ? modelDefaultThinking
                            : modelThinkingLevels[0]
                        }
                        onChange={setModelDefaultThinking}
                        options={modelThinkingLevels.map((lvl) => ({
                          value: lvl,
                          label: `Default: ${formatThinkingOptionLabel(lvl)}`,
                        }))}
                      />
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={!rawModelId.trim()}
                    onClick={handleAddModel}
                    className={ADMIN_BTN.primary}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Add Model</span>
                  </button>
                </div>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Bulk Action Bar (shown when 1+ models are checked) */}
      <AnimatePresence initial={false}>
        {selectedIds.size > 0 && (
          <motion.div
            initial={{ opacity: 0, y: -6, scale: 0.99 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.99 }}
            transition={{ type: 'spring', stiffness: 420, damping: 34 }}
            className="sticky top-0 z-20 rounded-xl border border-[var(--cgpt-text-secondary)]/30 bg-[var(--cgpt-popover)] p-3 shadow-lg"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-[var(--cgpt-text)]">
                <span className={ADMIN_BADGE.info}>{selectedIds.size} selected</span>
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="text-[11px] font-medium text-[var(--cgpt-text-muted)] underline-offset-2 hover:text-[var(--cgpt-text)] hover:underline"
                >
                  Clear
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="w-44">
                  <ThemedSelect<ModelIconKey | '__keep__'>
                    size="sm"
                    ariaLabel="Bulk set icon"
                    value={bulkIcon}
                    onChange={async (val) => {
                      if (val === '__keep__') return;
                      setBulkIcon('__keep__');
                      await applyBulkPatch({ iconKey: val }, `Updated icon on ${selectedIds.size} model(s)`);
                    }}
                    options={[
                      { value: '__keep__', label: 'Set Icon...' },
                      ...iconOptionsWithIcons,
                    ]}
                  />
                </div>

                <div className="w-44">
                  <ThemedSelect<ModelAccessScope | '__keep__'>
                    size="sm"
                    ariaLabel="Bulk set access permission"
                    value={bulkAccess}
                    onChange={async (val) => {
                      if (val === '__keep__') return;
                      setBulkAccess('__keep__');
                      await applyBulkPatch(
                        { accessScope: val },
                        `Updated permissions on ${selectedIds.size} model(s)`
                      );
                    }}
                    options={[
                      { value: '__keep__', label: 'Set Permission...' },
                      ...MODEL_ACCESS_OPTIONS,
                    ]}
                  />
                </div>

                <div className="flex items-center gap-1.5">
                  <input
                    value={bulkGroupInput}
                    onChange={(e) => setBulkGroupInput(e.target.value)}
                    placeholder="Group name (blank = Auto)"
                    className={`${ADMIN_INPUT} w-44`}
                  />
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() =>
                      applyBulkPatch(
                        { providerGroup: bulkGroupInput.trim() || null },
                        `Updated group on ${selectedIds.size} model(s)`
                      )
                    }
                    className={ADMIN_BTN.secondary}
                  >
                    Set Group
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setShowBulkSpecs((v) => !v)}
                  className={ADMIN_BTN.secondary}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span>More Settings</span>
                </button>

                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() => {
                    const count = selectedIds.size;
                    const ids = Array.from(selectedIds);
                    onConfirm({
                      title: `Delete ${count} selected model${count === 1 ? '' : 's'}?`,
                      description: `Permanently delete ${count} selected model entry${count === 1 ? '' : 's'}?`,
                      label: 'Delete Selected',
                      run: async () => {
                        await adminBulkDeleteModels(ids);
                        setSelectedIds(new Set());
                        await onReload();
                        await onModelsUpdated();
                        notifySaved(`Deleted ${count} model(s)`);
                      },
                    });
                  }}
                  className={ADMIN_BTN.danger}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Delete</span>
                </button>
              </div>
            </div>

            <AnimatePresence initial={false}>
              {showBulkSpecs && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ type: 'spring', stiffness: 400, damping: 34 }}
                  className="overflow-hidden"
                >
                  <div className="mt-3 grid grid-cols-1 gap-2.5 border-t border-[var(--cgpt-border)] pt-3 sm:grid-cols-3">
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                        Description
                      </label>
                      <div className="flex gap-1.5">
                        <input
                          value={bulkDescription}
                          onChange={(e) => setBulkDescription(e.target.value)}
                          placeholder="Picker description (blank clears)"
                          className={ADMIN_INPUT}
                        />
                        <button
                          type="button"
                          disabled={bulkBusy}
                          onClick={() =>
                            applyBulkPatch(
                              { description: bulkDescription.trim() || null },
                              'Applied description to selected models'
                            )
                          }
                          className={ADMIN_BTN.primary}
                        >
                          Apply
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                        Temperature
                      </label>
                      <div className="flex gap-1.5">
                        <input
                          type="number"
                          min={0}
                          max={2}
                          step={0.1}
                          value={bulkTemperature}
                          onChange={(e) => setBulkTemperature(e.target.value)}
                          placeholder="0.0 - 2.0"
                          className={ADMIN_INPUT}
                        />
                        <button
                          type="button"
                          disabled={bulkBusy}
                          onClick={() =>
                            applyBulkPatch(
                              {
                                temperature:
                                  bulkTemperature.trim() === '' ? null : Number(bulkTemperature),
                              },
                              'Applied temperature to selected models'
                            )
                          }
                          className={ADMIN_BTN.primary}
                        >
                          Apply
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                        System Prompt
                      </label>
                      <div className="flex gap-1.5">
                        <input
                          value={bulkSystemPrompt}
                          onChange={(e) => setBulkSystemPrompt(e.target.value)}
                          placeholder="System prompt (blank clears)"
                          className={ADMIN_INPUT}
                        />
                        <button
                          type="button"
                          disabled={bulkBusy}
                          onClick={() =>
                            applyBulkPatch(
                              { systemPrompt: bulkSystemPrompt.trim() || null },
                              'Applied system prompt to selected models'
                            )
                          }
                          className={ADMIN_BTN.primary}
                        >
                          Apply
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                        Context Window (tokens)
                      </label>
                      <div className="flex gap-1.5">
                        <input
                          type="number"
                          min={1024}
                          step={1024}
                          value={bulkContextWindow}
                          onChange={(e) => setBulkContextWindow(e.target.value)}
                          placeholder="Inherit (blank clears)"
                          className={ADMIN_INPUT}
                        />
                        <button
                          type="button"
                          disabled={bulkBusy}
                          onClick={() => {
                            const n =
                              bulkContextWindow.trim() === '' ? null : Number(bulkContextWindow);
                            return applyBulkPatch(
                              {
                                contextWindowTokens:
                                  n !== null && Number.isFinite(n) && n > 0 ? Math.round(n) : null,
                              },
                              'Applied context window to selected models'
                            );
                          }}
                          className={ADMIN_BTN.primary}
                        >
                          Apply
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                        Thinking Levels
                      </label>
                      <div className="flex flex-wrap items-center gap-1">
                        {THINKING_LEVELS.map((lvl) => {
                          const on = bulkThinkingLevels.includes(lvl);
                          return (
                            <button
                              key={lvl}
                              type="button"
                              onClick={() =>
                                setBulkThinkingLevels((prev) =>
                                  prev.includes(lvl)
                                    ? prev.filter((x) => x !== lvl)
                                    : [...prev, lvl]
                                )
                              }
                              className={`h-7 rounded-md border px-1.5 text-[10.5px] capitalize ${
                                on
                                  ? 'border-[var(--cgpt-text)] bg-[var(--cgpt-text)] text-[var(--cgpt-bg)]'
                                  : 'border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text-secondary)]'
                              }`}
                            >
                              {formatThinkingOptionLabel(lvl)}
                            </button>
                          );
                        })}
                        {bulkThinkingLevels.length > 0 && (
                          <div className="w-36">
                            <ThemedSelect
                              size="sm"
                              value={
                                bulkDefaultThinking &&
                                bulkThinkingLevels.includes(bulkDefaultThinking)
                                  ? bulkDefaultThinking
                                  : bulkThinkingLevels[0]
                              }
                              onChange={(val) =>
                                setBulkDefaultThinking(val as ThinkingLevel)
                              }
                              options={bulkThinkingLevels.map((lvl) => ({
                                value: lvl,
                                label: `Default: ${formatThinkingOptionLabel(lvl)}`,
                              }))}
                            />
                          </div>
                        )}
                        <button
                          type="button"
                          disabled={bulkBusy}
                          onClick={() =>
                            applyBulkPatch(
                              {
                                thinkingLevels:
                                  bulkThinkingLevels.length > 0
                                    ? sortThinkingLevels(bulkThinkingLevels)
                                    : null,
                                defaultThinkingLevel:
                                  bulkDefaultThinking &&
                                  bulkThinkingLevels.includes(bulkDefaultThinking)
                                    ? bulkDefaultThinking
                                    : bulkThinkingLevels[0] ?? null,
                              },
                              'Applied thinking levels to selected models'
                            )
                          }
                          className={ADMIN_BTN.primary}
                        >
                          Apply
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                        Default Tool Permission
                      </label>
                      <ThemedSelect<PermissionPolicy | '' | '__keep__'>
                        size="sm"
                        ariaLabel="Bulk set default permission"
                        value={bulkDefaultPerm}
                        onChange={async (val) => {
                          setBulkDefaultPerm('__keep__');
                          if (val === '__keep__') return;
                          await applyBulkPatch(
                            { defaultPermissionPolicy: val || null },
                            'Applied default tool permission to selected models'
                          );
                        }}
                        options={[
                          { value: '__keep__', label: 'Set Default Permission...' },
                          { value: '', label: 'Inherit Provider Default' },
                          { value: 'ask', label: 'Ask' },
                          { value: 'auto-read', label: 'Auto reads' },
                          { value: 'auto-all', label: 'Auto all' },
                        ]}
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                        Max Allowed Tool Permission
                      </label>
                      <ThemedSelect<PermissionPolicy | '' | '__keep__'>
                        size="sm"
                        ariaLabel="Bulk set max permission"
                        value={bulkMaxPerm}
                        onChange={async (val) => {
                          setBulkMaxPerm('__keep__');
                          if (val === '__keep__') return;
                          await applyBulkPatch(
                            { maxPermissionPolicy: val || null },
                            'Applied permission cap to selected models'
                          );
                        }}
                        options={[
                          { value: '__keep__', label: 'Set Permission Cap...' },
                          { value: '', label: 'Inherit Provider Cap' },
                          { value: 'auto-all', label: 'Up to Auto all' },
                          { value: 'auto-read', label: 'Cap at Auto reads' },
                          { value: 'ask', label: 'Force Ask only' },
                        ]}
                      />
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Grouped Models List */}
      {groupedModels.length === 0 ? (
        <div className={`${ADMIN_CARD} py-10 text-center text-xs text-[var(--cgpt-text-muted)]`}>
          No models match the current filter. Try scanning a provider or adding a model.
        </div>
      ) : (
        <div className="space-y-3">
          {groupedModels.map((group) => {
            const groupIds = group.models.map((m) => m.id);
            const selectedCount = groupIds.filter((id) => selectedIds.has(id)).length;
            const groupAllChecked = selectedCount === groupIds.length && groupIds.length > 0;
            const groupSomeChecked = selectedCount > 0 && !groupAllChecked;
            const isCollapsed = collapsedGroups.has(group.key);

            return (
              <div
                key={group.key}
                className="overflow-hidden rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/20"
              >
                {/* Group Header */}
                <div className="flex items-center justify-between gap-2 border-b border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/45 px-3.5 py-2.5">
                  <div className="flex items-center gap-2.5">
                    <AdminCheckbox
                      checked={groupAllChecked}
                      indeterminate={groupSomeChecked}
                      onChange={() => toggleSelectGroup(groupIds)}
                      ariaLabel={`Select all models in ${group.label}`}
                    />
                    <ModelIcon iconKey={group.iconKey} className="h-4 w-4 shrink-0" />
                    <span className="text-xs font-semibold text-[var(--cgpt-text)]">
                      {group.label}
                    </span>
                    <span className={ADMIN_BADGE.neutral}>{group.models.length}</span>
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      setCollapsedGroups((prev) => {
                        const next = new Set(prev);
                        if (next.has(group.key)) next.delete(group.key);
                        else next.add(group.key);
                        return next;
                      })
                    }
                    className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-bg)]"
                  >
                    <span>{isCollapsed ? 'Expand' : 'Collapse'}</span>
                    <ChevronDown
                      className={`h-3.5 w-3.5 transition-transform ${
                        isCollapsed ? '-rotate-90' : ''
                      }`}
                    />
                  </button>
                </div>

                {/* Group Model Rows */}
                {!isCollapsed && (
                  <div className="divide-y divide-[var(--cgpt-border)]/70">
                    {group.models.map((m) => {
                      const provName = providerMap.get(m.providerId)?.name || m.providerId;
                      const isSelected = selectedIds.has(m.id);
                      const isEditing = editingModel?.id === m.id;
                      const linkedAccount = m.accountId
                        ? accounts.find((a) => a.id === m.accountId)?.label
                        : null;

                      return (
                        <div
                          key={m.id}
                          className={`px-3.5 py-2.5 text-xs transition-colors ${
                            isSelected ? 'bg-[var(--cgpt-surface)]/45' : ''
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2.5">
                            <div className="flex min-w-0 flex-1 items-center gap-2.5">
                              <AdminCheckbox
                                checked={isSelected}
                                onChange={() => toggleSelectId(m.id)}
                                ariaLabel={`Select ${m.displayName}`}
                              />
                              <ModelIcon iconKey={m.iconKey} className="h-4 w-4 shrink-0" />
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="truncate font-medium text-[var(--cgpt-text)]">
                                    {m.displayName}
                                  </span>
                                  {linkedAccount && (
                                    <span className={ADMIN_BADGE.neutral}>{linkedAccount}</span>
                                  )}
                                  {typeof m.temperature === 'number' && (
                                    <span className={ADMIN_BADGE.neutral}>temp {m.temperature}</span>
                                  )}
                                  {typeof m.contextWindowTokens === 'number' && m.contextWindowTokens > 0 && (
                                    <span className={ADMIN_BADGE.neutral}>
                                      {Math.round(m.contextWindowTokens / 1000)}k ctx
                                    </span>
                                  )}
                                  {m.thinkingLevels && m.thinkingLevels.length > 0 && (
                                    <span className={ADMIN_BADGE.neutral}>
                                      thinking: {m.thinkingLevels.join('/')}
                                    </span>
                                  )}
                                  {m.defaultPermissionPolicy && (
                                    <span className={ADMIN_BADGE.info}>
                                      perm: {m.defaultPermissionPolicy}
                                    </span>
                                  )}
                                  {m.maxPermissionPolicy && m.maxPermissionPolicy !== 'auto-all' && (
                                    <span className={ADMIN_BADGE.warning}>
                                      cap: {m.maxPermissionPolicy}
                                    </span>
                                  )}
                                </div>
                                <div className="truncate font-mono text-[11px] text-[var(--cgpt-text-muted)]">
                                  {m.rawModelId} · {provName} · {m.source}
                                  {m.customized ? ' · edited' : ''}
                                </div>
                                {m.description && (
                                  <div className="mt-0.5 line-clamp-1 text-[11px] text-[var(--cgpt-text-secondary)]">
                                    {m.description}
                                  </div>
                                )}
                              </div>
                            </div>

                            {/* Normalized Row Controls */}
                            <div className="flex flex-wrap items-center gap-1.5">
                              <div className="w-40">
                                <ThemedSelect<ModelIconKey>
                                  size="sm"
                                  ariaLabel={`Icon for ${m.displayName}`}
                                  value={m.iconKey}
                                  onChange={async (iconKey) => {
                                    await adminSaveModel({ ...m, iconKey });
                                    await onReload();
                                    await onModelsUpdated();
                                    notifySaved(`Updated icon for ${m.displayName}`);
                                  }}
                                  options={iconOptionsWithIcons}
                                />
                              </div>

                              <div className="w-36">
                                <ThemedSelect<ModelAccessScope>
                                  size="sm"
                                  ariaLabel={`Permission for ${m.displayName}`}
                                  value={m.accessScope}
                                  onChange={async (accessScope) => {
                                    await adminSaveModel({
                                      ...m,
                                      accessScope,
                                      enabled: accessScope !== 'hidden',
                                    });
                                    await onReload();
                                    await onModelsUpdated();
                                    notifySaved(`Updated access for ${m.displayName}`);
                                  }}
                                  options={MODEL_ACCESS_OPTIONS}
                                />
                              </div>

                              <button
                                type="button"
                                onClick={() =>
                                  setEditingModel(
                                    isEditing
                                      ? null
                                      : {
                                          id: m.id,
                                          displayName: m.displayName,
                                          providerGroup: m.providerGroup ?? '',
                                          description: m.description ?? '',
                                          temperature:
                                            typeof m.temperature === 'number'
                                              ? String(m.temperature)
                                              : '',
                                          systemPrompt: m.systemPrompt ?? '',
                                          contextWindowTokens: m.contextWindowTokens
                                            ? String(m.contextWindowTokens)
                                            : '',
                                          thinkingLevels: sortThinkingLevels(
                                            m.thinkingLevels ?? []
                                          ),
                                          defaultThinkingLevel: m.defaultThinkingLevel ?? '',
                                          defaultPermissionPolicy: m.defaultPermissionPolicy ?? '',
                                          maxPermissionPolicy: m.maxPermissionPolicy ?? '',
                                        }
                                  )
                                }
                                title="Edit model details"
                                className={ADMIN_BTN.icon}
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>

                              {m.customized && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onConfirm({
                                      title: 'Reset to stock?',
                                      description: `Discard your edits to "${m.displayName}" (name, icon, prompt, limits)? Visibility is kept.`,
                                      label: 'Reset',
                                      run: async () => {
                                        await adminResetModel(m.id);
                                        await onReload();
                                        await onModelsUpdated();
                                      },
                                    })
                                  }
                                  title="Reset to stock"
                                  aria-label="Reset to stock"
                                  className={ADMIN_BTN.icon}
                                >
                                  <RotateCcw className="h-3.5 w-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  onConfirm({
                                    title: 'Remove model?',
                                    description: `Remove "${m.displayName}" from Ensemble?`,
                                    label: 'Remove',
                                    run: async () => {
                                      await adminDeleteModel(m.id);
                                      await onReload();
                                      await onModelsUpdated();
                                    },
                                  })
                                }
                                title="Remove model"
                                className={ADMIN_BTN.iconDanger}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>

                          {/* Single Model Inline Editor */}
                          <AnimatePresence initial={false}>
                            {isEditing && editingModel && (
                              <motion.div
                                initial={{ height: 0, opacity: 0 }}
                                animate={{ height: 'auto', opacity: 1 }}
                                exit={{ height: 0, opacity: 0 }}
                                transition={{ type: 'spring', stiffness: 400, damping: 34 }}
                                className="overflow-hidden"
                              >
                                <div className="mt-2.5 space-y-2.5 border-t border-[var(--cgpt-border)]/70 pt-2.5">
                                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                                    <div>
                                      <label className="mb-1 block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                                        Display Name
                                      </label>
                                      <input
                                        value={editingModel.displayName}
                                        onChange={(e) =>
                                          setEditingModel({
                                            ...editingModel,
                                            displayName: e.target.value,
                                          })
                                        }
                                        className={ADMIN_INPUT}
                                      />
                                    </div>
                                    <div>
                                      <label className="mb-1 block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                                        Provider Group Override
                                      </label>
                                      <input
                                        value={editingModel.providerGroup}
                                        onChange={(e) =>
                                          setEditingModel({
                                            ...editingModel,
                                            providerGroup: e.target.value,
                                          })
                                        }
                                        placeholder="Auto group (blank for auto)"
                                        className={ADMIN_INPUT}
                                      />
                                    </div>
                                    <div>
                                      <label className="mb-1 block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                                        Temperature
                                      </label>
                                      <input
                                        type="number"
                                        min={0}
                                        max={2}
                                        step={0.1}
                                        value={editingModel.temperature}
                                        onChange={(e) =>
                                          setEditingModel({
                                            ...editingModel,
                                            temperature: e.target.value,
                                          })
                                        }
                                        placeholder="Default"
                                        className={ADMIN_INPUT}
                                      />
                                    </div>
                                    <div>
                                      <label className="mb-1 block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                                        Context Window (tokens)
                                      </label>
                                      <input
                                        type="number"
                                        min={1024}
                                        step={1024}
                                        value={editingModel.contextWindowTokens}
                                        onChange={(e) =>
                                          setEditingModel({
                                            ...editingModel,
                                            contextWindowTokens: e.target.value,
                                          })
                                        }
                                        placeholder="Inherit provider/default"
                                        className={ADMIN_INPUT}
                                      />
                                    </div>
                                    <div>
                                      <label className="mb-1 block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                                        Default Tool Permission
                                      </label>
                                      <ThemedSelect<PermissionPolicy | ''>
                                        size="sm"
                                        value={editingModel.defaultPermissionPolicy}
                                        onChange={(v) =>
                                          setEditingModel({
                                            ...editingModel,
                                            defaultPermissionPolicy: v as PermissionPolicy | '',
                                          })
                                        }
                                        options={[
                                          { value: '', label: 'Inherit Provider' },
                                          { value: 'ask', label: 'Ask' },
                                          { value: 'auto-read', label: 'Auto reads' },
                                          { value: 'auto-all', label: 'Auto all' },
                                        ]}
                                      />
                                    </div>
                                    <div>
                                      <label className="mb-1 block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                                        Max Tool Permission Cap
                                      </label>
                                      <ThemedSelect<PermissionPolicy | ''>
                                        size="sm"
                                        value={editingModel.maxPermissionPolicy}
                                        onChange={(v) =>
                                          setEditingModel({
                                            ...editingModel,
                                            maxPermissionPolicy: v as PermissionPolicy | '',
                                          })
                                        }
                                        options={[
                                          { value: '', label: 'Inherit Provider' },
                                          { value: 'auto-all', label: 'Up to Auto all' },
                                          { value: 'auto-read', label: 'Cap at Auto reads' },
                                          { value: 'ask', label: 'Force Ask only' },
                                        ]}
                                      />
                                    </div>
                                  </div>

                                  <div>
                                    <label className="mb-1 block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                                      Description
                                    </label>
                                    <input
                                      value={editingModel.description}
                                      onChange={(e) =>
                                        setEditingModel({
                                          ...editingModel,
                                          description: e.target.value,
                                        })
                                      }
                                      placeholder="Short description shown under the model in the picker"
                                      className={ADMIN_INPUT}
                                    />
                                  </div>

                                  <div>
                                    <label className="mb-1 block text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
                                      System Prompt
                                    </label>
                                    <textarea
                                      rows={2}
                                      value={editingModel.systemPrompt}
                                      onChange={(e) =>
                                        setEditingModel({
                                          ...editingModel,
                                          systemPrompt: e.target.value,
                                        })
                                      }
                                      placeholder="Optional model-level system prompt"
                                      className={ADMIN_TEXTAREA}
                                    />
                                  </div>

                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex flex-wrap items-center gap-1 text-[11px]">
                                      <span className="mr-1 text-[var(--cgpt-text-secondary)]">
                                        Thinking:
                                      </span>
                                      {THINKING_LEVELS.map((lvl) => {
                                        const active = editingModel.thinkingLevels.includes(lvl);
                                        return (
                                          <button
                                            key={lvl}
                                            type="button"
                                            onClick={() =>
                                              setEditingModel((prev) =>
                                                prev
                                                  ? {
                                                      ...prev,
                                                      thinkingLevels: prev.thinkingLevels.includes(
                                                        lvl
                                                      )
                                                        ? prev.thinkingLevels.filter((x) => x !== lvl)
                                                        : sortThinkingLevels([
                                                            ...prev.thinkingLevels,
                                                            lvl,
                                                          ]),
                                                    }
                                                  : null
                                              )
                                            }
                                            className={`h-7 rounded-md border px-2 capitalize ${
                                              active
                                                ? 'border-[var(--cgpt-text)] bg-[var(--cgpt-text)] text-[var(--cgpt-bg)]'
                                                : 'border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text-secondary)]'
                                            }`}
                                          >
                                            {formatThinkingOptionLabel(lvl)}
                                          </button>
                                        );
                                      })}
                                    </div>

                                    <div className="flex items-center gap-2">
                                      <button
                                        type="button"
                                        onClick={() => setEditingModel(null)}
                                        className={ADMIN_BTN.secondary}
                                      >
                                        Cancel
                                      </button>
                                      <button
                                        type="button"
                                        onClick={async () => {
                                          const temp =
                                            editingModel.temperature.trim() === ''
                                              ? null
                                              : Number(editingModel.temperature);
                                          const ctxWin =
                                            editingModel.contextWindowTokens.trim() === ''
                                              ? null
                                              : Number(editingModel.contextWindowTokens);
                                          await adminSaveModel({
                                            ...m,
                                            displayName:
                                              editingModel.displayName.trim() || m.displayName,
                                            providerGroup:
                                              editingModel.providerGroup.trim() || null,
                                            description:
                                              editingModel.description.trim() || null,
                                            temperature: Number.isFinite(temp) ? temp : null,
                                            contextWindowTokens:
                                              ctxWin !== null &&
                                              Number.isFinite(ctxWin) &&
                                              ctxWin > 0
                                                ? Math.round(ctxWin)
                                                : null,
                                            systemPrompt:
                                              editingModel.systemPrompt.trim() || null,
                                            thinkingLevels:
                                              editingModel.thinkingLevels.length > 0
                                                ? editingModel.thinkingLevels
                                                : null,
                                            defaultThinkingLevel:
                                              editingModel.defaultThinkingLevel &&
                                              editingModel.thinkingLevels.includes(
                                                editingModel.defaultThinkingLevel
                                              )
                                                ? editingModel.defaultThinkingLevel
                                                : editingModel.thinkingLevels[0] ?? null,
                                            defaultPermissionPolicy:
                                              editingModel.defaultPermissionPolicy || null,
                                            maxPermissionPolicy:
                                              editingModel.maxPermissionPolicy || null,
                                            source: 'manual',
                                          });
                                          setEditingModel(null);
                                          await onReload();
                                          await onModelsUpdated();
                                          notifySaved('Model updated');
                                        }}
                                        className={ADMIN_BTN.primary}
                                      >
                                        Save Changes
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              </motion.div>
                            )}
                          </AnimatePresence>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
