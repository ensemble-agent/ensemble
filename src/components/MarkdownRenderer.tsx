import { memo, useMemo, useState, type ReactNode } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeHighlight from 'rehype-highlight';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';
import { Check, Copy, FileCode2 } from 'lucide-react';
import { copyToClipboard } from '../lib/clipboard';
import { workspaceDownloadUrl } from '../lib/api';
import { KATEX_OPTIONS, normalizeLatexDelimiters } from '../../shared/markdown-math';
import { parseWorkspaceLinkHref } from '../lib/workspaceLinks';
import { useImageLightbox } from './ImageLightbox';

const REMARK_PLUGINS = [remarkGfm, remarkMath];
const REHYPE_PLUGINS = [
  [rehypeKatex, KATEX_OPTIONS],
  rehypeHighlight,
] as unknown as NonNullable<React.ComponentProps<typeof ReactMarkdown>['rehypePlugins']>;

interface CodeBlockProps {
  className?: string;
  children?: ReactNode;
}

function CodeBlock({ className, children }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const match = /language-(\w+)/.exec(className || '');
  const language = match?.[1] ?? 'text';

  const extractText = (node: ReactNode): string => {
    if (typeof node === 'string') return node;
    if (Array.isArray(node)) return node.map(extractText).join('');
    if (node && typeof node === 'object' && 'props' in node) {
      return extractText((node as { props?: { children?: ReactNode } }).props?.children);
    }
    return '';
  };

  const rawCode = extractText(children).replace(/\n$/, '');

  const handleCopy = async () => {
    const ok = await copyToClipboard(rawCode);
    if (!ok) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="my-4 max-w-full overflow-hidden rounded-xl border border-black/8 bg-[var(--cgpt-code-bg)] dark:border-white/10">
      <div className="flex items-center justify-between bg-[var(--cgpt-code-header)] px-4 py-2 text-xs text-[var(--cgpt-text-secondary)]">
        <span className="font-mono text-[12px] lowercase">{language}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[12px] font-medium transition hover:text-[var(--cgpt-text)]"
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5" />
              <span>Copied!</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" />
              <span>Copy code</span>
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-4 text-[13.5px] leading-[1.6]">
        <code className={className}>{children}</code>
      </pre>
    </div>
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
