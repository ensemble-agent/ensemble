import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { chmodSync, createWriteStream, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { resolve } from 'node:path';
import type { AcpRegistryAgent, ProviderConfig } from '../shared/types.js';
import { TOOLS_DIR, deleteProvider, listProviders, upsertProvider } from './db.js';

const SEEDED_ACP_PLACEHOLDER_IDS = new Set([
  'antigravity-acp',
  'claude-code-acp',
  'opencode-acp',
  'codex-acp',
  'gemini-acp',
]);

export function isProviderInstalledOrCustom(p: ProviderConfig): boolean {
  if (p.kind !== 'acp') return true;
  if (p.id === 'ensemble-sandbox') return true;
  if (p.registryAgentId || p.registryVersion || p.installedToolDir) return true;
  if (p.enabled) return true;
  return !SEEDED_ACP_PLACEHOLDER_IDS.has(p.id);
}

const ACP_REGISTRY_URL = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json';
const CACHE_TTL_MS = 5 * 60_000;

interface RawBinaryPlatform {
  archive: string;
  cmd: string;
  args?: string[];
  sha256?: string;
}

interface RawRegistryAgent {
  id: string;
  name: string;
  version: string;
  description?: string;
  icon?: string;
  website?: string;
  repository?: string;
  authors?: string[];
  license?: string;
  distribution?: {
    binary?: Record<string, RawBinaryPlatform>;
    npx?: { package: string; args?: string[] };
    uvx?: { package: string; args?: string[] };
  };
}

let cachedCatalog: { fetchedAt: number; agents: RawRegistryAgent[] } | null = null;

function currentPlatformKeys(): string[] {
  const arch = process.arch === 'arm64' ? 'aarch64' : process.arch === 'x64' ? 'x86_64' : process.arch;
  if (process.platform === 'linux') {
    return [`linux-${arch}`, `linux-${arch}-musl`];
  }
  if (process.platform === 'darwin') {
    return [`darwin-${arch}`];
  }
  if (process.platform === 'win32') {
    return [`windows-${arch}`];
  }
  return [`${process.platform}-${arch}`];
}

function pickBinarySpec(agent: RawRegistryAgent): RawBinaryPlatform | null {
  const binMap = agent.distribution?.binary;
  if (!binMap) return null;
  for (const key of currentPlatformKeys()) {
    if (binMap[key]) return binMap[key];
  }
  return null;
}

export async function fetchRawRegistryAgents(forceRefresh = false): Promise<RawRegistryAgent[]> {
  if (!forceRefresh && cachedCatalog && Date.now() - cachedCatalog.fetchedAt < CACHE_TTL_MS) {
    return cachedCatalog.agents;
  }
  const res = await fetch(ACP_REGISTRY_URL, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) {
    throw new Error(`ACP Registry returned HTTP ${res.status}`);
  }
  const json = (await res.json()) as { agents?: RawRegistryAgent[] };
  const agents = Array.isArray(json.agents) ? json.agents : [];
  cachedCatalog = { fetchedAt: Date.now(), agents };
  return agents;
}

export async function listRegistryCatalog(
  query = '',
  forceRefresh = false
): Promise<AcpRegistryAgent[]> {
  const raw = await fetchRawRegistryAgents(forceRefresh);
  const providers = listProviders();
  const installedByAgent = new Map<string, ProviderConfig>();
  for (const p of providers) {
    if (p.registryAgentId) installedByAgent.set(p.registryAgentId, p);
  }

  const q = query.trim().toLowerCase();
  return raw
    .filter((a) => {
      if (!q) return true;
      return (
        a.id.toLowerCase().includes(q) ||
        a.name.toLowerCase().includes(q) ||
        (a.description ?? '').toLowerCase().includes(q)
      );
    })
    .map((a) => {
      const distKinds: Array<'binary' | 'npx' | 'uvx'> = [];
      if (a.distribution?.binary) distKinds.push('binary');
      if (a.distribution?.npx) distKinds.push('npx');
      if (a.distribution?.uvx) distKinds.push('uvx');

      const hasSupported =
        Boolean(pickBinarySpec(a)) ||
        Boolean(a.distribution?.npx) ||
        Boolean(a.distribution?.uvx);

      const installed = installedByAgent.get(a.id);

      return {
        id: a.id,
        name: a.name,
        version: a.version,
        description: a.description ?? '',
        website: a.website,
        repository: a.repository,
        authors: a.authors,
        license: a.license,
        distributionKinds: distKinds,
        supportedOnCurrentPlatform: hasSupported,
        installedVersion: installed?.registryVersion ?? null,
        icon: a.icon ? `/api/registry/icon/${encodeURIComponent(a.id)}` : undefined,
      };
    });
}

const BRAND_ICON_PALETTES: Record<string, [string, string]> = {
  'antigravity-acp': ['#4285F4', '#9B72CB'],
  gemini: ['#4285F4', '#D96570'],
  'claude-acp': ['#D97757', '#F59E0B'],
  'codex-acp': ['#10A37F', '#34D399'],
  opencode: ['#14B8A6', '#38BDF8'],
  'opencode-v2': ['#14B8A6', '#38BDF8'],
  'mistral-vibe': ['#FFD800', '#FA500F'],
  'qwen-code': ['#615CED', '#A855F7'],
  cline: ['#38BDF8', '#3B82F6'],
  goose: ['#A855F7', '#EC4899'],
  'amp-acp': ['#F97316', '#EF4444'],
  auggie: ['#22C55E', '#14B8A6'],
  bob: ['#6366F1', '#06B6D4'],
  kimi: ['#3B82F6', '#8B5CF6'],
};

const FALLBACK_PALETTES: Array<[string, string]> = [
  ['#3B82F6', '#06B6D4'],
  ['#8B5CF6', '#EC4899'],
  ['#10B981', '#14B8A6'],
  ['#F59E0B', '#EF4444'],
  ['#6366F1', '#3B82F6'],
  ['#EC4899', '#F43F5E'],
  ['#0EA5E9', '#6366F1'],
  ['#14B8A6', '#22C55E'],
];

const coloredIconCache = new Map<string, string>();

function pickPaletteForAgent(agentId: string): [string, string] {
  if (BRAND_ICON_PALETTES[agentId]) return BRAND_ICON_PALETTES[agentId];
  let hash = 0;
  for (let i = 0; i < agentId.length; i += 1) {
    hash = (hash * 31 + agentId.charCodeAt(i)) >>> 0;
  }
  return FALLBACK_PALETTES[hash % FALLBACK_PALETTES.length];
}

export async function getColoredRegistryIconSvg(agentId: string): Promise<string | null> {
  const safeId = agentId.replace(/[^a-zA-Z0-9._-]/g, '');
  if (!safeId || safeId !== agentId) return null;
  const cached = coloredIconCache.get(safeId);
  if (cached) return cached;

  const url = `https://cdn.agentclientprotocol.com/registry/v1/latest/${encodeURIComponent(safeId)}.svg`;
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) return null;
  const rawSvg = await res.text();
  if (!rawSvg.includes('<svg')) return null;

  const [c1, c2] = pickPaletteForAgent(safeId);
  const gradId = `acpGrad_${safeId.replace(/[^a-zA-Z0-9_]/g, '_')}`;
  const defs = `<defs><linearGradient id="${gradId}" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/></linearGradient></defs>`;

  let colored = rawSvg
    .replace(/currentColor/g, `url(#${gradId})`)
    .replace(/(<svg\b[^>]*>)/i, `$1${defs}`);
  if (!/fill=/i.test(colored.replace(defs, ''))) {
    colored = colored.replace(/(<svg\b[^>]*)>/i, `$1 fill="url(#${gradId})">`);
  }

  coloredIconCache.set(safeId, colored);
  return colored;
}

function execCmd(cmd: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    execFile(cmd, args, { cwd, timeout: 180_000 }, (err, _stdout, stderr) => {
      if (err) {
        reject(new Error(stderr?.trim() || err.message));
        return;
      }
      resolvePromise();
    });
  });
}

async function downloadAndVerify(url: string, destFile: string, expectedSha256?: string): Promise<void> {
  const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok || !res.body) {
    throw new Error(`Failed to download ${url}: HTTP ${res.status}`);
  }
  const hasher = createHash('sha256');
  const outStream = createWriteStream(destFile);

  const webStream = res.body;
  const nodeReadable = Readable.fromWeb(webStream as never);
  nodeReadable.on('data', (chunk: Buffer) => hasher.update(chunk));
  await pipeline(nodeReadable, outStream);

  if (expectedSha256) {
    const actual = hasher.digest('hex');
    if (actual.toLowerCase() !== expectedSha256.toLowerCase()) {
      rmSync(destFile, { force: true });
      throw new Error(`SHA-256 mismatch for ${url}: expected ${expectedSha256}, got ${actual}`);
    }
  }
}

const PROVIDER_TO_REGISTRY_ID: Record<string, string> = {
  'antigravity-acp': 'antigravity-acp',
  'claude-code-acp': 'claude-acp',
  'opencode-acp': 'opencode',
  'codex-acp': 'codex-acp',
};

export function mapProviderToRegistryAgentId(provider: ProviderConfig): string | null {
  if (provider.registryAgentId) return provider.registryAgentId;
  return PROVIDER_TO_REGISTRY_ID[provider.id] ?? null;
}

export async function installRegistryAgent(agentId: string): Promise<ProviderConfig> {
  const agents = await fetchRawRegistryAgents(true);
  const agent = agents.find((a) => a.id === agentId);
  if (!agent) {
    throw new Error(`ACP Registry agent "${agentId}" not found.`);
  }

  const safeId = agent.id.replace(/[^a-zA-Z0-9._-]/g, '');
  const safeVer = agent.version.replace(/[^a-zA-Z0-9._+-]/g, '');
  const toolDir = resolve(TOOLS_DIR, safeId, safeVer);
  mkdirSync(toolDir, { recursive: true });

  const binSpec = pickBinarySpec(agent);
  let command = '';
  let args: string[] = [];
  let installedToolDir: string | null = null;

  if (binSpec) {
    const archiveName = binSpec.archive.endsWith('.zip')
      ? 'archive.zip'
      : binSpec.archive.endsWith('.tar.gz') || binSpec.archive.endsWith('.tgz')
        ? 'archive.tar.gz'
        : 'binary';
    const archivePath = resolve(toolDir, archiveName);

    await downloadAndVerify(binSpec.archive, archivePath, binSpec.sha256);

    if (archiveName === 'archive.tar.gz') {
      await execCmd('tar', ['--no-same-owner', '-xzf', archivePath, '-C', toolDir], toolDir);
      rmSync(archivePath, { force: true });
    } else if (archiveName === 'archive.zip') {
      await execCmd('unzip', ['-o', archivePath, '-d', toolDir], toolDir);
      rmSync(archivePath, { force: true });
    }

    // Ensure non-root container UIDs (e.g. 10001 acp) can read and execute installed binaries/assets
    const normalizeTreePerms = (dir: string) => {
      try {
        chmodSync(dir, 0o755);
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          if (entry.isSymbolicLink()) continue;
          const full = resolve(dir, entry.name);
          if (entry.isDirectory()) {
            normalizeTreePerms(full);
          } else {
            const mode = statSync(full).mode;
            chmodSync(full, (mode & 0o111) !== 0 ? 0o755 : 0o644);
          }
        }
      } catch {
        // ignore
      }
    };
    normalizeTreePerms(toolDir);

    const cleanCmd = binSpec.cmd.replace(/^\.\//, '');
    const directBin = resolve(toolDir, cleanCmd);
    if (existsSync(directBin)) {
      try {
        chmodSync(directBin, 0o755);
      } catch {
        // ignore
      }
    } else {
      // Search one level deep in case archive extracted into a subdirectory
      for (const entry of readdirSync(toolDir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          const nested = resolve(toolDir, entry.name, cleanCmd);
          if (existsSync(nested)) {
            chmodSync(nested, 0o755);
          }
        }
      }
    }

    installedToolDir = toolDir;
    // Mounted at /opt/acp-tools/<agentId> inside containers, or toolDir locally
    command = `/opt/acp-tools/${safeId}/${cleanCmd}`;
    args = binSpec.args ?? [];
  } else if (agent.distribution?.npx) {
    const pkg = agent.distribution.npx.package;
    command = 'npx';
    args = ['-y', pkg, ...(agent.distribution.npx.args ?? [])];
  } else if (agent.distribution?.uvx) {
    const pkg = agent.distribution.uvx.package;
    command = 'uvx';
    args = [pkg, ...(agent.distribution.uvx.args ?? [])];
  } else {
    throw new Error(`No supported distribution for platform ${process.platform}/${process.arch}`);
  }

  // Upsert provider record cleanly (match built-in IDs/aliases if applicable, otherwise registry-<id>)
  const builtinAlias: Record<string, string> = {
    'claude-acp': 'claude-code-acp',
    opencode: 'opencode-acp',
  };
  const existing = listProviders().find(
    (p) =>
      p.registryAgentId === agent.id ||
      p.id === agent.id ||
      (builtinAlias[agent.id] ? p.id === builtinAlias[agent.id] : false)
  );
  const providerId = existing?.id ?? `reg-${safeId}`;

  return upsertProvider({
    id: providerId,
    name: agent.name,
    kind: 'acp',
    description: agent.description || `${agent.name} from ACP Registry v${agent.version}`,
    command,
    args,
    registryAgentId: agent.id,
    registryVersion: agent.version,
    installedToolDir,
    autoScanModels: true,
    enabled: true,
  });
}

export function uninstallRegistryAgent(providerId: string): void {
  const providers = listProviders();
  const target = providers.find((p) => p.id === providerId);
  if (!target) return;

  if (target.registryAgentId) {
    const agentToolsRoot = resolve(TOOLS_DIR, target.registryAgentId.replace(/[^a-zA-Z0-9._-]/g, ''));
    if (existsSync(agentToolsRoot)) {
      rmSync(agentToolsRoot, { recursive: true, force: true });
    }
  }
  if (target.id.startsWith('reg-') && deleteProvider(target.id)) {
    return;
  }
  upsertProvider({
    id: target.id,
    name: target.name,
    kind: target.kind,
    registryAgentId: null,
    registryVersion: null,
    installedToolDir: null,
    enabled: false,
  });
}
