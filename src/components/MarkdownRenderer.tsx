import { memo, useMemo, useState, type ReactNode } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeHighlight from 'rehype-highlight';
import rehypeKatex from 'rehype-katex';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import 'katex/dist/katex.min.css';
import {
  Check,
  Copy,
  Download,
  Eye,
  FileCode2,
  ListOrdered,
  WrapText,
} from 'lucide-react';
import { copyToClipboard } from '../lib/clipboard';
import { workspaceDownloadUrl } from '../lib/api';
import { KATEX_OPTIONS, normalizeLatexDelimiters } from '../../shared/markdown-math';
import { parseWorkspaceLinkHref } from '../lib/workspaceLinks';
import { useImageLightbox } from './ImageLightbox';
import { MermaidDiagram } from './MermaidDiagram';
import { CodePreviewModal } from './CodePreviewModal';

const REMARK_PLUGINS = [remarkGfm, remarkMath];

// Strict raw-HTML allowlist applied BEFORE KaTeX/Highlight so LLM/user HTML is sanitized
// while preserving safe formatting tags like <details>, <summary>, <kbd>, <mark>, <u>, <sub>, <sup>.
const SANITIZE_SCHEMA = {
  ...defaultSchema,
  tagNames: Array.from(
    new Set([
      ...(defaultSchema.tagNames ?? []),
      'details',
      'summary',
      'kbd',
      'mark',
      'u',
      's',
      'sub',
      'sup',
      'small',
      'figure',
      'figcaption',
      'abbr',
      'ins',
      'del',
    ])
  ),
  attributes: {
    ...defaultSchema.attributes,
    '*': ['className', 'title', 'dir', 'lang', 'id'],
    details: ['open'],
    code: [['className', /^language-[a-zA-Z0-9_+#.-]+$/, /^math-(inline|display)$/]],
    span: [['className', /^math-(inline|display)$/]],
    div: [['className', /^math-(inline|display)$/], 'align'],
    p: ['align'],
    a: ['href', 'title', 'target', 'rel'],
    img: ['src', 'alt', 'title', 'width', 'height'],
    th: ['align', 'colSpan', 'rowSpan'],
    td: ['align', 'colSpan', 'rowSpan'],
  },
  protocols: {
    ...defaultSchema.protocols,
    href: ['http', 'https', 'mailto', 'file', 'sandbox'],
    src: ['http', 'https', 'data', 'file', 'sandbox'],
  },
};

const REHYPE_PLUGINS = [
  rehypeRaw,
  [rehypeSanitize, SANITIZE_SCHEMA],
  [rehypeKatex, KATEX_OPTIONS],
  rehypeHighlight,
] as unknown as NonNullable<React.ComponentProps<typeof ReactMarkdown>['rehypePlugins']>;

const EXT_BY_LANG: Record<string, string> = {
  javascript: 'js',
  js: 'js',
  jsx: 'jsx',
  typescript: 'ts',
  ts: 'ts',
  tsx: 'tsx',
  python: 'py',
  py: 'py',
  html: 'html',
  htm: 'html',
  css: 'css',
  scss: 'scss',
  json: 'json',
  yaml: 'yml',
  yml: 'yml',
  toml: 'toml',
  xml: 'xml',
  svg: 'svg',
  markdown: 'md',
  md: 'md',
  bash: 'sh',
  sh: 'sh',
  shell: 'sh',
  zsh: 'sh',
  sql: 'sql',
  rust: 'rs',
  rs: 'rs',
  go: 'go',
  golang: 'go',
  java: 'java',
  kotlin: 'kt',
  swift: 'swift',
  c: 'c',
  cpp: 'cpp',
  'c++': 'cpp',
  csharp: 'cs',
  cs: 'cs',
  ruby: 'rb',
  rb: 'rb',
  php: 'php',
  dart: 'dart',
  dockerfile: 'Dockerfile',
  mermaid: 'mmd',
};

function extractText(node: ReactNode): string {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (node && typeof node === 'object' && 'props' in node) {
    return extractText((node as { props?: { children?: ReactNode } }).props?.children);
  }
  return '';
}

interface CodeBlockProps {
  className?: string;
  children?: ReactNode;
}

function CodeBlock({ className, children }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const [showLineNumbers, setShowLineNumbers] = useState(false);
  const [wrapLines, setWrapLines] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);

  const match = /language-([\w+#.-]+)/.exec(className || '');
  const language = (match?.[1] ?? 'text').toLowerCase();
  const rawCode = useMemo(() => extractText(children).replace(/\n$/, ''), [children]);

  if (language === 'mermaid') {
    return <MermaidDiagram code={rawCode} />;
  }

  const isHtmlPreviewable = language === 'html' || language === 'htm';
  const isSvgPreviewable = language === 'svg';
  const lineCount = rawCode ? rawCode.split('\n').length : 1;

  const handleCopy = async () => {
    const ok = await copyToClipboard(rawCode);
    if (!ok) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const handleDownload = () => {
    const ext = EXT_BY_LANG[language] ?? 'txt';
    const filename = ext === 'Dockerfile' ? 'Dockerfile' : `snippet.${ext}`;
    const blob = new Blob([rawCode], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <>
      <div className="my-4 max-w-full overflow-hidden rounded-xl border border-black/8 bg-[var(--cgpt-code-bg)] dark:border-white/10">
        <div className="flex flex-wrap items-center justify-between gap-2 bg-[var(--cgpt-code-header)] px-3.5 py-1.5 text-xs text-[var(--cgpt-text-secondary)]">
          <span className="font-mono text-[12px] lowercase">{language}</span>
          <div className="flex items-center gap-0.5">
            {(isHtmlPreviewable || isSvgPreviewable) && (
              <button
                type="button"
                onClick={() => setPreviewOpen(true)}
                title={`Live ${isSvgPreviewable ? 'SVG' : 'HTML'} preview`}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium text-sky-500 transition hover:bg-sky-500/10 dark:text-sky-400"
              >
                <Eye className="h-3.5 w-3.5" />
                <span>Preview</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowLineNumbers((v) => !v)}
              title={showLineNumbers ? 'Hide line numbers' : 'Show line numbers'}
              aria-pressed={showLineNumbers}
              className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition ${
                showLineNumbers
                  ? 'bg-black/10 text-[var(--cgpt-text)] dark:bg-white/15'
                  : 'hover:bg-black/5 hover:text-[var(--cgpt-text)] dark:hover:bg-white/10'
              }`}
            >
              <ListOrdered className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setWrapLines((v) => !v)}
              title={wrapLines ? 'Disable word wrap' : 'Enable word wrap'}
              aria-pressed={wrapLines}
              className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition ${
                wrapLines
                  ? 'bg-black/10 text-[var(--cgpt-text)] dark:bg-white/15'
                  : 'hover:bg-black/5 hover:text-[var(--cgpt-text)] dark:hover:bg-white/10'
              }`}
            >
              <WrapText className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={handleDownload}
              title={`Download ${EXT_BY_LANG[language] ? `.${EXT_BY_LANG[language]}` : 'code'}`}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md transition hover:bg-black/5 hover:text-[var(--cgpt-text)] dark:hover:bg-white/10"
            >
              <Download className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={handleCopy}
              className="ml-0.5 inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium transition hover:bg-black/5 hover:text-[var(--cgpt-text)] dark:hover:bg-white/10"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  <span>Copied!</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>Copy</span>
                </>
              )}
            </button>
          </div>
        </div>
        <div className={`flex text-[13.5px] leading-[1.6] ${wrapLines ? '' : 'overflow-x-auto'}`}>
          {showLineNumbers && (
            <div
              aria-hidden="true"
              className="shrink-0 select-none border-r border-black/8 bg-black/[0.025] py-4 pl-3 pr-2.5 text-right font-mono text-[12px] leading-[1.6] text-[var(--cgpt-text-muted)] dark:border-white/10 dark:bg-white/[0.03]"
            >
              {Array.from({ length: lineCount }, (_, i) => (
                <div key={i}>{i + 1}</div>
              ))}
            </div>
          )}
          <pre
            className={`min-w-0 flex-1 p-4 font-mono text-[13.5px] leading-[1.6] ${
              wrapLines ? 'whitespace-pre-wrap break-words' : 'overflow-x-auto whitespace-pre'
            }`}
          >
            <code className={className}>{children}</code>
          </pre>
        </div>
      </div>
      {(isHtmlPreviewable || isSvgPreviewable) && (
        <CodePreviewModal
          open={previewOpen}
          code={rawCode}
          language={isSvgPreviewable ? 'svg' : 'html'}
          onClose={() => setPreviewOpen(false)}
        />
      )}
    </>
  );
}

// The default transform empties file:/sandbox: URLs (workspace files) and data:image/* URIs.
function keepWorkspaceUrls(url: string, key?: string): string {
  if (/^(file|sandbox):/i.test(url)) return url;
  if (key === 'src' && /^data:image\/(png|jpe?g|gif|webp|svg\+xml);/i.test(url)) {
    return url;
  }
  return defaultUrlTransform(url);
}

export const MarkdownRenderer = memo(function MarkdownRenderer({
  content,
  conversationId,
  basePath,
  onOpenWorkspaceFile,
}: {
  content: string;
  conversationId?: string;
  basePath?: string;
  onOpenWorkspaceFile?: (path: string, line?: number) => void;
}) {
  const { openImage } = useImageLightbox();
  const normalizedContent = useMemo(() => normalizeLatexDelimiters(content), [content]);

  const components = useMemo<Components>(
    () => ({
      pre({ children }) {
        return <>{children}</>;
      },
      code({ className, children, ...props }) {
        const isBlock = Boolean(className) || (typeof children === 'string' && children.includes('\n'));
        if (!isBlock) {
          return (
            <code
              className="break-words rounded-md bg-[var(--cgpt-surface)] px-1.5 py-0.5 text-[13.5px] font-medium text-[var(--cgpt-text)]"
              {...props}
            >
              {children}
            </code>
          );
        }
        return <CodeBlock className={className}>{children}</CodeBlock>;
      },
      p({ children }) {
        return <p className="mb-3.5 last:mb-0">{children}</p>;
      },
      ul({ children }) {
        return <ul className="mb-3.5 list-disc space-y-1.5 pl-6 last:mb-0">{children}</ul>;
      },
      ol({ children }) {
        return <ol className="mb-3.5 list-decimal space-y-1.5 pl-6 last:mb-0">{children}</ol>;
      },
      li({ children }) {
        return <li className="leading-[1.7]">{children}</li>;
      },
      h1({ children }) {
        return <h1 className="mb-3 mt-6 text-[22px] font-semibold tracking-tight first:mt-0">{children}</h1>;
      },
      h2({ children }) {
        return <h2 className="mb-2.5 mt-5 text-[19px] font-semibold tracking-tight first:mt-0">{children}</h2>;
      },
      h3({ children }) {
        return <h3 className="mb-2 mt-4 text-[16.5px] font-semibold tracking-tight first:mt-0">{children}</h3>;
      },
      blockquote({ children }) {
        return (
          <blockquote className="my-3.5 border-l-2 border-[var(--cgpt-text-muted)] pl-4 text-[var(--cgpt-text-secondary)]">
            {children}
          </blockquote>
        );
      },
      hr() {
        return <hr className="my-5 border-[var(--cgpt-border)]" />;
      },
      a({ href, children }) {
        const workspaceLink = onOpenWorkspaceFile ? parseWorkspaceLinkHref(href, basePath) : null;
        if (workspaceLink && onOpenWorkspaceFile) {
          return (
            <button
              type="button"
              onClick={() => onOpenWorkspaceFile(workspaceLink.path, workspaceLink.line)}
              title={`Open /workspace/${workspaceLink.path}${workspaceLink.line ? ` at line ${workspaceLink.line}` : ''} in Files & Terminal`}
              className="inline-flex items-baseline gap-1 font-medium underline decoration-[var(--cgpt-text-muted)] underline-offset-2 transition hover:decoration-[var(--cgpt-text)]"
            >
              <FileCode2 className="inline h-3.5 w-3.5 translate-y-[2px] text-[var(--cgpt-text-secondary)]" />
              <span>{children}</span>
            </button>
          );
        }
        return (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            className="font-medium underline decoration-[var(--cgpt-text-muted)] underline-offset-2 transition hover:decoration-[var(--cgpt-text)]"
          >
            {children}
          </a>
        );
      },
      img({ src, alt }) {
        const workspaceImage = conversationId ? parseWorkspaceLinkHref(src, basePath) : null;
        const resolvedSrc =
          workspaceImage && conversationId
            ? workspaceDownloadUrl(conversationId, workspaceImage.path, true)
            : src;
        const filename = workspaceImage?.path.split('/').filter(Boolean).pop();
        return (
          <button
            type="button"
            onClick={() =>
              resolvedSrc &&
              openImage({
                src: resolvedSrc,
                alt: alt || filename || 'Image',
                filename,
                downloadUrl:
                  workspaceImage && conversationId
                    ? workspaceDownloadUrl(conversationId, workspaceImage.path, false)
                    : undefined,
                onOpenFile:
                  workspaceImage && onOpenWorkspaceFile
                    ? () => onOpenWorkspaceFile(workspaceImage.path, workspaceImage.line)
                    : undefined,
              })
            }
            title="Click to zoom image"
            className="group/md-img my-3 block max-w-full cursor-zoom-in rounded-xl text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cgpt-text-muted)]"
          >
            <img
              src={resolvedSrc}
              alt={alt || ''}
              className="max-h-[460px] max-w-full rounded-xl border border-[var(--cgpt-border)] object-contain shadow-sm transition group-hover/md-img:border-[var(--cgpt-text-muted)]"
            />
          </button>
        );
      },
      table({ children }) {
        return (
          <div className="my-4 overflow-x-auto rounded-xl border border-[var(--cgpt-border)]">
            <table className="w-full border-collapse text-left text-sm">{children}</table>
          </div>
        );
      },
      th({ children }) {
        return (
          <th className="border-b border-[var(--cgpt-border)] bg-[var(--cgpt-surface)] px-3.5 py-2.5 font-semibold">
            {children}
          </th>
        );
      },
      td({ children }) {
        return <td className="border-b border-[var(--cgpt-border)] px-3.5 py-2.5">{children}</td>;
      },
    }),
    [basePath, conversationId, onOpenWorkspaceFile, openImage]
  );

  return (
    <div className="ensemble-markdown min-w-0 max-w-full break-words [overflow-wrap:anywhere] text-[15.5px] leading-[1.72] text-[var(--cgpt-text)]">
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={REHYPE_PLUGINS}
        components={components}
        urlTransform={keepWorkspaceUrls}
      >
        {normalizedContent}
      </ReactMarkdown>
    </div>
  );
});
