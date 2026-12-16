import type { ModelIconKey } from './types.js';

const UPPER_TOKENS = new Set(['gpt', 'ai', 'acp', 'llm', 'api', 'xl', 'hd', 'pro']);
const BRAND_CASING: Record<string, string> = {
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
  nemotron: 'Nemotron',
  longcat: 'LongCat',
  hy4: 'HY4',
};

export interface ModelProviderGroup {
  key: string;
  label: string;
  iconKey: ModelIconKey;
  order: number;
}

const ICON_TO_GROUP: Record<Exclude<ModelIconKey, 'spark'>, ModelProviderGroup> = {
  gemini: { key: 'gemini', label: 'Gemini', iconKey: 'gemini', order: 10 },
  openai: { key: 'openai', label: 'GPT / OpenAI', iconKey: 'openai', order: 20 },
  claude: { key: 'claude', label: 'Claude', iconKey: 'claude', order: 30 },
  deepseek: { key: 'deepseek', label: 'DeepSeek', iconKey: 'deepseek', order: 40 },
  qwen: { key: 'qwen', label: 'Qwen', iconKey: 'qwen', order: 50 },
  codex: { key: 'codex', label: 'Codex', iconKey: 'codex', order: 60 },
  llama: { key: 'llama', label: 'Llama', iconKey: 'llama', order: 70 },
  mistral: { key: 'mistral', label: 'Mistral', iconKey: 'mistral', order: 80 },
  opencode: { key: 'opencode', label: 'OpenCode', iconKey: 'opencode', order: 90 },
  ensemble: { key: 'ensemble', label: 'Ensemble', iconKey: 'ensemble', order: 100 },
  sandbox: { key: 'ensemble', label: 'Ensemble', iconKey: 'ensemble', order: 100 },
};

const EXTRA_BRAND_GROUPS: Array<{ pattern: RegExp; group: ModelProviderGroup }> = [
  { pattern: /\b(grok|xai)\b/i, group: { key: 'grok', label: 'Grok', iconKey: 'spark', order: 110 } },
  { pattern: /\b(glm|chatglm|zhipu)\b/i, group: { key: 'glm', label: 'GLM', iconKey: 'spark', order: 120 } },
  { pattern: /\b(kimi|moonshot)\b/i, group: { key: 'kimi', label: 'Kimi', iconKey: 'spark', order: 130 } },
  { pattern: /\bphi[-\s]?\d/i, group: { key: 'phi', label: 'Phi', iconKey: 'spark', order: 140 } },
  { pattern: /\b(command|cohere)\b/i, group: { key: 'cohere', label: 'Cohere', iconKey: 'spark', order: 150 } },
  { pattern: /\b(sonar|perplexity)\b/i, group: { key: 'perplexity', label: 'Perplexity', iconKey: 'spark', order: 160 } },
  { pattern: /\bminimax\b/i, group: { key: 'minimax', label: 'MiniMax', iconKey: 'spark', order: 170 } },
  { pattern: /\bnova\b/i, group: { key: 'nova', label: 'Nova', iconKey: 'spark', order: 180 } },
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
    if (/^\d+[bmk]$/i.test(tok)) {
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
  if (s.includes('llama')) {
    return 'llama';
  }
  if (s.includes('mistral') || s.includes('mixtral')) {
    return 'mistral';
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
    const matchedIcon = matchModelIconText(custom) ?? model.iconKey;
    const order = slug === 'opencode-go' ? 85 : slug === 'opencode-zen' ? 88 : 500;
    return {
      key: `custom:${slug}`,
      label: custom,
      iconKey: matchedIcon,
      order,
    };
  }

  if (model.iconKey !== 'spark') {
    return ICON_TO_GROUP[model.iconKey];
  }

  const text = `${model.rawModelId ?? ''} ${model.displayName}`;
  const inferred = matchModelIconText(text);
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
