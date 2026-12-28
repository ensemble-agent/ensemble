import type { IncomingMessage } from 'node:http';
import WebSocket from 'ws';
import type { UserPublic } from '../../shared/types.js';
import { getSiteSettings, getUserConversation } from '../db.js';
import { BROWSER_CDP_PROXY_PORT, browserManager } from './manager.js';

interface CdpTarget {
  id: string;
  type: string;
  title?: string;
  url?: string;
  webSocketDebuggerUrl?: string;
}

interface PendingCdp {
  resolve: (value: Record<string, unknown>) => void;
  reject: (err: Error) => void;
}

async function resolvePageTarget(containerName: string): Promise<CdpTarget> {
  const res = await fetch(`http://${containerName}:${BROWSER_CDP_PROXY_PORT}/json/list`, {
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) {
    throw new Error(`Failed to list browser pages (HTTP ${res.status})`);
  }
  const targets = (await res.json()) as CdpTarget[];
  const page = targets.find((t) => t.type === 'page');
  if (!page) throw new Error('No active browser page target found.');
  return page;
}

export async function handleBrowserWs(
  req: IncomingMessage,
  clientWs: WebSocket,
  user: UserPublic,
  conversationId: string
): Promise<void> {
  void req;
  const send = (payload: Record<string, unknown>) => {
    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(JSON.stringify(payload));
    }
  };

  const settings = getSiteSettings();
  if (!settings.browserEnabled) {
    send({ type: 'error', message: 'Browser automation is disabled by an administrator.' });
    clientWs.close(1008, 'Disabled');
    return;
  }

  const conv = getUserConversation(conversationId, user.id);
  if (!conv) {
    send({ type: 'error', message: 'Conversation not found.' });
    clientWs.close(1008, 'Not found');
    return;
  }

  const containerName = browserManager.getContainerEndpointHost(conversationId);
  if (!containerName) {
    send({ type: 'status', status: 'stopped' });
    clientWs.close(1000, 'Browser not running');
    return;
  }

  let cdpWs: WebSocket | null = null;
  let seq = 1;
  const pending = new Map<number, PendingCdp>();
  let closed = false;
  let mainFrameId: string | null = null;
  const sendLoading = (loading: boolean) => {
    send({ type: 'loading', loading });
  };

  const callCdp = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      if (!cdpWs || cdpWs.readyState !== WebSocket.OPEN) {
        reject(new Error('CDP socket closed'));
        return;
      }
      const id = (seq += 1);
      pending.set(id, { resolve, reject });
      cdpWs.send(JSON.stringify({ id, method, params }));
    });

  const emitNavMeta = async () => {
    try {
      const hist = await callCdp('Page.getNavigationHistory');
      const idx = Number(hist.currentIndex ?? 0);
      const entries = Array.isArray(hist.entries)
        ? (hist.entries as Array<{ url?: string; title?: string }>)
        : [];
      const cur = entries[idx];
      const url = cur?.url ?? '';
      const title = cur?.title ?? '';
      browserManager.touch(conversationId, { url, title });
      send({
        type: 'meta',
        url,
        title,
        canGoBack: idx > 0,
        canGoForward: idx < entries.length - 1,
      });
    } catch {
      // ignore transient errors during close
    }
  };

  try {
    const target = await resolvePageTarget(containerName);
    const upstreamUrl = `ws://${containerName}:${BROWSER_CDP_PROXY_PORT}/devtools/page/${target.id}`;
    cdpWs = new WebSocket(upstreamUrl);

    cdpWs.on('open', async () => {
      if (closed) {
        cdpWs?.close();
        return;
      }
      try {
        await callCdp('Page.enable');
        await callCdp('Runtime.enable');
        // Guarantee an exact 4:3 (1280x960) layout viewport regardless of headless chrome padding.
        await callCdp('Emulation.setDeviceMetricsOverride', {
          width: 1280,
          height: 960,
          deviceScaleFactor: 1,
          mobile: false,
        }).catch(() => {});
        try {
          const tree = await callCdp('Page.getFrameTree');
          const frameTree = tree.frameTree as { frame?: { id?: string } } | undefined;
          if (frameTree?.frame?.id) mainFrameId = frameTree.frame.id;
        } catch {
          // ignore
        }
        await emitNavMeta();
        await callCdp('Page.startScreencast', {
          format: 'jpeg',
          quality: 65,
          maxWidth: 1280,
          maxHeight: 960,
          everyNthFrame: 1,
        });
        send({ type: 'status', status: 'connected' });
      } catch (err) {
        send({ type: 'error', message: err instanceof Error ? err.message : String(err) });
      }
    });

    cdpWs.on('message', (raw) => {
      let msg: {
        id?: number;
        method?: string;
        params?: Record<string, unknown>;
        result?: Record<string, unknown>;
        error?: { message?: string };
      };
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (typeof msg.id === 'number') {
        const p = pending.get(msg.id);
        if (p) {
          pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message || 'CDP error'));
          else p.resolve(msg.result ?? {});
        }
        return;
      }
      if (msg.method === 'Page.screencastFrame' && msg.params) {
        const sessionId = msg.params.sessionId;
        const data = typeof msg.params.data === 'string' ? msg.params.data : '';
        const metadata = msg.params.metadata ?? {};
        if (sessionId !== undefined) {
          cdpWs?.send(
            JSON.stringify({
              id: (seq += 1),
              method: 'Page.screencastFrameAck',
              params: { sessionId },
            })
          );
        }
        if (data) {
          send({ type: 'frame', data, metadata });
        }
      } else if (msg.method === 'Page.frameStartedLoading') {
        const fid = typeof msg.params?.frameId === 'string' ? msg.params.frameId : null;
        if (!fid || !mainFrameId || fid === mainFrameId) {
          sendLoading(true);
        }
      } else if (msg.method === 'Page.frameStoppedLoading') {
        const fid = typeof msg.params?.frameId === 'string' ? msg.params.frameId : null;
        if (!fid || !mainFrameId || fid === mainFrameId) {
          sendLoading(false);
          void emitNavMeta();
        }
      } else if (
        msg.method === 'Page.frameNavigated' ||
        msg.method === 'Page.navigatedWithinDocument' ||
        msg.method === 'Page.loadEventFired'
      ) {
        if (msg.method === 'Page.loadEventFired') sendLoading(false);
        void emitNavMeta();
      }
    });

    cdpWs.on('close', () => {
      if (!closed) {
        closed = true;
        send({ type: 'status', status: 'stopped' });
        clientWs.close();
      }
    });

    cdpWs.on('error', (err) => {
      if (!closed) {
        send({ type: 'error', message: err.message });
      }
    });

    clientWs.on('message', async (raw) => {
      let cmd: Record<string, unknown>;
      try {
        cmd = JSON.parse(raw.toString()) as Record<string, unknown>;
      } catch {
        return;
      }
      browserManager.touch(conversationId);
      const type = String(cmd.type ?? '');
      try {
        if (type === 'navigate') {
          const url = typeof cmd.url === 'string' ? cmd.url.trim() : '';
          if (!url) return;
          const withScheme = /^https?:\/\//i.test(url) || url === 'about:blank' ? url : `https://${url}`;
          const parsed = new URL(withScheme);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:' && withScheme !== 'about:blank') {
            send({ type: 'error', message: 'Only http:// and https:// URLs are allowed.' });
            return;
          }
          sendLoading(true);
          await callCdp('Page.navigate', { url: parsed.toString() });
          await emitNavMeta();
        } else if (type === 'back') {
          const hist = await callCdp('Page.getNavigationHistory');
          const idx = Number(hist.currentIndex ?? 0);
          const entries = Array.isArray(hist.entries) ? (hist.entries as Array<{ id: number }>) : [];
          if (idx > 0 && entries[idx - 1]) {
            sendLoading(true);
            await callCdp('Page.navigateToHistoryEntry', { entryId: entries[idx - 1].id });
            await emitNavMeta();
          }
        } else if (type === 'forward') {
          const hist = await callCdp('Page.getNavigationHistory');
          const idx = Number(hist.currentIndex ?? 0);
          const entries = Array.isArray(hist.entries) ? (hist.entries as Array<{ id: number }>) : [];
          if (idx < entries.length - 1 && entries[idx + 1]) {
            sendLoading(true);
            await callCdp('Page.navigateToHistoryEntry', { entryId: entries[idx + 1].id });
            await emitNavMeta();
          }
        } else if (type === 'reload') {
          sendLoading(true);
          await callCdp('Page.reload');
        } else if (type === 'mouse') {
          const eventType = String(cmd.eventType ?? 'mousePressed');
          const x = Math.max(0, Math.round(Number(cmd.x) || 0));
          const y = Math.max(0, Math.round(Number(cmd.y) || 0));
          const button =
            cmd.button === 'right' || cmd.button === 'middle' ? cmd.button : 'left';
          const params: Record<string, unknown> = {
            type: eventType,
            x,
            y,
            button,
            buttons: Number(cmd.buttons ?? (eventType === 'mousePressed' ? 1 : 0)),
            clickCount: Number(cmd.clickCount ?? 1),
          };
          if (eventType === 'mouseWheel') {
            params.deltaX = Number(cmd.deltaX) || 0;
            params.deltaY = Number(cmd.deltaY) || 0;
          }
          await callCdp('Input.dispatchMouseEvent', params);
        } else if (type === 'key') {
          const eventType =
            cmd.eventType === 'keyUp' || cmd.eventType === 'char' ? cmd.eventType : 'keyDown';
          const params: Record<string, unknown> = { type: eventType };
          if (typeof cmd.key === 'string') params.key = cmd.key;
          if (typeof cmd.code === 'string') params.code = cmd.code;
          if (typeof cmd.text === 'string') params.text = cmd.text;
          if (typeof cmd.keyCode === 'number') params.windowsVirtualKeyCode = cmd.keyCode;
          if (typeof cmd.modifiers === 'number') params.modifiers = cmd.modifiers;
          await callCdp('Input.dispatchKeyEvent', params);
        } else if (type === 'text' && typeof cmd.text === 'string') {
          await callCdp('Input.insertText', { text: cmd.text });
        }
      } catch (err) {
        send({ type: 'error', message: err instanceof Error ? err.message : String(err) });
      }
    });

    clientWs.on('close', () => {
      closed = true;
      for (const p of pending.values()) p.reject(new Error('Client disconnected'));
      pending.clear();
      try {
        cdpWs?.close();
      } catch {
        // ignore
      }
    });
  } catch (err) {
    send({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    clientWs.close(1011, 'CDP connect failed');
  }
}
