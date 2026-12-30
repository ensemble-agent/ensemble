import { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Loader2,
  Play,
  SquareTerminal,
} from 'lucide-react';
import type { ProviderAccount } from '../../shared/types';
import {
  adminCompleteManualAccountAuth,
  adminRelayAccountOAuthCallback,
} from '../lib/api';
import { copyToClipboard } from '../lib/clipboard';
import { notifySaved } from '../lib/toast';

interface AuthShellTerminalProps {
  accountId: string;
  initialCommand: string;
  onSaved: (account: ProviderAccount) => void;
}

export function AuthShellTerminal({
  accountId,
  initialCommand,
  onSaved,
}: AuthShellTerminalProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;

  const [commandInput, setCommandInput] = useState(initialCommand);
  const [launchCount, setLaunchCount] = useState(0);
  const [launchedCommand, setLaunchedCommand] = useState(initialCommand);
  const [connected, setConnected] = useState(false);
  const [detectedUrl, setDetectedUrl] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [showFullUrl, setShowFullUrl] = useState(false);
  const [callbackInput, setCallbackInput] = useState('');
  const [relayMessage, setRelayMessage] = useState<string | null>(null);
  const [cliExitCode, setCliExitCode] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setCommandInput(initialCommand);
    setLaunchedCommand(initialCommand);
    setDetectedUrl(null);
    setCliExitCode(null);
    setError(null);
    setRelayMessage(null);
    setLaunchCount((c) => c + 1);
  }, [accountId, initialCommand]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const term = new XTerm({
      cursorBlink: true,
      convertEol: false,
      fontSize: 12,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      theme: {
        background: '#0c0d10',
        foreground: '#e5e7eb',
        cursor: '#34d399',
        selectionBackground: '#34d39944',
      },
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(el);
    try {
      fitAddon.fit();
    } catch {
      // ignore initial layout timing
    }
    termRef.current = term;

    const initCols = term.cols >= 40 ? term.cols : 96;
    const initRows = term.rows >= 10 ? term.rows : 24;

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws/admin/auth-shell?accountId=${encodeURIComponent(
      accountId
    )}&command=${encodeURIComponent(launchedCommand)}&cols=${initCols}&rows=${initRows}`;
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      setConnected(true);
      setError(null);
      term.focus();
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as {
          type?: string;
          data?: string;
          url?: string;
          exitCode?: number;
          message?: string;
          account?: ProviderAccount;
        };
        if (msg.type === 'output' && typeof msg.data === 'string') {
          term.write(msg.data);
        } else if (msg.type === 'auth_url' && msg.url) {
          setDetectedUrl(msg.url);
        } else if (msg.type === 'cli_exited') {
          setCliExitCode(typeof msg.exitCode === 'number' ? msg.exitCode : 0);
        } else if (msg.type === 'auth_saved' && msg.account) {
          notifySaved('Account connection saved');
          onSavedRef.current(msg.account);
        } else if (msg.type === 'error' && msg.message) {
          setError(msg.message);
          term.writeln(`\r\n\x1b[31mError: ${msg.message}\x1b[0m`);
        }
      } catch {
        // ignore
      }
    };

    ws.onerror = () => {
      setError('Terminal WebSocket connection error.');
      setConnected(false);
    };

    ws.onclose = () => {
      setConnected(false);
    };

    const dataSub = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    });

    const observer = new ResizeObserver(() => {
      try {
        fitAddon.fit();
      } catch {
        // ignore
      }
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
      dataSub.dispose();
      try {
        ws.close();
      } catch {
        // ignore
      }
      term.dispose();
      wsRef.current = null;
      termRef.current = null;
    };
  }, [accountId, launchedCommand, launchCount]);

  const handleRelaunch = useCallback((cmd: string) => {
    setDetectedUrl(null);
    setCliExitCode(null);
    setError(null);
    setRelayMessage(null);
    setLaunchedCommand(cmd);
    setLaunchCount((c) => c + 1);
  }, []);

  const handleSaveConnection = async () => {
    setSaving(true);
    setError(null);
    try {
      const updated = await adminCompleteManualAccountAuth(accountId);
      notifySaved('Account connection saved');
      onSaved(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save connection.');
    } finally {
      setSaving(false);
    }
  };

  const handleRelayCallback = async () => {
    const trimmed = callbackInput.trim();
    if (!trimmed) return;
    setError(null);
    try {
      const res = await adminRelayAccountOAuthCallback(accountId, trimmed);
      setRelayMessage(res.message);
      setCallbackInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to relay loopback callback URL.');
    }
  };

  return (
    <div className="space-y-2.5">
      {/* Command bar */}
      <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/40 p-2">
        <input
          value={commandInput}
          onChange={(e) => setCommandInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleRelaunch(commandInput.trim() || 'bash');
            }
          }}
          placeholder="CLI login command (e.g. codex login --device-auth)"
          className="min-w-0 flex-1 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-2.5 py-1.5 font-mono text-[11px] outline-none"
        />
        <button
          type="button"
          onClick={() => handleRelaunch(commandInput.trim() || 'bash')}
          className="inline-flex h-8 items-center gap-1 rounded-lg bg-[var(--cgpt-text)] px-3 text-[11px] font-semibold text-[var(--cgpt-bg)]"
        >
          <Play className="h-3 w-3" />
          Launch CLI
        </button>
        <button
          type="button"
          onClick={() => {
            setCommandInput('bash');
            handleRelaunch('bash');
          }}
          className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--cgpt-border)] px-2.5 text-[11px] hover:bg-[var(--cgpt-surface)]"
        >
          <SquareTerminal className="h-3 w-3" />
          Bash
        </button>
        <button
          type="button"
          onClick={() => {
            if (wsRef.current?.readyState === WebSocket.OPEN) {
              wsRef.current.send(JSON.stringify({ type: 'signal', signal: 'SIGINT' }));
              termRef.current?.focus();
            }
          }}
          className="inline-flex h-8 items-center rounded-lg border border-[var(--cgpt-border)] px-2.5 font-mono text-[11px] hover:bg-[var(--cgpt-surface)]"
          title="Send Ctrl+C to shell"
        >
          Ctrl+C
        </button>
      </div>

      {/* Captured OAuth URL banner if CLI launched browser helper or printed URL */}
      {detectedUrl && (
        <div className="space-y-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="truncate font-mono text-[11px] text-emerald-200">
              {(() => {
                try {
                  const u = new URL(detectedUrl);
                  return `${u.origin}${u.pathname}`;
                } catch {
                  return 'Detected Sign-In URL';
                }
              })()}
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={async () => {
                  const ok = await copyToClipboard(detectedUrl);
                  if (!ok) return;
                  setCopiedUrl(true);
                  setTimeout(() => setCopiedUrl(false), 1800);
                }}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-emerald-500/40 px-2.5 text-[11px] text-emerald-200 hover:bg-emerald-500/15"
              >
                {copiedUrl ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                {copiedUrl ? 'Copied' : 'Copy'}
              </button>
              <button
                type="button"
                onClick={() => setShowFullUrl((v) => !v)}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-emerald-500/40 px-2.5 text-[11px] text-emerald-200 hover:bg-emerald-500/15"
              >
                {showFullUrl ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                {showFullUrl ? 'Hide URL' : 'Show URL'}
              </button>
              <a
                href={detectedUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-500 px-3 text-[11px] font-semibold text-black hover:opacity-90"
              >
                <ExternalLink className="h-3 w-3" />
                Open OAuth URL
              </a>
            </div>
          </div>
          {showFullUrl && (
            <div className="max-h-20 overflow-y-auto rounded-lg border border-emerald-500/30 bg-black/50 p-2 font-mono text-[10.5px] break-all text-emerald-300">
              {detectedUrl}
            </div>
          )}
          <div className="flex gap-1.5">
            <input
              value={callbackInput}
              onChange={(e) => setCallbackInput(e.target.value)}
              placeholder="Paste localhost redirect URL if browser says connection refused (optional)"
              className="flex-1 rounded-lg border border-emerald-500/30 bg-black/40 px-2 py-1 font-mono text-[10.5px] text-emerald-100 outline-none"
            />
            <button
              type="button"
              disabled={!callbackInput.trim()}
              onClick={handleRelayCallback}
              className="inline-flex h-8 items-center rounded-lg border border-emerald-500/40 px-2.5 text-[10.5px] font-medium text-emerald-200 disabled:opacity-40"
            >
              Relay
            </button>
          </div>
          {relayMessage && (
            <div className="text-[11px] text-emerald-300">{relayMessage}</div>
          )}
        </div>
      )}

      {/* Interactive xterm shell */}
      <div className="overflow-hidden rounded-xl border border-[var(--cgpt-border)] bg-[#0c0d10]">
        <div className="flex items-center justify-between border-b border-white/10 px-3 py-1.5 text-[10.5px] text-zinc-400">
          <span className="font-mono">
            {connected ? 'Interactive PTY Connected' : 'Connecting shell...'}
          </span>
          {cliExitCode !== null && (
            <span className={cliExitCode === 0 ? 'text-emerald-400' : 'text-amber-300'}>
              CLI exited ({cliExitCode})
            </span>
          )}
        </div>
        <div ref={containerRef} className="h-64 w-full px-2 py-1.5 sm:h-72" />
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {/* Save Connection bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/30 px-3 py-2">
        <span className="text-[11px] text-[var(--cgpt-text-muted)]">
          Credentials written inside the shell are stored in this account&apos;s isolated volume.
        </span>
        <button
          type="button"
          disabled={saving}
          onClick={handleSaveConnection}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 text-[11px] font-semibold text-black hover:opacity-90 disabled:opacity-50"
        >
          {saving ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5" />
          )}
          {saving ? 'Verifying & Saving...' : 'Save Connection'}
        </button>
      </div>
    </div>
  );
}
