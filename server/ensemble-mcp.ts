import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Request, Response } from 'express';
import type { WsServerMessage } from '../shared/types.js';
import { verifyMcpSessionToken } from './auth.js';
import {
  DATA_DIR,
  createPortForward,
  deletePortForward,
  getPortForwardById,
  getSiteSettings,
  getUserConversation,
  listUserPortForwards,
} from './db.js';
import { scanConversationListeningPorts } from './port-scanner.js';
import { resolvePublicBaseUrl } from './public-url.js';

function buildForwardPublicUrl(baseUrl: string, f: { id: string; publicAccess: boolean; shareToken: string }): {
  proxyPath: string;
  url: string;
} {
  const proxyPath = f.publicAccess ? `/p/${f.id}/` : `/p/${f.id}/?token=${f.shareToken}`;
  return { proxyPath, url: `${baseUrl}${proxyPath}` };
}

type BroadcastFn = (conversationId: string, msg: WsServerMessage) => void;

export const MCP_BRIDGE_HOST_DIR = resolve(DATA_DIR, 'mcp');
export const MCP_BRIDGE_CONTAINER_DIR = '/opt/ensemble-mcp';

const MCP_TOOLS = [
  {
    name: 'scan_ports',
    description:
      'Scan all TCP and HTTP servers currently listening inside your chat container, showing process names, HTTP titles, and which ports are already exposed through Ensemble.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'expose_port',
    description:
      'Expose a running web server or API port inside your chat container through Ensemble and return the full public URL (including host) to share with the user (e.g. "The website is running on <url>"). Note: the server inside the container should bind to 0.0.0.0 so Ensemble can proxy traffic to it.',
    inputSchema: {
      type: 'object',
      properties: {
        port: {
          type: 'integer',
          minimum: 1,
          maximum: 65535,
          description: 'Container TCP port number to expose (e.g. 4173, 3000, 8080).',
        },
        label: {
          type: 'string',
          description: 'Short label for this forwarded endpoint (e.g. "Frontend Dev Server").',
        },
        publicAccess: {
          type: 'boolean',
          description: 'Whether anyone with the link can access it without logging into Ensemble (default false).',
        },
      },
      required: ['port'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_port_forwards',
    description: 'List all currently active forwarded ports for this conversation.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'remove_port_forward',
    description: 'Stop and delete a port forward created for this conversation by its forwardId.',
    inputSchema: {
      type: 'object',
      properties: {
        forwardId: {
          type: 'string',
          description: 'The ID of the port forward to remove (e.g. from list_port_forwards).',
        },
      },
      required: ['forwardId'],
      additionalProperties: false,
    },
  },
];

export function ensureMcpBridgeScript(): string {
  mkdirSync(MCP_BRIDGE_HOST_DIR, { recursive: true });
  const scriptPath = resolve(MCP_BRIDGE_HOST_DIR, 'bridge.mjs');
  const script = `#!/usr/bin/env node
import readline from 'node:readline';

const url = process.env.ENSEMBLE_MCP_URL;
const token = process.env.ENSEMBLE_MCP_TOKEN;
if (!url || !token) {
  process.stderr.write('ENSEMBLE_MCP_URL and ENSEMBLE_MCP_TOKEN are required\\n');
  process.exit(1);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return;
  }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
      },
      body: JSON.stringify(parsed),
    });
    const text = await res.text();
    if (text && parsed.id !== undefined) {
      process.stdout.write(text.trim() + '\\n');
    }
  } catch (err) {
    if (parsed.id !== undefined) {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: parsed.id,
        error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
      }) + '\\n');
    }
  }
});
`;
  writeFileSync(scriptPath, script, { mode: 0o755 });
  try {
    chmodSync(scriptPath, 0o755);
  } catch {
    // ignore
  }
  return scriptPath;
}

function jsonRpcResult(id: unknown, result: unknown) {
  return { jsonrpc: '2.0', id, result };
}

function jsonRpcError(id: unknown, code: number, message: string) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

export async function handleEnsembleMcpHttp(
  req: Request,
  res: Response,
  broadcast: BroadcastFn
): Promise<void> {
  if (req.method === 'GET') {
    res.status(405).json({ error: 'Use POST JSON-RPC for Ensemble MCP endpoint' });
    return;
  }
  if (req.method === 'DELETE') {
    res.status(200).json({ ok: true });
    return;
  }

  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const scoped = verifyMcpSessionToken(token);
  if (!scoped) {
    res.status(401).json(jsonRpcError(null, -32001, 'Unauthorized MCP session token'));
    return;
  }

  const conv = getUserConversation(scoped.conversationId, scoped.userId);
  if (!conv) {
    res.status(404).json(jsonRpcError(null, -32004, 'Conversation not found for session scope'));
    return;
  }

  const socketConvId = (req as Request & { ensembleSocketConvId?: string }).ensembleSocketConvId;
  if (socketConvId && socketConvId !== conv.id) {
    res.status(403).json(jsonRpcError(null, -32003, 'MCP token does not match container scope'));
    return;
  }

  const rpc = (req.body ?? {}) as {
    jsonrpc?: string;
    id?: unknown;
    method?: string;
    params?: Record<string, unknown>;
  };
  const id = rpc.id ?? null;

  if (rpc.method === 'notifications/initialized' || rpc.id === undefined) {
    res.status(202).end();
    return;
  }

  if (rpc.method === 'initialize') {
    res.json(
      jsonRpcResult(id, {
        protocolVersion: '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'ensemble', version: '0.3.0' },
      })
    );
    return;
  }

  if (rpc.method === 'ping') {
    res.json(jsonRpcResult(id, {}));
    return;
  }

  if (rpc.method === 'tools/list') {
    res.json(jsonRpcResult(id, { tools: MCP_TOOLS }));
    return;
  }

  if (rpc.method === 'tools/call') {
    const params = rpc.params ?? {};
    const toolName = typeof params.name === 'string' ? params.name : '';
    const args =
      params.arguments && typeof params.arguments === 'object'
        ? (params.arguments as Record<string, unknown>)
        : {};

    const settings = getSiteSettings();
    if (!settings.ensembleMcpEnabled) {
      res.json(
        jsonRpcResult(id, {
          isError: true,
          content: [{ type: 'text', text: 'The Ensemble MCP server is disabled by an administrator.' }],
        })
      );
      return;
    }

    try {
      if (toolName === 'scan_ports') {
        const detected = await scanConversationListeningPorts(conv.id, scoped.userId);
        const forwards = listUserPortForwards(scoped.userId, conv.id);
        res.json(
          jsonRpcResult(id, {
            content: [{ type: 'text', text: JSON.stringify({ detected, forwards }, null, 2) }],
          })
        );
        return;
      }

      if (toolName === 'list_port_forwards') {
        const baseUrl = resolvePublicBaseUrl(conv.id);
        const forwards = listUserPortForwards(scoped.userId, conv.id).map((f) => ({
          ...f,
          ...buildForwardPublicUrl(baseUrl, f),
        }));
        res.json(
          jsonRpcResult(id, {
            content: [{ type: 'text', text: JSON.stringify({ baseUrl, forwards }, null, 2) }],
          })
        );
        return;
      }

      if (toolName === 'expose_port') {
        if (!settings.portForwardingEnabled) {
          throw new Error('Port forwarding is currently disabled by an administrator.');
        }
        const port = Number(args.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          throw new Error('port must be an integer between 1 and 65535.');
        }
        const baseUrl = resolvePublicBaseUrl(conv.id);
        const existingForwards = listUserPortForwards(scoped.userId, conv.id);
        const already = existingForwards.find((f) => f.containerPort === port && f.status === 'active');
        if (already) {
          const { proxyPath, url } = buildForwardPublicUrl(baseUrl, already);
          res.json(
            jsonRpcResult(id, {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify(
                    {
                      forward: already,
                      url,
                      proxyPath,
                      message: `The website is running on ${url}`,
                    },
                    null,
                    2
                  ),
                },
              ],
            })
          );
          return;
        }

        const totalForUser = listUserPortForwards(scoped.userId).filter((f) => f.status === 'active');
        if (totalForUser.length >= settings.maxPortForwardsPerUser) {
          throw new Error(`Maximum active port forwards reached (${settings.maxPortForwardsPerUser}).`);
        }

        const label =
          typeof args.label === 'string' && args.label.trim() ? args.label.trim() : `Port ${port}`;
        const publicAccess = Boolean(args.publicAccess);

        const created = createPortForward({
          userId: scoped.userId,
          conversationId: conv.id,
          containerName: conv.containerName || '',
          containerPort: port,
          label,
          publicAccess,
        });
        broadcast(conv.id, {
          type: 'forwards_updated',
          conversationId: conv.id,
          forwards: listUserPortForwards(scoped.userId, conv.id),
        });
        const { proxyPath, url } = buildForwardPublicUrl(baseUrl, created);

        res.json(
          jsonRpcResult(id, {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  {
                    forward: created,
                    url,
                    proxyPath,
                    message: `The website is running on ${url}`,
                  },
                  null,
                  2
                ),
              },
            ],
          })
        );
        return;
      }

      if (toolName === 'remove_port_forward') {
        const forwardId = typeof args.forwardId === 'string' ? args.forwardId.trim() : '';
        const existing = getPortForwardById(forwardId);
        if (!existing || existing.userId !== scoped.userId || existing.conversationId !== conv.id) {
          throw new Error('Port forward not found in this conversation.');
        }
        deletePortForward(forwardId);
        broadcast(conv.id, {
          type: 'forwards_updated',
          conversationId: conv.id,
          forwards: listUserPortForwards(scoped.userId, conv.id),
        });
        res.json(
          jsonRpcResult(id, {
            content: [{ type: 'text', text: JSON.stringify({ removed: true, forwardId }) }],
          })
        );
        return;
      }

      res.json(jsonRpcError(id, -32601, `Unknown tool: ${toolName}`));
    } catch (err) {
      res.json(
        jsonRpcResult(id, {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        })
      );
    }
    return;
  }

  res.json(jsonRpcError(id, -32601, `Method not found: ${rpc.method ?? ''}`));
}
