import {
  Bold,
  Code,
  FileCode2,
  Heading2,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  Quote,
  Strikethrough,
} from 'lucide-react';

export type MarkdownToolbarAction =
  | 'bold'
  | 'italic'
  | 'strike'
  | 'code'
  | 'heading'
  | 'bullet'
  | 'ordered'
  | 'quote'
  | 'codeblock'
  | 'link';

interface MarkdownToolbarProps {
  onAction: (action: MarkdownToolbarAction) => void;
}

const BUTTONS: Array<{
  action: MarkdownToolbarAction;
  label: string;
  shortcut?: string;
  Icon: typeof Bold;
}> = [
  { action: 'bold', label: 'Bold', shortcut: 'Ctrl+B', Icon: Bold },
  { action: 'italic', label: 'Italic', shortcut: 'Ctrl+I', Icon: Italic },
  { action: 'strike', label: 'Strikethrough', Icon: Strikethrough },
  { action: 'code', label: 'Inline code', shortcut: 'Ctrl+E', Icon: Code },
  { action: 'heading', label: 'Heading', Icon: Heading2 },
  { action: 'bullet', label: 'Bullet list', Icon: List },
  { action: 'ordered', label: 'Numbered list', Icon: ListOrdered },
  { action: 'quote', label: 'Quote', Icon: Quote },
  { action: 'codeblock', label: 'Code block', Icon: FileCode2 },
  { action: 'link', label: 'Link', Icon: LinkIcon },
];

export function MarkdownToolbar({ onAction }: MarkdownToolbarProps) {
  return (
    <div className="flex flex-wrap items-center gap-0.5 border-b border-[var(--cgpt-border)]/70 px-2 py-1">
      {BUTTONS.map(({ action, label, shortcut, Icon }) => (
        <button
          key={action}
          type="button"
          onMouseDown={(e) => {
            // Keep textarea focus & selection intact when clicking toolbar buttons
            e.preventDefault();
          }}
          onClick={() => onAction(action)}
          title={shortcut ? `${label} (${shortcut})` : label}
          aria-label={label}
          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--cgpt-text-muted)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
        >
          <Icon className="h-3.5 w-3.5" />
        </button>
      ))}
    </div>
  );
}
