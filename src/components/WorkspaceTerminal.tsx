import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { Maximize2, Minimize2, RotateCcw, SquareTerminal, Trash2 } from 'lucide-react';

interface WorkspaceTerminalProps {
  conversationId: string;
  expanded?: boolean;
  onToggleExpand?: () => void;
  onCommandComplete?: () => void;
}

export function WorkspaceTerminal({
  conversationId,
  expanded = false,
  onToggleExpand,
  onCommandComplete,
}: WorkspaceTerminalProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const onCommandCompleteRef = useRef(onCommandComplete);
  onCommandCompleteRef.current = onCommandComplete;

  const [sessionNonce, setSessionNonce] = useState(0);
  const [connected, setConnected] = useState(false);
  const [dockerMode, setDockerMode] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !conversationId) return;

    const term = new XTerm({
      cursorBlink: true,
      convertEol: false,
      fontSize: 12.5,
      lineHeight: 1.35,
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
      // ignore initial layout race
    }
    termRef.current = term;
    fitRef.current = fitAddon;

    const initialCols = Math.max(40, term.cols || 100);
    const initialRows = Math.max(10, term.rows || 24);
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws/workspace-terminal?conversationId=${encodeURIComponent(
      conversationId
    )}&cols=${initialCols}&rows=${initialRows}`;
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    let fitRafId: number | null = null;
    let resizeDebounceId: number | null = null;

    const sendWsResize = () => {
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              type: 'resize',
              cols: Math.max(20, term.cols || 100),
              rows: Math.max(8, term.rows || 24),
            })
          );
        }
      } catch {
        // ignore
      }
    };

    const sendResize = (immediate = false) => {
      if (immediate) {
        try {
          fitAddon.fit();
          sendWsResize();
        } catch {
          // ignore
        }
        return;
      }

      if (fitRafId !== null) {
        window.cancelAnimationFrame(fitRafId);
      }
      fitRafId = window.requestAnimationFrame(() => {
        fitRafId = null;
        try {
          fitAddon.fit();
        } catch {
          // ignore
        }
      });

      if (resizeDebounceId !== null) {
        window.clearTimeout(resizeDebounceId);
      }
      resizeDebounceId = window.setTimeout(() => {
        resizeDebounceId = null;
        sendWsResize();
      }, 90);
    };

    ws.onopen = () => {
      setConnected(true);
      setError(null);
      sendResize(true);
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as {
          type?: string;
          data?: string;
          dockerMode?: boolean;
          exitCode?: number;
          message?: string;
        };
        if (msg.type === 'ready') {
          setDockerMode(Boolean(msg.dockerMode));
          sendResize(true);
        } else if (msg.type === 'output' && typeof msg.data === 'string') {
          term.write(msg.data);
          // When prompt returns or newline finishes, let parent refresh file tree gently if needed
        } else if (msg.type === 'exit') {
          term.writeln(`\r\n\x1b[90m[shell exited with code ${msg.exitCode ?? 0}]\x1b[0m`);
          onCommandCompleteRef.current?.();
        } else if (msg.type === 'error' && msg.message) {
          setError(msg.message);
          term.writeln(`\r\n\x1b[31mError: ${msg.message}\x1b[0m`);
        }
      } catch {
        // ignore
      }
    };

    ws.onerror = () => {
      setConnected(false);
      setError('Terminal WebSocket connection failed.');
    };

    ws.onclose = () => {
      setConnected(false);
    };

    const dataSub = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
        if (data === '\r' || data === '\n') {
          window.setTimeout(() => onCommandCompleteRef.current?.(), 450);
        }
      }
    });

    const observer = new ResizeObserver(() => {
      sendResize();
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
      if (fitRafId !== null) window.cancelAnimationFrame(fitRafId);
      if (resizeDebounceId !== null) window.clearTimeout(resizeDebounceId);
      dataSub.dispose();
      try {
        ws.close();
      } catch {
        // ignore
      }
      term.dispose();
      wsRef.current = null;
      termRef.current = null;
      fitRef.current = null;
    };
  }, [conversationId, sessionNonce]);

  const sendInterrupt = useCallback(() => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'signal', signal: 'SIGINT' }));
      termRef.current?.focus();
    }
  }, []);

  const handleRestart = useCallback(() => {
    setError(null);
    setSessionNonce((n) => n + 1);
  }, []);

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-2xl border border-[var(--cgpt-border)] bg-[#0c0d10]">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-[#14161b] px-3 py-2 text-xs text-zinc-200">
        <div className="flex min-w-0 items-center gap-2">
          <SquareTerminal className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
          <span className="truncate font-medium">Bash Terminal</span>
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
              connected
                ? 'bg-emerald-500/15 text-emerald-300'
                : 'bg-zinc-500/20 text-zinc-400'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                connected ? 'bg-emerald-400' : 'bg-zinc-500'
              }`}
            />
            {connected
              ? dockerMode
                ? 'Container /workspace'
                : 'Workspace'
              : 'Disconnected'}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={sendInterrupt}
            title="Send Ctrl+C"
            className="rounded-md px-2 py-1 font-mono text-[11px] text-zinc-300 transition hover:bg-white/10 hover:text-white"
          >
            Ctrl+C
          </button>
          <button
            type="button"
            onClick={() => {
              termRef.current?.clear();
              termRef.current?.focus();
            }}
            title="Clear terminal"
            className="rounded-md p-1.5 text-zinc-300 transition hover:bg-white/10 hover:text-white"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={handleRestart}
            title="Restart bash session"
            className="rounded-md p-1.5 text-zinc-300 transition hover:bg-white/10 hover:text-white"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
          {onToggleExpand && (
            <motion.button
              type="button"
              onClick={onToggleExpand}
              whileHover={{ scale: 1.06 }}
              whileTap={{ scale: 0.9 }}
              transition={{ type: 'spring', stiffness: 480, damping: 28 }}
              aria-label={expanded ? 'Restore split height' : 'Expand terminal'}
              title={expanded ? 'Restore split height' : 'Expand terminal'}
              className="hidden items-center justify-center rounded-md p-1.5 text-zinc-300 transition-colors hover:bg-white/10 hover:text-white lg:inline-flex"
            >
              <AnimatePresence mode="wait" initial={false}>
                <motion.span
                  key={expanded ? 'minimize' : 'maximize'}
                  initial={{ opacity: 0, scale: 0.65, rotate: expanded ? -45 : 45 }}
                  animate={{ opacity: 1, scale: 1, rotate: 0 }}
                  exit={{ opacity: 0, scale: 0.65, rotate: expanded ? 45 : -45 }}
                  transition={{ type: 'spring', stiffness: 500, damping: 28 }}
                  className="inline-flex"
                >
                  {expanded ? (
                    <Minimize2 className="h-3.5 w-3.5" />
                  ) : (
                    <Maximize2 className="h-3.5 w-3.5" />
                  )}
                </motion.span>
              </AnimatePresence>
            </motion.button>
          )}
        </div>
      </div>

      {error && (
        <div className="shrink-0 border-b border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-[11.5px] text-rose-300">
          {error}
        </div>
      )}

      <div
        ref={containerRef}
        onClick={() => termRef.current?.focus()}
        data-no-swipe="true"
        className="min-h-0 flex-1 p-2"
      />
    </div>
  );
}
