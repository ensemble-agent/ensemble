import type { ModelIconKey } from '../shared/types.js';

const UPPER_TOKENS = new Set(['gpt', 'ai', 'acp', 'llm', 'api', 'xl', 'hd', 'pro']);
const BRAND_CASING: Record<string, string> = {
  gpt: 'GPT',
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
  qwen: 'Qwen',
  claude: 'Claude',
  gemini: 'Gemini',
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
};

export function formatModelDisplayName(rawModelId: string): string {
  const cleaned = rawModelId.trim().replace(/^[^/]+\//, '').replace(/:/g, ' ');
  if (!cleaned) return 'Model';

  const rawTokens = cleaned.split(/[-_\s]+/).filter(Boolean);
  const out: string[] = [];

  for (let i = 0; i < rawTokens.length; i++) {
    const tok = rawTokens[i];
    const lower = tok.toLowerCase();

    // Join version pairs like "4" "5" into "4.5" when preceded by claude/sonnet/opus/haiku/gemini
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

export function inferModelIcon(rawModelId: string, providerHint = ''): ModelIconKey {
  const combined = `${rawModelId} ${providerHint}`.toLowerCase();
  if (combined.includes('gemini') || combined.includes('antigravity') || combined.includes('agy') || combined.includes('hydrogen')) {
    return 'gemini';
  }
  if (combined.includes('claude') || combined.includes('anthropic') || combined.includes('sonnet') || combined.includes('opus') || combined.includes('haiku')) {
    return 'claude';
  }
  if (combined.includes('codex')) {
    return 'codex';
  }
  if (combined.includes('gpt') || combined.includes('openai') || /\bo[134]\b/.test(combined)) {
    return 'openai';
  }
  if (combined.includes('opencode')) {
    return 'opencode';
  }
  if (combined.includes('deepseek')) {
    return 'deepseek';
  }
  if (combined.includes('qwen')) {
    return 'qwen';
  }
  if (combined.includes('llama')) {
    return 'llama';
  }
  if (combined.includes('mistral') || combined.includes('mixtral')) {
    return 'mistral';
  }
  if (combined.includes('ensemble') || combined.includes('sandbox')) {
    return 'sandbox';
  }
  return 'spark';
}
