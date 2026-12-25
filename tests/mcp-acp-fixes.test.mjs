import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  AGENT_METHODS,
  CLIENT_METHODS,
  PROTOCOL_VERSION,
  client,
  ndJsonStream,
} from '@agentclientprotocol/sdk';

const dataDir = mkdtempSync(join(tmpdir(), 'ensemble-mcp-acp-fixes-'));
process.env.ENSEMBLE_DATA_DIR = dataDir;
process.env.ENSEMBLE_DISABLE_DOCKER = '1';

const {
  createConversation,
  createUser,
  getModelEntry,
  getProvider,
  installMarketplaceMcpServer,
  updateConversation,
  upsertMcpServer,
  upsertUserMcpCredential,
} = await import('../dist/server/db.js');
const { AcpManager } = await import('../dist/server/acp-manager.js');
const { nodeReadableToWeb, nodeWritableToWeb } = await import('../dist/server/stream-utils.js');

test.after(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

async function listen(server) {
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  const addr = server.address();
  return `http://127.0.0.1:${addr.port}`;
}

test('demo-acp-agent initializes Streamable HTTP MCP with SSE, sanitizes tool names, and calls tools', async () => {
  const seenMethods = [];
  const seenSessionIds = [];
  const sessionId = 'sess-mcp-42';

  // Mock strict Streamable HTTP MCP server requiring initialize + Mcp-Session-Id + SSE responses
  const mcpServer = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    seenMethods.push(body.method);
    const incomingSid = req.headers['mcp-session-id'];
    if (incomingSid) seenSessionIds.push({ method: body.method, sid: incomingSid });

    if (body.method === 'initialize') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Mcp-Session-Id': sessionId,
      });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            protocolVersion: '2025-03-26',
            capabilities: { tools: {} },
            serverInfo: { name: 'strict-mcp', version: '1.0.0' },
          },
        })
      );
      return;
    }

    if (body.method === 'notifications/initialized') {
      res.writeHead(202);
      res.end();
      return;
    }

    if (incomingSid !== sessionId) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32000, message: 'Missing Mcp-Session-Id' } }));
      return;
    }

    if (body.method === 'tools/list') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const payload = JSON.stringify({
        jsonrpc: '2.0',
        id: body.id,
        result: {
          tools: [
            {
              name: 'browser.navigate',
              description: 'Navigate to a URL',
              inputSchema: {
                type: 'object',
                properties: { url: { type: 'string' } },
                required: ['url'],
              },
            },
          ],
        },
      });
      res.end(`event: message\ndata: ${payload}\n\n`);
      return;
    }

    if (body.method === 'tools/call') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const payload = JSON.stringify({
        jsonrpc: '2.0',
        id: body.id,
        result: {
          content: [{ type: 'text', text: `navigated:${body.params?.arguments?.url}` }],
        },
      });
      res.end(`event: message\ndata: ${payload}\n\n`);
      return;
    }

    res.writeHead(404);
    res.end();
  });

  // Mock OpenAI-compatible LLM server that verifies the sanitized tool name and invokes it once
  let llmRound = 0;
  let capturedTools = [];
  let toolResultSeen = '';
  const llmServer = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    llmRound += 1;

    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (llmRound === 1) {
      capturedTools = (body.tools ?? []).map((t) => t.function?.name);
      const toolName = 'mcp_pw_srv_browser_navigate';
      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_nav_1',
                    function: { name: toolName, arguments: '{"url":"https://example.com"}' },
                  },
                ],
              },
            },
          ],
        })}\n\n`
      );
      res.end('data: [DONE]\n\n');
      return;
    }

    const toolMsg = (body.messages ?? []).find((m) => m.role === 'tool');
    toolResultSeen = toolMsg?.content || '';
    res.write(
      `data: ${JSON.stringify({
        choices: [{ delta: { content: 'Done' } }],
      })}\n\n`
    );
    res.end('data: [DONE]\n\n');
  });

  const mcpUrl = await listen(mcpServer);
  const llmUrl = await listen(llmServer);

  const agentProc = spawn(process.execPath, [resolve('dist/server/demo-acp-agent.js')], {
    env: {
      ...process.env,
      ENSEMBLE_HARNESS_GATEWAY_URL: llmUrl,
      ENSEMBLE_HARNESS_API_FORMAT: 'openai-compatible',
      ENSEMBLE_HARNESS_MODEL: 'gpt-test',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  try {
    const stream = ndJsonStream(nodeWritableToWeb(agentProc.stdin), nodeReadableToWeb(agentProc.stdout));
    const app = client({ name: 'test-client' })
      .onNotification(CLIENT_METHODS.session_update, async () => {})
      .onRequest(CLIENT_METHODS.session_request_permission, async ({ params }) => ({
        outcome: { outcome: 'selected', optionId: params.options[0].optionId },
      }));
    const conn = app.connect(stream);

    await conn.agent.request(AGENT_METHODS.initialize, {
      protocolVersion: PROTOCOL_VERSION,
      clientInfo: { name: 'test', title: 'Test', version: '0.1.0' },
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: true },
    });

    const created = await conn.agent.request(AGENT_METHODS.session_new, {
      cwd: dataDir,
      mcpServers: [
        {
          type: 'http',
          name: 'pw.srv',
          url: mcpUrl,
          headers: [{ name: 'Authorization', value: 'Bearer test-token' }],
        },
      ],
    });

    await conn.agent.request(AGENT_METHODS.session_prompt, {
      sessionId: created.sessionId,
      prompt: [{ type: 'text', text: 'Navigate to example.com' }],
      _meta: { ensemble: { model: 'gpt-test', rawUserPrompt: 'Navigate to example.com' } },
    });

    assert.deepEqual(seenMethods, ['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
    assert.ok(seenSessionIds.some((s) => s.method === 'tools/list' && s.sid === sessionId));
    assert.ok(seenSessionIds.some((s) => s.method === 'tools/call' && s.sid === sessionId));
    assert.ok(capturedTools.includes('mcp_pw_srv_browser_navigate'), `Expected sanitized tool name, got: ${capturedTools.join(', ')}`);
    assert.equal(toolResultSeen, 'navigated:https://example.com');
  } finally {
    agentProc.kill('SIGKILL');
    mcpServer.close();
    llmServer.close();
  }
});

test('AcpManager.ensureSession recreates live session when active MCP servers change', async () => {
  const user = createUser({
    username: `mcpreload_${Date.now()}`,
    email: `mcpreload_${Date.now()}@example.com`,
    passwordHash: 'hash',
    role: 'user',
  });
  const provider = getProvider('ensemble-sandbox');
  const modelEntry = getModelEntry('model-ensemble-sandbox-pro');
  assert.ok(provider);
  assert.ok(modelEntry);

  const conv = createConversation({
    id: `conv_mcpreload_${Date.now()}`,
    userId: user.id,
    title: 'MCP Reload Test',
    modelEntryId: modelEntry.id,
    permissionPolicy: 'auto-all',
  });

  const srv = upsertMcpServer({
    name: `reload_srv_${Date.now()}`,
    description: 'Reload test MCP',
    transport: 'http',
    url: 'https://example.com/mcp',
    authMode: 'none',
    enabled: true,
    publishedToMarketplace: true,
    defaultEnabled: true,
    ownerUserId: null,
  });

  const manager = new AcpManager(() => {});
  try {
    const s1 = await manager.ensureSession({
      conversationId: conv.id,
      userId: user.id,
      userRole: 'user',
      provider,
      modelEntry,
      account: null,
      permissionPolicy: 'auto-all',
    });

    // Reusing with unchanged MCP selection keeps the exact same session
    const s1Again = await manager.ensureSession({
      conversationId: conv.id,
      userId: user.id,
      userRole: 'user',
      provider,
      modelEntry,
      account: null,
      permissionPolicy: 'auto-all',
    });
    assert.equal(s1Again.acpSessionId, s1.acpSessionId);

    // Installing a marketplace MCP server changes the user's active MCP set
    installMarketplaceMcpServer(user.id, srv.id);
    const s2 = await manager.ensureSession({
      conversationId: conv.id,
      userId: user.id,
      userRole: 'user',
      provider,
      modelEntry,
      account: null,
      permissionPolicy: 'auto-all',
    });
    assert.notEqual(s2.acpSessionId, s1.acpSessionId);

    // Toggling the user's default off also recreates the session
    upsertUserMcpCredential({ userId: user.id, serverId: srv.id, disabled: true });
    const s3 = await manager.ensureSession({
      conversationId: conv.id,
      userId: user.id,
      userRole: 'user',
      provider,
      modelEntry,
      account: null,
      permissionPolicy: 'auto-all',
    });
    assert.notEqual(s3.acpSessionId, s2.acpSessionId);

    // Per-chat mcpServerIds override enabling it recreates the session
    updateConversation(conv.id, user.id, { mcpServerIds: [srv.id] });
    const s4 = await manager.ensureSession({
      conversationId: conv.id,
      userId: user.id,
      userRole: 'user',
      provider,
      modelEntry,
      account: null,
      permissionPolicy: 'auto-all',
    });
    assert.notEqual(s4.acpSessionId, s3.acpSessionId);
  } finally {
    await manager.closeAll();
  }
});

test('demo-acp-agent completes more than 12 consecutive tool-call rounds without hitting max_turn_requests', async () => {
  const totalToolRounds = 15;
  let toolCallsExecuted = 0;
  let llmRound = 0;
  let finalText = '';

  const mcpServer = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body.method === 'initialize') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'loop', version: '1.0' } },
        })
      );
      return;
    }
    if (body.method === 'notifications/initialized') {
      res.writeHead(202);
      res.end();
      return;
    }
    if (body.method === 'tools/list') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            tools: [
              {
                name: 'step',
                description: 'Run one step',
                inputSchema: { type: 'object', properties: { n: { type: 'integer' } } },
              },
            ],
          },
        })
      );
      return;
    }
    if (body.method === 'tools/call') {
      toolCallsExecuted += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: { content: [{ type: 'text', text: `step_${toolCallsExecuted}` }] },
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const llmServer = createServer(async (req, res) => {
    for await (const _ of req) {
      // drain
    }
    llmRound += 1;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (llmRound <= totalToolRounds) {
      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: `call_step_${llmRound}`,
                    function: { name: 'mcp_loop_step', arguments: JSON.stringify({ n: llmRound }) },
                  },
                ],
              },
            },
          ],
        })}\n\n`
      );
      res.end('data: [DONE]\n\n');
      return;
    }
    res.write(
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'Completed all 15 rounds' } }] })}\n\n`
    );
    res.end('data: [DONE]\n\n');
  });

  const mcpUrl = await listen(mcpServer);
  const llmUrl = await listen(llmServer);

  const agentProc = spawn(process.execPath, [resolve('dist/server/demo-acp-agent.js')], {
    env: {
      ...process.env,
      ENSEMBLE_HARNESS_GATEWAY_URL: llmUrl,
      ENSEMBLE_HARNESS_API_FORMAT: 'openai-compatible',
      ENSEMBLE_HARNESS_MODEL: 'gpt-test',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  try {
    const stream = ndJsonStream(nodeWritableToWeb(agentProc.stdin), nodeReadableToWeb(agentProc.stdout));
    const app = client({ name: 'test-client' })
      .onNotification(CLIENT_METHODS.session_update, async ({ params }) => {
        if (params.update.sessionUpdate === 'agent_message_chunk' && params.update.content.type === 'text') {
          finalText += params.update.content.text;
        }
      })
      .onRequest(CLIENT_METHODS.session_request_permission, async ({ params }) => ({
        outcome: { outcome: 'selected', optionId: params.options[0].optionId },
      }));
    const conn = app.connect(stream);

    await conn.agent.request(AGENT_METHODS.initialize, {
      protocolVersion: PROTOCOL_VERSION,
      clientInfo: { name: 'test', title: 'Test', version: '0.1.0' },
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: true },
    });

    const created = await conn.agent.request(AGENT_METHODS.session_new, {
      cwd: dataDir,
      mcpServers: [{ type: 'http', name: 'loop', url: mcpUrl, headers: [] }],
    });

    const promptRes = await conn.agent.request(AGENT_METHODS.session_prompt, {
      sessionId: created.sessionId,
      prompt: [{ type: 'text', text: 'Run 15 steps' }],
      _meta: { ensemble: { model: 'gpt-test', rawUserPrompt: 'Run 15 steps' } },
    });

    assert.equal(promptRes.stopReason, 'end_turn');
    assert.equal(toolCallsExecuted, totalToolRounds);
    assert.equal(llmRound, totalToolRounds + 1);
    assert.equal(finalText, 'Completed all 15 rounds');
  } finally {
    agentProc.kill('SIGKILL');
    mcpServer.close();
    llmServer.close();
  }
});
