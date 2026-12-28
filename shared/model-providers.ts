import type { ModelIconKey, ThinkingLevel } from './types.js';

export const THINKING_LEVEL_ORDER: readonly ThinkingLevel[] = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

const THINKING_LEVEL_RANK = new Map<ThinkingLevel, number>(
  THINKING_LEVEL_ORDER.map((level, index) => [level, index])
);

/** Deduplicate and sort thinking levels into canonical lowest-to-highest effort order. */
export function sortThinkingLevels(levels: readonly ThinkingLevel[]): ThinkingLevel[] {
  return Array.from(new Set(levels)).sort(
    (a, b) => (THINKING_LEVEL_RANK.get(a) ?? 999) - (THINKING_LEVEL_RANK.get(b) ?? 999)
  );
}

const UPPER_TOKENS = new Set(['gpt', 'ai', 'acp', 'llm', 'api', 'xl', 'hd']);
const BRAND_CASING: Record<string, string> = {
  pro: 'Pro',
  gpt: 'GPT',
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
  qwen: 'Qwen',
  qwq: 'QwQ',
  claude: 'Claude',
  gemini: 'Gemini',
  gemma: 'Gemma',
  codex: 'Codex',
  opencode: 'OpenCode',
  llama: 'Llama',
  mistral: 'Mistral',
  mixtral: 'Mixtral',
  antigravity: 'Antigravity',
  ensemble: 'Ensemble',
  sonnet: 'Sonnet',
  opus: 'Opus',
  haiku: 'Haiku',
  hydrogen: 'Hydrogen',
  carbon: 'Carbon',
  neon: 'Neon',
  flash: 'Flash',
  lite: 'Lite',
  mini: 'Mini',
  nano: 'Nano',
  coder: 'Coder',
  sandbox: 'Sandbox',
  grok: 'Grok',
  glm: 'GLM',
  kimi: 'Kimi',
  minimax: 'MiniMax',
  mimo: 'MiMo',
  muse: 'Muse',
  hunyuan: 'HY',
  hy: 'HY',
  hy3: 'HY3',
  hy4: 'HY4',
  tencent: 'Tencent',
  xiaomi: 'Xiaomi',
  yuanbao: 'Yuanbao',
  nemotron: 'Nemotron',
  longcat: 'LongCat',
};

export interface ModelProviderGroup {
  key: string;
  label: string;
  iconKey: ModelIconKey;
  order: number;
}

export const MODEL_ICON_OPTIONS: Array<{ value: ModelIconKey; label: string }> = [
  { value: 'claude', label: 'Claude (Anthropic)' },
  { value: 'openai', label: 'GPT / OpenAI' },
  { value: 'gemini', label: 'Gemini (Google)' },
  { value: 'deepseek', label: 'DeepSeek' },
  { value: 'qwen', label: 'Qwen (Alibaba)' },
  { value: 'glm', label: 'GLM (Zhipu)' },
  { value: 'grok', label: 'Grok (xAI)' },
  { value: 'kimi', label: 'Kimi (Moonshot)' },
  { value: 'minimax', label: 'MiniMax' },
  { value: 'hunyuan', label: 'HY (Tencent)' },
  { value: 'mimo', label: 'MiMo (Xiaomi)' },
  { value: 'llama', label: 'Llama (Meta)' },
  { value: 'muse', label: 'Muse (Meta)' },
  { value: 'mistral', label: 'Mistral' },
  { value: 'codex', label: 'Codex' },
  { value: 'opencode', label: 'OpenCode' },
  { value: 'cohere', label: 'Cohere' },
  { value: 'perplexity', label: 'Perplexity' },
  { value: 'nvidia', label: 'NVIDIA Nemotron' },
  { value: 'phi', label: 'Phi (Microsoft)' },
  { value: 'nova', label: 'Nova (Amazon)' },
  { value: 'sandbox', label: 'Ensemble' },
  { value: 'agent', label: 'Agent / Bot' },
  { value: 'spark', label: 'Other / Spark' },
];

const ICON_TO_GROUP: Record<Exclude<ModelIconKey, 'spark'>, ModelProviderGroup> = {
  gemini: { key: 'gemini', label: 'Gemini', iconKey: 'gemini', order: 10 },
  openai: { key: 'openai', label: 'GPT / OpenAI', iconKey: 'openai', order: 20 },
  claude: { key: 'claude', label: 'Claude', iconKey: 'claude', order: 30 },
  deepseek: { key: 'deepseek', label: 'DeepSeek', iconKey: 'deepseek', order: 40 },
  qwen: { key: 'qwen', label: 'Qwen', iconKey: 'qwen', order: 50 },
  glm: { key: 'glm', label: 'GLM', iconKey: 'glm', order: 55 },
  codex: { key: 'codex', label: 'Codex', iconKey: 'codex', order: 60 },
  grok: { key: 'grok', label: 'Grok', iconKey: 'grok', order: 65 },
  kimi: { key: 'kimi', label: 'Kimi', iconKey: 'kimi', order: 68 },
  hunyuan: { key: 'hunyuan', label: 'HY', iconKey: 'hunyuan', order: 69 },
  llama: { key: 'llama', label: 'Llama', iconKey: 'llama', order: 70 },
  muse: { key: 'muse', label: 'Muse', iconKey: 'muse', order: 71 },
  mimo: { key: 'mimo', label: 'MiMo', iconKey: 'mimo', order: 72 },
  mistral: { key: 'mistral', label: 'Mistral', iconKey: 'mistral', order: 80 },
  opencode: { key: 'opencode', label: 'OpenCode', iconKey: 'opencode', order: 90 },
  minimax: { key: 'minimax', label: 'MiniMax', iconKey: 'minimax', order: 92 },
  nvidia: { key: 'nvidia', label: 'NVIDIA', iconKey: 'nvidia', order: 94 },
  phi: { key: 'phi', label: 'Phi', iconKey: 'phi', order: 95 },
  cohere: { key: 'cohere', label: 'Cohere', iconKey: 'cohere', order: 96 },
  perplexity: { key: 'perplexity', label: 'Perplexity', iconKey: 'perplexity', order: 97 },
  nova: { key: 'nova', label: 'Nova', iconKey: 'nova', order: 98 },
  agent: { key: 'your-agents', label: 'Your Agents', iconKey: 'agent', order: 5 },
  ensemble: { key: 'ensemble', label: 'Ensemble', iconKey: 'ensemble', order: 100 },
  sandbox: { key: 'ensemble', label: 'Ensemble', iconKey: 'ensemble', order: 100 },
};

const EXTRA_BRAND_GROUPS: Array<{ pattern: RegExp; group: ModelProviderGroup }> = [
  { pattern: /\b(grok|xai)\b/i, group: ICON_TO_GROUP.grok },
  { pattern: /\b(glm|chatglm|zhipu)\b/i, group: ICON_TO_GROUP.glm },
  { pattern: /\b(kimi|moonshot)\b/i, group: ICON_TO_GROUP.kimi },
  { pattern: /\bphi[-\s]?\d/i, group: ICON_TO_GROUP.phi },
  { pattern: /\b(command|cohere)\b/i, group: ICON_TO_GROUP.cohere },
  { pattern: /\b(sonar|perplexity)\b/i, group: ICON_TO_GROUP.perplexity },
  { pattern: /\bminimax\b/i, group: ICON_TO_GROUP.minimax },
  { pattern: /(?:^|[\s/_:-])(hunyuan|tencent|yuanbao|hy[-_\s]?\d)/i, group: ICON_TO_GROUP.hunyuan },
  { pattern: /\b(mimo|xiaomi)\b/i, group: ICON_TO_GROUP.mimo },
  { pattern: /\bmuse\b/i, group: ICON_TO_GROUP.muse },
  { pattern: /\b(nemotron|nvidia)\b/i, group: ICON_TO_GROUP.nvidia },
  { pattern: /\bnova\b/i, group: ICON_TO_GROUP.nova },
];

/** Format a raw model identifier into a clean human-readable display name. */
export function formatModelDisplayName(rawModelId: string): string {
  const cleaned = rawModelId.trim().replace(/^[^/]+\//, '').replace(/:/g, ' ');
  if (!cleaned) return 'Model';

  const rawTokens = cleaned.split(/[-_\s]+/).filter(Boolean);
  const out: string[] = [];

  for (let i = 0; i < rawTokens.length; i++) {
    const tok = rawTokens[i];
    const lower = tok.toLowerCase();

    if (
      /^\d+$/.test(tok) &&
      i + 1 < rawTokens.length &&
      /^\d+$/.test(rawTokens[i + 1]) &&
      out.length > 0 &&
      /^(Claude|Sonnet|Opus|Haiku|Qwen|Llama)$/i.test(out[out.length - 1])
    ) {
      out.push(`${tok}.${rawTokens[i + 1]}`);
      i++;
      continue;
    }

    if (lower === '4o') {
      out.push('4o');
      continue;
    }
    if (BRAND_CASING[lower]) {
      out.push(BRAND_CASING[lower]);
      continue;
    }
    if (UPPER_TOKENS.has(lower)) {
      out.push(lower.toUpperCase());
      continue;
    }
    if (/^\d+[bmk]$/i.test(tok) || /^hy\d+(\.\d+)?$/i.test(tok)) {
      out.push(tok.toUpperCase());
      continue;
    }
    out.push(tok.charAt(0).toUpperCase() + tok.slice(1));
  }

  return out.join(' ').replace(/\bGPT (\d)/g, 'GPT-$1');
}

function matchModelIconText(text: string): ModelIconKey | null {
  const s = text.toLowerCase();
  if (s.includes('gemini') || s.includes('gemma') || s.includes('antigravity') || s.includes('agy') || s.includes('hydrogen')) {
    return 'gemini';
  }
  if (s.includes('claude') || s.includes('anthropic') || s.includes('sonnet') || s.includes('opus') || s.includes('haiku')) {
    return 'claude';
  }
  if (s.includes('codex')) {
    return 'codex';
  }
  if (s.includes('gpt') || s.includes('chatgpt') || s.includes('openai') || /\bo[134]\b/.test(s)) {
    return 'openai';
  }
  if (s.includes('deepseek')) {
    return 'deepseek';
  }
  if (s.includes('qwen') || s.includes('qwq')) {
    return 'qwen';
  }
  if (/\b(glm|chatglm|zhipu|zai)\b/.test(s) || s.includes('glm-')) {
    return 'glm';
  }
  if (/\b(grok|xai)\b/.test(s) || s.includes('grok-')) {
    return 'grok';
  }
  if (/\b(kimi|moonshot)\b/.test(s) || s.includes('kimi-')) {
    return 'kimi';
  }
  if (s.includes('minimax') || s.includes('abab')) {
    return 'minimax';
  }
  if (
    s.includes('hunyuan') ||
    /\b(tencent|yuanbao)\b/.test(s) ||
    /(?:^|[\s/_:-])hy[-_\s]?\d/.test(s)
  ) {
    return 'hunyuan';
  }
  if (s.includes('mimo') || /\bxiaomi\b/.test(s)) {
    return 'mimo';
  }
  if (s.includes('muse')) {
    return 'muse';
  }
  if (s.includes('llama') || /\bmeta\b/.test(s)) {
    return 'llama';
  }
  if (s.includes('mistral') || s.includes('mixtral') || s.includes('codestral') || s.includes('pixtral')) {
    return 'mistral';
  }
  if (/\b(command|cohere)\b/.test(s)) {
    return 'cohere';
  }
  if (/\b(sonar|perplexity)\b/.test(s)) {
    return 'perplexity';
  }
  if (s.includes('nemotron') || s.includes('nvidia')) {
    return 'nvidia';
  }
  if (/\bphi[-\s]?\d/.test(s)) {
    return 'phi';
  }
  if (/\bnova[-\s]/.test(s) || /\bamazon\.nova\b/.test(s)) {
    return 'nova';
  }
  if (s.includes('opencode')) {
    return 'opencode';
  }
  if (s.includes('ensemble') || s.includes('sandbox')) {
    return 'sandbox';
  }
  return null;
}

/** Infer the brand icon from raw model ID first, falling back to provider hint. */
export function inferModelIcon(rawModelId: string, providerHint = ''): ModelIconKey {
  return matchModelIconText(rawModelId) ?? matchModelIconText(providerHint) ?? 'spark';
}

/** Determine the provider group for a model option in the selector. */
export function resolveModelProviderGroup(model: {
  displayName: string;
  iconKey: ModelIconKey;
  rawModelId?: string;
  providerGroup?: string | null;
}): ModelProviderGroup {
  const custom = model.providerGroup?.trim();
  if (custom) {
    const slug = custom.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'custom';
    if (slug === 'opencode' || slug === 'opencode-go') {
      // OpenCode Go gateways proxy models from many labs. Keep the OpenCode
      // group for OpenCode-branded or unknown models, but let detected lab icons
      // (MiMo, DeepSeek, Qwen, etc.) group under their actual lab.
      if (
        model.iconKey !== 'spark' &&
        model.iconKey !== 'opencode' &&
        model.iconKey !== 'agent' &&
        model.iconKey !== 'ensemble' &&
        model.iconKey !== 'sandbox'
      ) {
        return ICON_TO_GROUP[model.iconKey];
      }
      return ICON_TO_GROUP.opencode;
    }
    const matchedIcon =
      slug === 'your-agents' || slug === 'shared-agents'
        ? 'agent'
        : matchModelIconText(custom) ?? model.iconKey;
    const order =
      slug === 'your-agents'
        ? 5
        : slug === 'shared-agents'
          ? 7
          : slug === 'opencode-zen'
            ? 88
            : 500;
    return {
      key: `custom:${slug}`,
      label: custom,
      iconKey: matchedIcon,
      order,
    };
  }

  const text = `${model.rawModelId ?? ''} ${model.displayName}`;
  const inferred = matchModelIconText(text);
  // Generic gateway/fallback icons should not hide a recognized lab (e.g. legacy opencode-go/hy4).
  if (
    inferred &&
    inferred !== 'spark' &&
    inferred !== 'opencode' &&
    inferred !== 'sandbox' &&
    inferred !== 'ensemble' &&
    (model.iconKey === 'spark' ||
      model.iconKey === 'opencode' ||
      model.iconKey === 'sandbox' ||
      model.iconKey === 'ensemble')
  ) {
    return ICON_TO_GROUP[inferred];
  }

  if (model.iconKey !== 'spark') {
    return ICON_TO_GROUP[model.iconKey];
  }

  if (inferred && inferred !== 'spark') {
    return ICON_TO_GROUP[inferred];
  }

  for (const entry of EXTRA_BRAND_GROUPS) {
    if (entry.pattern.test(text)) {
      return entry.group;
    }
  }

  return { key: 'other', label: 'Other', iconKey: 'spark', order: 999 };
}

/** Group models by provider/family while keeping stable intra-group ordering. */
export function groupModelsByProvider<
  T extends {
    displayName: string;
    iconKey: ModelIconKey;
    rawModelId?: string;
    providerGroup?: string | null;
  },
>(models: T[]): Array<ModelProviderGroup & { models: T[] }> {
  const map = new Map<string, ModelProviderGroup & { models: T[] }>();
  for (const model of models) {
    const group = resolveModelProviderGroup(model);
    let bucket = map.get(group.key);
    if (!bucket) {
      bucket = { ...group, models: [] };
      map.set(group.key, bucket);
    }
    bucket.models.push(model);
  }

  return Array.from(map.values()).sort(
    (a, b) => a.order - b.order || a.label.localeCompare(b.label)
  );
}
