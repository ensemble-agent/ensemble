import {
  Atom,
  Bot,
  Box,
  Brain,
  Code2,
  Cpu,
  Flame,
  Sparkles,
  Terminal,
  Wind,
  Zap,
} from 'lucide-react';
import type { ModelIconKey } from '../../shared/types';

export function ModelIcon({
  iconKey,
  className = 'h-4 w-4',
}: {
  iconKey: ModelIconKey;
  className?: string;
}) {
  switch (iconKey) {
    case 'gemini':
      return <Sparkles className={`${className} text-blue-400`} />;
    case 'claude':
      return <Flame className={`${className} text-amber-500`} />;
    case 'openai':
      return <Atom className={`${className} text-emerald-400`} />;
    case 'codex':
      return <Code2 className={`${className} text-violet-400`} />;
    case 'opencode':
      return <Terminal className={`${className} text-teal-400`} />;
    case 'deepseek':
      return <Brain className={`${className} text-indigo-400`} />;
    case 'qwen':
      return <Cpu className={`${className} text-cyan-400`} />;
    case 'llama':
      return <Bot className={`${className} text-sky-400`} />;
    case 'mistral':
      return <Wind className={`${className} text-orange-400`} />;
    case 'sandbox':
      return <Box className={`${className} text-zinc-400`} />;
    default:
      return <Zap className={`${className} text-zinc-400`} />;
  }
}
