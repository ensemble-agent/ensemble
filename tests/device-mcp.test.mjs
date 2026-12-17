import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tempDataDir = mkdtempSync(join(tmpdir(), 'ensemble-device-mcp-test-'));
process.env.ENSEMBLE_DATA_DIR = tempDataDir;

const { createConversation, createUser, db, deleteProvider, deleteUserConversation, upsertProvider } =
  await import('../dist/server/db.js');
const { createMcpSessionToken, hashPassword } = await import('../dist/server/auth.js');
const { handleDeviceMcpHttp, mapDeviceToolResultToMcp } = await import('../dist/server/device-mcp.js');
const { consumeMcpToolExecution, clearConversationMcpToolHistory } = await import(
  '../dist/server/mcp-tool-history.js'
);
const {
  cancelApiTurn,
  formatAnthropicToolResultBlock,
  formatOpenAiToolResultMessage,
  normalizeDeviceToolOutcome,
  runDirectApiTurn,
} = await import('../dist/server/api-runner.js');
const { AcpManager } = await import('../dist/server/acp-manager.js');

after(() => {
  db.close();
  rmSync(tempDataDir, { recursive: true, force: true });
});

function createMockRes() {
  const listeners = new Map();
  const state = {
    statusCode: 200,
    payload: null,
    ended: false,
    writableEnded: false,
  };
  const res = {
    get writableEnded() {
      return state.writableEnded;
    },
    status(code) {
      state.statusCode = code;
      return res;
    },
    json(obj) {
      state.payload = obj;
      state.writableEnded = true;
      state.ended = true;
      return res;
    },
    end() {
      state.writableEnded = true;
      state.ended = true;
      return res;
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
    },
    off(event, fn) {
      listeners.get(event)?.delete(fn);
    },
    emit(event) {
      for (const fn of listeners.get(event) ?? []) fn();
    },
  };
  return { res, state };
}

function makeTestUserAndConv(suffix) {
  const user = createUser({
    username: `devmcp_${suffix}_${Date.now()}`,
    email: `devmcp_${suffix}_${Date.now()}@example.com`,
    passwordHash: hashPassword('password123'),
    role: 'user',
  });
  const convId = `conv_dev_${suffix}_${Date.now()}`;
  createConversation({
    id: convId,
    userId: user.id,
    title: 'Device MCP Test',
  });
  const token = createMcpSessionToken(convId, user.id);
  return { user, convId, token };
}

function cleanupUserAndConv(userId, convId) {
  clearConversationMcpToolHistory(convId);
  deleteUserConversation(convId, userId);
  db.prepare('DELETE FROM users WHERE id = ?').run(userId);
}

test('handleDeviceMcpHttp enforces Bearer token, user/conversation ownership, and container socket scope', async () => {
  const u1 = makeTestUserAndConv('auth1');
  const u2 = makeTestUserAndConv('auth2');

  try {
    // 1. Missing token -> 401
    {
      const { res, state } = createMockRes();
      await handleDeviceMcpHttp(
        { method: 'POST', headers: {}, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } },
        res
      );
      assert.equal(state.statusCode, 401);
      assert.equal(state.payload.error.code, -32001);
    }

    // 2. Invalid token -> 401
    {
      const { res, state } = createMockRes();
      await handleDeviceMcpHttp(
        {
          method: 'POST',
          headers: { authorization: 'Bearer invalid.token.here' },
          body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
        },
        res
      );
      assert.equal(state.statusCode, 401);
      assert.equal(state.payload.error.code, -32001);
    }

    // 3. Token signed for conversation owned by u1, but forged/mismatched userId -> 404
    {
      const crossToken = createMcpSessionToken(u1.convId, u2.user.id);
      const { res, state } = createMockRes();
      await handleDeviceMcpHttp(
        {
          method: 'POST',
          headers: { authorization: `Bearer ${crossToken}` },
          body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
        },
        res
      );
      assert.equal(state.statusCode, 404);
      assert.equal(state.payload.error.code, -32004);
    }

    // 4. Container socket scope mismatch -> 403
    {
      const { res, state } = createMockRes();
      await handleDeviceMcpHttp(
        {
          method: 'POST',
          headers: { authorization: `Bearer ${u1.token}` },
          ensembleSocketConvId: u2.convId,
          body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
        },
        res
      );
      assert.equal(state.statusCode, 403);
      assert.equal(state.payload.error.code, -32003);
    }

    // 5. GET / DELETE HTTP verb handling
    {
      const getCall = createMockRes();
      await handleDeviceMcpHttp({ method: 'GET', headers: {} }, getCall.res);
      assert.equal(getCall.state.statusCode, 405);

      const delCall = createMockRes();
      await handleDeviceMcpHttp({ method: 'DELETE', headers: {} }, delCall.res);
      assert.equal(delCall.state.statusCode, 200);
      assert.deepEqual(delCall.state.payload, { ok: true });
    }
  } finally {
    cleanupUserAndConv(u1.user.id, u1.convId);
    cleanupUserAndConv(u2.user.id, u2.convId);
  }
});

test('handleDeviceMcpHttp handles initialize, tools/list, and tools/call success/image/error mapping', async () => {
  const { user, convId, token } = makeTestUserAndConv('rpc');

  const sampleTools = [
    {
      name: 'device_list',
      description: 'List attached devices',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
      name: 'device_shell_exec',
      description: 'Run shell command on attached device',
      inputSchema: {
        type: 'object',
        properties: { command: { type: 'string' }, device: { type: 'string' } },
        required: ['command'],
      },
    },
    {
      name: 'device_screen_capture',
      description: 'Capture device screen',
      inputSchema: { type: 'object', properties: {} },
    },
  ];

  let siteEnabled = true;
  const recordedCalls = [];
  const fakeDeps = {
    getDeviceControlSettings: () => ({
      enabled: siteEnabled,
      toolTimeoutMs: 45_000,
      allowedTools: null,
    }),
    getDeviceToolsForConversation: (uid, cid) => {
      assert.equal(uid, user.id);
      assert.equal(cid, convId);
      return sampleTools;
    },
    callDeviceTool: async (opts) => {
      recordedCalls.push(opts);
      if (opts.tool === 'device_shell_exec') {
        if (opts.args.command === 'sudo rm -rf /') {
          return {
            ok: false,
            error: { code: 'denied_by_user', message: 'User denied shell_exec' },
          };
        }
        return {
          ok: true,
          content: [{ type: 'text', text: 'hello from device\n' }],
          meta: { exitCode: 0 },
        };
      }
      if (opts.tool === 'device_screen_capture') {
        return {
          ok: true,
          content: [{ type: 'image', mimeType: 'image/jpeg', data: 'ZmFrZS1qcGVn' }],
          meta: { width: 1080, height: 2400, scale: 2, display: 0 },
        };
      }
      if (opts.tool === 'device_throw') {
        throw new Error('bridge exploded');
      }
      return { ok: true };
    },
  };

  const rpcCall = async (body) => {
    const { res, state } = createMockRes();
    await handleDeviceMcpHttp(
      {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        ensembleSocketConvId: convId,
        body,
      },
      res,
      fakeDeps
    );
    return state;
  };

  try {
    // initialize & notification
    const initRes = await rpcCall({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    assert.equal(initRes.statusCode, 200);
    assert.equal(initRes.payload.result.serverInfo.name, 'ensemble-device');
    assert.equal(initRes.payload.result.protocolVersion, '2025-03-26');

    const notifRes = await rpcCall({ jsonrpc: '2.0', method: 'notifications/initialized' });
    assert.equal(notifRes.statusCode, 202);

    // tools/list returns device tools when enabled
    const listRes = await rpcCall({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    assert.equal(listRes.statusCode, 200);
    assert.deepEqual(
      listRes.payload.result.tools.map((t) => t.name),
      ['device_list', 'device_shell_exec', 'device_screen_capture']
    );

    // tools/call text + meta success
    const execRes = await rpcCall({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'device_shell_exec', arguments: { command: 'echo hi' } },
    });
    assert.equal(execRes.payload.result.isError, undefined);
    assert.equal(execRes.payload.result.content[0].type, 'text');
    assert.equal(execRes.payload.result.content[0].text, 'hello from device\n');
    assert.match(execRes.payload.result.content[1].text, /"exitCode":0/);
    assert.equal(recordedCalls[0].timeoutMs, 45_000);

    // Also recorded into mcp-tool-history for ACP fallback display
    const histExec = consumeMcpToolExecution({
      conversationId: convId,
      toolName: 'device_shell_exec',
      rawInput: { command: 'echo hi' },
    });
    assert.ok(histExec);
    assert.equal(histExec.serverName, 'device');

    // tools/call image + meta mapping
    const capRes = await rpcCall({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'device_screen_capture', arguments: {} },
    });
    assert.equal(capRes.payload.result.isError, undefined);
    assert.deepEqual(capRes.payload.result.content[0], {
      type: 'image',
      mimeType: 'image/jpeg',
      data: 'ZmFrZS1qcGVn',
    });
    assert.match(capRes.payload.result.content[1].text, /"scale":2/);

    // tools/call ok=false -> isError: true with "code: message"
    const deniedRes = await rpcCall({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'device_shell_exec', arguments: { command: 'sudo rm -rf /' } },
    });
    assert.equal(deniedRes.payload.result.isError, true);
    assert.equal(deniedRes.payload.result.content[0].text, 'denied_by_user: User denied shell_exec');

    // tools/call thrown error -> isError: true
    const errRes = await rpcCall({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'device_throw', arguments: {} },
    });
    assert.equal(errRes.payload.result.isError, true);
    assert.equal(errRes.payload.result.content[0].text, 'bridge exploded');

    // tools/list and tools/call when disabled by admin
    siteEnabled = false;
    const disabledList = await rpcCall({ jsonrpc: '2.0', id: 7, method: 'tools/list' });
    assert.deepEqual(disabledList.payload.result.tools, []);
    const disabledCall = await rpcCall({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: { name: 'device_list', arguments: {} },
    });
    assert.equal(disabledCall.payload.result.isError, true);
    assert.match(disabledCall.payload.result.content[0].text, /disabled_by_admin/);

    // mapDeviceToolResultToMcp fallback for empty ok=true
    assert.deepEqual(mapDeviceToolResultToMcp({ ok: true }), {
      content: [{ type: 'text', text: 'ok' }],
    });

    // closing HTTP response before completion aborts callDeviceTool signal
    siteEnabled = true;
    let closeAborted = false;
    let closeStartedResolve;
    const closeStarted = new Promise((r) => {
      closeStartedResolve = r;
    });
    const { res: abortRes, state: abortState } = createMockRes();
    const abortRpcPromise = handleDeviceMcpHttp(
      {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        ensembleSocketConvId: convId,
        body: {
          jsonrpc: '2.0',
          id: 9,
          method: 'tools/call',
          params: { name: 'device_shell_exec', arguments: { command: 'sleep' } },
        },
      },
      abortRes,
      {
        ...fakeDeps,
        callDeviceTool: (opts) =>
          new Promise((_resolve, reject) => {
            closeStartedResolve();
            opts.signal?.addEventListener(
              'abort',
              () => {
                closeAborted = true;
                const err = new Error('Aborted');
                err.name = 'AbortError';
                reject(err);
              },
              { once: true }
            );
          }),
      }
    );
    await closeStarted;
    abortRes.emit('close');
    await abortRpcPromise;
    assert.equal(closeAborted, true);
    assert.equal(abortState.payload.result.isError, true);
  } finally {
    cleanupUserAndConv(user.id, convId);
  }
});

test('Direct API outcome helpers format Anthropic image blocks and OpenAI text notes correctly', () => {
  const imageOutcome = normalizeDeviceToolOutcome({
    ok: true,
    content: [{ type: 'image', mimeType: 'image/jpeg', data: 'aW1hZ2U=' }],
    meta: { width: 800, height: 600, scale: 1 },
  });
  assert.equal(imageOutcome.isError, false);
  assert.equal(imageOutcome.images.length, 1);

  const anthropicBlock = formatAnthropicToolResultBlock('tu_1', imageOutcome);
  assert.equal(anthropicBlock.type, 'tool_result');
  assert.equal(anthropicBlock.tool_use_id, 'tu_1');
  assert.ok(Array.isArray(anthropicBlock.content));
  assert.deepEqual(anthropicBlock.content[1], {
    type: 'image',
    source: { type: 'base64', media_type: 'image/jpeg', data: 'aW1hZ2U=' },
  });

  const openAiMsg = formatOpenAiToolResultMessage('call_1', imageOutcome);
  assert.equal(openAiMsg.role, 'tool');
  assert.equal(openAiMsg.tool_call_id, 'call_1');
  assert.equal(typeof openAiMsg.content, 'string');
  assert.match(openAiMsg.content, /Image returned \(image\/jpeg\)/);
  assert.match(openAiMsg.content, /"width":800/);

  const errOutcome = normalizeDeviceToolOutcome({
    ok: false,
    error: { code: 'outside_scope', message: 'Path escapes working directory' },
  });
  assert.equal(errOutcome.isError, true);
  assert.equal(errOutcome.text, 'outside_scope: Path escapes working directory');
  assert.equal(formatAnthropicToolResultBlock('tu_2', errOutcome).is_error, true);
});

test('runDirectApiTurn exposes device tools, streams throttled output, passes images to Anthropic, and notes images for OpenAI', async () => {
  const { user, convId } = makeTestUserAndConv('directapi');
  const anthropicPayloads = [];
  const openAiPayloads = [];

  const mockServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));

    if (req.url === '/anthropic/v1/messages') {
      anthropicPayloads.push(body);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (anthropicPayloads.length === 1) {
        res.end(
          [
            `data: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu_shell', name: 'device_shell_exec' } })}`,
            `data: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"command":"build"}' } })}`,
            `data: ${JSON.stringify({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu_shot', name: 'device_screen_capture' } })}`,
            `data: ${JSON.stringify({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{}' } })}`,
            '',
          ].join('\n\n')
        );
      } else {
        res.end(
          `data: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Anthropic done' } })}\n\n`
        );
      }
      return;
    }

    if (req.url === '/openai/chat/completions') {
      openAiPayloads.push(body);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (openAiPayloads.length === 1) {
        res.end(
          [
            `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_shot', function: { name: 'device_screen_capture', arguments: '{}' } }] } }] })}`,
            `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 1, id: 'call_deny', function: { name: 'device_shell_exec', arguments: '{"command":"bad"}' } }] } }] })}`,
            'data: [DONE]',
            '',
          ].join('\n\n')
        );
      } else {
        res.end(
          [
            `data: ${JSON.stringify({ choices: [{ delta: { content: 'OpenAI done' } }] })}`,
            'data: [DONE]',
            '',
          ].join('\n\n')
        );
      }
      return;
    }

    res.writeHead(404).end();
  });

  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const port = mockServer.address().port;

  const deviceTools = [
    {
      name: 'device_shell_exec',
      description: 'Execute command on device',
      inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
    },
    {
      name: 'device_screen_capture',
      description: 'Capture device screenshot',
      inputSchema: { type: 'object', properties: {} },
    },
  ];

  const fakeDeviceDeps = {
    getDeviceControlSettings: () => ({ enabled: true, toolTimeoutMs: 30_000, allowedTools: null }),
    getDeviceToolsForConversation: () => deviceTools,
    callDeviceTool: async (opts) => {
      if (opts.tool === 'device_shell_exec') {
        if (opts.args.command === 'bad') {
          return {
            ok: false,
            error: { code: 'denied_by_user', message: 'User denied command' },
          };
        }
        // Emit burst within 250ms, then wait 280ms and emit another chunk to test ~250ms throttling
        opts.onOutput?.('stdout', 'step 1\n');
        opts.onOutput?.('stdout', 'step 2\n');
        opts.onOutput?.('stdout', 'step 3\n');
        await new Promise((r) => setTimeout(r, 280));
        opts.onOutput?.('stdout', 'step 4\n');
        return {
          ok: true,
          content: [{ type: 'text', text: 'step 1\nstep 2\nstep 3\nstep 4\n' }],
          meta: { exitCode: 0 },
        };
      }
      if (opts.tool === 'device_screen_capture') {
        return {
          ok: true,
          content: [{ type: 'image', mimeType: 'image/jpeg', data: 'c2NyZWVuc2hvdA==' }],
          meta: { width: 1200, height: 800, scale: 1 },
        };
      }
      return { ok: false, error: { code: 'not_supported', message: 'Unknown tool' } };
    },
  };

  try {
    // 1. Anthropic Direct API turn
    const antEvents = [];
    const antMsg = {
      id: `msg_ant_${Date.now()}`,
      conversationId: convId,
      userId: user.id,
      role: 'assistant',
      content: '',
      thought: '',
      toolCalls: [],
      plan: [],
      permissions: [],
      trace: [],
      modelEntryId: 'm_ant',
      modelDisplayName: 'Claude Direct',
      isStreaming: true,
      createdAt: Date.now(),
    };
    await runDirectApiTurn({
      conversationId: convId,
      userId: user.id,
      provider: {
        id: 'prov_ant',
        name: 'Anthropic Direct',
        kind: 'anthropic',
        baseUrl: `http://127.0.0.1:${port}/anthropic`,
        enabled: true,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      modelEntry: {
        id: 'm_ant',
        rawModelId: 'claude-test',
        providerId: 'prov_ant',
        displayName: 'Claude Test',
        iconKey: 'claude',
        source: 'manual',
        enabled: true,
        accessScope: 'all',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      assistantMessage: antMsg,
      broadcast: (_cid, msg) => antEvents.push(msg),
      deviceDeps: fakeDeviceDeps,
    });

    assert.equal(antMsg.content, 'Anthropic done');
    assert.equal(antMsg.stopReason, 'end_turn');
    assert.deepEqual(
      anthropicPayloads[0].tools.map((t) => t.name),
      ['device_shell_exec', 'device_screen_capture']
    );

    // Check throttled in_progress updates for shell_exec: initial + t=0 + t>=250 + final completed
    const shellUpdates = antEvents.filter(
      (e) => e.type === 'tool_call_update' && e.toolCall.toolCallId === 'tu_shell'
    );
    const inProgressUpdates = shellUpdates.filter((e) => e.toolCall.status === 'in_progress');
    // 4 chunks should be throttled (not 5 separate in_progress broadcasts; max 3: initial, t=0, t>=250)
    assert.ok(inProgressUpdates.length >= 2 && inProgressUpdates.length <= 3, `Expected throttled updates, got ${inProgressUpdates.length}`);
    assert.equal(shellUpdates[shellUpdates.length - 1].toolCall.status, 'completed');

    // Check Anthropic received real base64 image block in tool_result for tu_shot
    const toolResultUserMsg = anthropicPayloads[1].messages.find(
      (m) => m.role === 'user' && Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result')
    );
    const shotResult = toolResultUserMsg.content.find((b) => b.tool_use_id === 'tu_shot');
    assert.ok(Array.isArray(shotResult.content));
    assert.ok(
      shotResult.content.some(
        (b) => b.type === 'image' && b.source?.type === 'base64' && b.source?.data === 'c2NyZWVuc2hvdA=='
      )
    );

    // Check UI tool_call_update includes image data URL
    const shotFinal = antEvents
      .filter((e) => e.type === 'tool_call_update' && e.toolCall.toolCallId === 'tu_shot')
      .pop();
    assert.ok(shotFinal.toolCall.content.some((p) => p.type === 'image' && p.text.startsWith('data:image/jpeg;base64,')));

    // 2. OpenAI Direct API turn
    const oaiEvents = [];
    const oaiMsg = {
      id: `msg_oai_${Date.now()}`,
      conversationId: convId,
      userId: user.id,
      role: 'assistant',
      content: '',
      thought: '',
      toolCalls: [],
      plan: [],
      permissions: [],
      trace: [],
      modelEntryId: 'm_oai',
      modelDisplayName: 'OpenAI Direct',
      isStreaming: true,
      createdAt: Date.now(),
    };
    await runDirectApiTurn({
      conversationId: convId,
      userId: user.id,
      provider: {
        id: 'prov_oai',
        name: 'OpenAI Direct',
        kind: 'openai-compatible',
        baseUrl: `http://127.0.0.1:${port}/openai`,
        enabled: true,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      modelEntry: {
        id: 'm_oai',
        rawModelId: 'gpt-test',
        providerId: 'prov_oai',
        displayName: 'GPT Test',
        iconKey: 'openai',
        source: 'manual',
        enabled: true,
        accessScope: 'all',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      assistantMessage: oaiMsg,
      broadcast: (_cid, msg) => oaiEvents.push(msg),
      deviceDeps: fakeDeviceDeps,
    });

    assert.equal(oaiMsg.content, 'OpenAI done');
    assert.deepEqual(
      openAiPayloads[0].tools.map((t) => t.function.name),
      ['device_shell_exec', 'device_screen_capture']
    );
    const oaiShotToolMsg = openAiPayloads[1].messages.find(
      (m) => m.role === 'tool' && m.tool_call_id === 'call_shot'
    );
    assert.equal(typeof oaiShotToolMsg.content, 'string');
    assert.match(oaiShotToolMsg.content, /Image returned \(image\/jpeg\)/);

    const oaiDenyToolMsg = openAiPayloads[1].messages.find(
      (m) => m.role === 'tool' && m.tool_call_id === 'call_deny'
    );
    assert.match(oaiDenyToolMsg.content, /denied_by_user: User denied command/);
    const denyFinal = oaiEvents
      .filter((e) => e.type === 'tool_call_update' && e.toolCall.toolCallId === 'call_deny')
      .pop();
    assert.equal(denyFinal.toolCall.status, 'failed');
  } finally {
    await new Promise((resolve) => mockServer.close(resolve));
    cleanupUserAndConv(user.id, convId);
  }
});

test('cancelApiTurn aborts in-flight device tool call via AbortSignal and calls cancelDeviceCallsForConversation', async () => {
  const { user, convId } = makeTestUserAndConv('cancel');

  const mockServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(
      [
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_hang', function: { name: 'device_shell_exec', arguments: '{"command":"sleep 60"}' } }] } }] })}`,
        'data: [DONE]',
        '',
      ].join('\n\n')
    );
  });
  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const port = mockServer.address().port;

  let cancelBridgeCalls = 0;
  let signalAborted = false;
  let toolStartedResolve;
  const toolStarted = new Promise((r) => {
    toolStartedResolve = r;
  });

  const events = [];
  const msg = {
    id: `msg_cancel_${Date.now()}`,
    conversationId: convId,
    userId: user.id,
    role: 'assistant',
    content: '',
    thought: '',
    toolCalls: [],
    plan: [],
    permissions: [],
    trace: [],
    modelEntryId: 'm_oai',
    modelDisplayName: 'OpenAI Direct',
    isStreaming: true,
    createdAt: Date.now(),
  };

  try {
    const turnPromise = runDirectApiTurn({
      conversationId: convId,
      userId: user.id,
      provider: {
        id: 'prov_oai_cancel',
        name: 'OpenAI Direct',
        kind: 'openai-compatible',
        baseUrl: `http://127.0.0.1:${port}`,
        enabled: true,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      modelEntry: {
        id: 'm_oai',
        rawModelId: 'gpt-test',
        providerId: 'prov_oai_cancel',
        displayName: 'GPT Test',
        iconKey: 'openai',
        source: 'manual',
        enabled: true,
        accessScope: 'all',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      assistantMessage: msg,
      broadcast: (_cid, ev) => events.push(ev),
      deviceDeps: {
        getDeviceControlSettings: () => ({ enabled: true, toolTimeoutMs: 30_000, allowedTools: null }),
        getDeviceToolsForConversation: () => [
          {
            name: 'device_shell_exec',
            description: 'Run shell',
            inputSchema: { type: 'object', properties: { command: { type: 'string' } } },
          },
        ],
        cancelDeviceCallsForConversation: (uid, cid, reason) => {
          assert.equal(uid, user.id);
          assert.equal(cid, convId);
          assert.equal(reason, 'turn_cancelled');
          cancelBridgeCalls += 1;
        },
        callDeviceTool: (opts) =>
          new Promise((_resolve, reject) => {
            toolStartedResolve();
            opts.signal?.addEventListener(
              'abort',
              () => {
                signalAborted = true;
                const err = new Error('Aborted');
                err.name = 'AbortError';
                reject(err);
              },
              { once: true }
            );
          }),
      },
    });

    await toolStarted;
    const cancelled = cancelApiTurn(convId);
    assert.equal(cancelled, true);
    await turnPromise;

    assert.equal(cancelBridgeCalls, 1);
    assert.equal(signalAborted, true);
    assert.equal(msg.stopReason, 'cancelled');
    const finalTool = events
      .filter((e) => e.type === 'tool_call_update' && e.toolCall.toolCallId === 'call_hang')
      .pop();
    assert.equal(finalTool.toolCall.status, 'failed');
  } finally {
    await new Promise((resolve) => mockServer.close(resolve));
    cleanupUserAndConv(user.id, convId);
  }
});

test('AcpManager registers /api/mcp/device MCP server on session creation when enabled', async () => {
  const scriptDir = mkdtempSync(join(tmpdir(), 'ensemble-acp-device-mcp-'));
  const captureFile = join(scriptDir, 'mcp-servers.json');
  const agentScript = join(scriptDir, 'mock-acp-device.mjs');
  writeFileSync(
    agentScript,
    `
import { createInterface } from 'node:readline';
import { writeFileSync } from 'node:fs';
const rl = createInterface({ input: process.stdin });
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    return send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { mcpCapabilities: { http: true } }
      }
    });
  }
  if (msg.method === 'session/new') {
    writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify(msg.params?.mcpServers ?? []));
    return send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess_dev_1' } });
  }
  if (msg.method === 'session/prompt') {
    return send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  }
});
`,
    'utf8'
  );

  const provId = `prov_acp_dev_${Date.now()}`;
  const { user, convId } = makeTestUserAndConv('acp');
  const manager = new AcpManager(() => {});

  try {
    upsertProvider({
      id: provId,
      name: 'Mock ACP Device MCP',
      kind: 'acp',
      command: process.execPath,
      args: [agentScript],
      enabled: true,
    });

    const provider = {
      id: provId,
      name: 'Mock ACP Device MCP',
      kind: 'acp',
      command: process.execPath,
      args: [agentScript],
      enabled: true,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const modelEntry = {
      id: `m_acp_dev_${Date.now()}`,
      rawModelId: 'mock-acp-device',
      providerId: provId,
      displayName: 'Mock ACP Device',
      iconKey: 'spark',
      source: 'manual',
      enabled: true,
      accessScope: 'all',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const assistantMsg = {
      id: `msg_acp_dev_${Date.now()}`,
      conversationId: convId,
      userId: user.id,
      role: 'assistant',
      content: '',
      thought: '',
      toolCalls: [],
      plan: [],
      permissions: [],
      trace: [],
      modelEntryId: modelEntry.id,
      modelDisplayName: modelEntry.displayName,
      isStreaming: true,
      createdAt: Date.now(),
    };

    await manager.runPrompt({
      conversationId: convId,
      userId: user.id,
      provider,
      modelEntry,
      permissionPolicy: 'ask',
      promptText: 'hello',
      assistantMessage: assistantMsg,
    });

    const { readFileSync } = await import('node:fs');
    const mcpServers = JSON.parse(readFileSync(captureFile, 'utf8'));
    const deviceEntry = mcpServers.find((s) => s.name === 'device');
    assert.ok(deviceEntry, 'Expected device MCP server entry in ACP session/new');
    assert.equal(deviceEntry.type, 'http');
    assert.match(deviceEntry.url, /\/api\/mcp\/device$/);
    assert.ok(
      Array.isArray(deviceEntry.headers) &&
        deviceEntry.headers.some((h) => h.name === 'Authorization' && h.value.startsWith('Bearer '))
    );
  } finally {
    await manager.closeAll();
    deleteProvider(provId);
    cleanupUserAndConv(user.id, convId);
    rmSync(scriptDir, { recursive: true, force: true });
  }
});
