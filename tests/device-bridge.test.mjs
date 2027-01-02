import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tempDataDir = mkdtempSync(join(tmpdir(), 'ensemble-device-bridge-test-'));
process.env.ENSEMBLE_DATA_DIR = tempDataDir;

const {
  createConversation,
  createUser,
  db,
  getSiteSettings,
  updateSiteSettings,
} = await import('../dist/server/db.js');
const { hashPassword } = await import('../dist/server/auth.js');
const {
  DEVICE_TOOL_NAMES,
} = await import('../dist/shared/device-protocol.js');
const {
  _resetDeviceBridgeForTests,
  callDeviceTool,
  cancelDeviceCallsForConversation,
  getAttachedDevices,
  getDeviceControlSettings,
  getDeviceToolsForConversation,
  handleDeviceSocketClosed,
  handleDeviceWsMessage,
  listAllOnlineDevicesForAdmin,
  listUserDevices,
  onDeviceStateChange,
} = await import('../dist/server/device-bridge.js');

const pwHash = hashPassword('device-test-pw');
const user1 = createUser({
  username: 'devuser1',
  email: 'devuser1@example.com',
  passwordHash: pwHash,
  role: 'user',
});
const user2 = createUser({
  username: 'devuser2',
  email: 'devuser2@example.com',
  passwordHash: pwHash,
  role: 'user',
});

const conv1 = createConversation({
  id: 'conv_dev_1',
  userId: user1.id,
  title: 'User 1 Chat',
  modelEntryId: 'model-ensemble-sandbox-pro',
  permissionPolicy: 'ask',
});
const conv2 = createConversation({
  id: 'conv_dev_2',
  userId: user2.id,
  title: 'User 2 Chat',
  modelEntryId: 'model-ensemble-sandbox-pro',
  permissionPolicy: 'ask',
});

const sampleTools = [
  {
    name: 'shell_exec',
    description: 'Run a shell command',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        cwd: { type: 'string' },
      },
      required: ['command'],
    },
    capability: 'shell',
    risk: 'dangerous',
  },
  {
    name: 'device_info',
    description: 'Get device info',
    inputSchema: {
      type: 'object',
      properties: {},
    },
    capability: 'info',
    risk: 'read',
  },
];

function createFakeWs() {
  const sent = [];
  return {
    OPEN: 1,
    readyState: 1,
    sent,
    send(raw) {
      sent.push(JSON.parse(raw));
    },
  };
}

function registerDevice(ws, userId, overrides = {}) {
  const handled = handleDeviceWsMessage(
    ws,
    { userId },
    {
      type: 'device_register',
      protocolVersion: 1,
      deviceId: 'dev-1',
      name: 'Kitchen Laptop',
      platform: 'linux',
      capabilities: { shell: true, info: true },
      tools: sampleTools,
      approvalMode: 'confirm_risky',
      ...overrides,
    }
  );
  assert.equal(handled, true);
}

beforeEach(() => {
  _resetDeviceBridgeForTests();
  updateSiteSettings({
    deviceControlEnabled: true,
    deviceToolTimeoutMs: 120_000,
    deviceAllowedTools: null,
  });
});

after(() => {
  _resetDeviceBridgeForTests();
  db.close();
  rmSync(tempDataDir, { recursive: true, force: true });
});

test('register, state notifications, and attach ownership check', () => {
  const ws = createFakeWs();
  const stateEvents = [];
  const unsubscribe = onDeviceStateChange((uid) => stateEvents.push(uid));

  assert.equal(handleDeviceWsMessage(ws, { userId: user1.id }, { type: 'ping' }), false);

  registerDevice(ws, user1.id);
  assert.equal(ws.sent.length, 1);
  assert.deepEqual(ws.sent[0], {
    type: 'device_registered',
    deviceId: 'dev-1',
    attachedConversationIds: [],
  });
  assert.deepEqual(stateEvents, [user1.id]);

  // Cross-user conversation attach must be rejected silently
  handleDeviceWsMessage(
    ws,
    { userId: user1.id },
    { type: 'device_attach', deviceId: 'dev-1', conversationId: conv2.id }
  );
  assert.equal(getAttachedDevices(user1.id, conv2.id).length, 0);
  assert.equal(getAttachedDevices(user1.id, conv1.id).length, 0);

  // Owned conversation attach succeeds
  handleDeviceWsMessage(
    ws,
    { userId: user1.id },
    { type: 'device_attach', deviceId: 'dev-1', conversationId: conv1.id }
  );
  const attached = getAttachedDevices(user1.id, conv1.id);
  assert.equal(attached.length, 1);
  assert.equal(attached[0].deviceId, 'dev-1');
  assert.deepEqual(attached[0].attachedConversationIds, [conv1.id]);
  assert.equal(listAllOnlineDevicesForAdmin().length, 1);

  unsubscribe();
});

test('call -> output streaming -> result flow strips device arg and resolves', async () => {
  const ws = createFakeWs();
  registerDevice(ws, user1.id);
  handleDeviceWsMessage(
    ws,
    { userId: user1.id },
    { type: 'device_attach', deviceId: 'dev-1', conversationId: conv1.id }
  );

  const tools = getDeviceToolsForConversation(user1.id, conv1.id);
  assert.deepEqual(
    tools.map((t) => t.name),
    ['device_list', 'device_call', 'device_shell_exec', 'device_device_info']
  );
  assert.ok(tools[2].inputSchema.properties.device);

  const chunks = [];
  const callPromise = callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_shell_exec',
    args: { command: 'echo hi', device: 'Kitchen Laptop' },
    onOutput: (stream, chunk) => chunks.push({ stream, chunk }),
  });

  const callMsg = ws.sent.find((m) => m.type === 'device_tool_call');
  assert.ok(callMsg);
  assert.ok(callMsg.requestId.startsWith('dreq_'));
  assert.equal(callMsg.tool, 'shell_exec');
  assert.deepEqual(callMsg.args, { command: 'echo hi' });

  handleDeviceWsMessage(
    ws,
    { userId: user1.id },
    { type: 'device_tool_output', requestId: callMsg.requestId, stream: 'stdout', chunk: 'hi\n' }
  );
  handleDeviceWsMessage(
    ws,
    { userId: user1.id },
    {
      type: 'device_tool_result',
      requestId: callMsg.requestId,
      ok: true,
      content: [{ type: 'text', text: 'hi\n' }],
      meta: { exitCode: 0 },
    }
  );

  const result = await callPromise;
  assert.equal(result.ok, true);
  assert.deepEqual(result.content, [{ type: 'text', text: 'hi\n' }]);
  assert.deepEqual(result.meta, { exitCode: 0 });
  assert.deepEqual(chunks, [{ stream: 'stdout', chunk: 'hi\n' }]);

  // device_list answered server-side without hitting device socket
  const sentBeforeList = ws.sent.length;
  const listResult = await callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_list',
    args: {},
  });
  assert.equal(ws.sent.length, sentBeforeList);
  assert.equal(listResult.ok, true);
  const parsed = JSON.parse(listResult.content[0].text);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].deviceId, 'dev-1');
  assert.deepEqual(
    parsed[0].tools.map((t) => t.name),
    ['shell_exec', 'device_info']
  );
  assert.deepEqual(parsed[0].tools[0].inputSchema, sampleTools[0].inputSchema);
});

test('timeout sends device_tool_cancel and resolves with timeout error', async () => {
  const ws = createFakeWs();
  registerDevice(ws, user1.id);
  handleDeviceWsMessage(
    ws,
    { userId: user1.id },
    { type: 'device_attach', deviceId: 'dev-1', conversationId: conv1.id }
  );

  const result = await callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_shell_exec',
    args: { command: 'sleep 10' },
    timeoutMs: 25,
  });

  assert.equal(result.ok, false);
  assert.equal(result.error?.code, 'timeout');

  const callMsg = ws.sent.find((m) => m.type === 'device_tool_call');
  const cancelMsg = ws.sent.find((m) => m.type === 'device_tool_cancel');
  assert.ok(callMsg);
  assert.deepEqual(cancelMsg, {
    type: 'device_tool_cancel',
    requestId: callMsg.requestId,
    reason: 'timeout',
  });
});

test('AbortSignal and cancelDeviceCallsForConversation send turn_cancelled', async () => {
  const ws = createFakeWs();
  registerDevice(ws, user1.id);
  handleDeviceWsMessage(
    ws,
    { userId: user1.id },
    { type: 'device_attach', deviceId: 'dev-1', conversationId: conv1.id }
  );

  const ac = new AbortController();
  const abortedCall = callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_shell_exec',
    args: { command: 'tail -f /dev/null' },
    signal: ac.signal,
  });
  ac.abort();
  const abortedRes = await abortedCall;
  assert.equal(abortedRes.ok, false);
  assert.equal(abortedRes.error?.code, 'cancelled');
  assert.equal(ws.sent.at(-1).reason, 'turn_cancelled');

  const convCall = callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_shell_exec',
    args: { command: 'sleep 5' },
  });
  cancelDeviceCallsForConversation(user1.id, conv1.id, 'turn_cancelled');
  const convRes = await convCall;
  assert.equal(convRes.ok, false);
  assert.equal(convRes.error?.code, 'cancelled');
});

test('socket close resolves pending calls with device_offline and preserves attachments for 10 min', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ws1 = createFakeWs();
  registerDevice(ws1, user1.id);
  handleDeviceWsMessage(
    ws1,
    { userId: user1.id },
    { type: 'device_attach', deviceId: 'dev-1', conversationId: conv1.id }
  );

  const pendingCall = callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_shell_exec',
    args: { command: 'ls' },
  });

  handleDeviceSocketClosed(ws1);
  const res = await pendingCall;
  assert.equal(res.ok, false);
  assert.equal(res.error?.code, 'device_offline');

  // Offline device is still in listUserDevices with online: false and attachments preserved
  assert.equal(getAttachedDevices(user1.id, conv1.id).length, 0);
  const offlineList = listUserDevices(user1.id);
  assert.equal(offlineList.length, 1);
  assert.equal(offlineList[0].online, false);
  assert.deepEqual(offlineList[0].attachedConversationIds, [conv1.id]);

  // Re-register within 10 minutes restores attachments
  const ws2 = createFakeWs();
  registerDevice(ws2, user1.id);
  assert.deepEqual(ws2.sent[0], {
    type: 'device_registered',
    deviceId: 'dev-1',
    attachedConversationIds: [conv1.id],
  });
  assert.equal(getAttachedDevices(user1.id, conv1.id).length, 1);

  // Close again and advance past 10 minutes -> attachments dropped
  handleDeviceSocketClosed(ws2);
  t.mock.timers.tick(10 * 60 * 1000 + 1);
  assert.equal(listUserDevices(user1.id).length, 0);

  const ws3 = createFakeWs();
  registerDevice(ws3, user1.id);
  assert.deepEqual(ws3.sent[0], {
    type: 'device_registered',
    deviceId: 'dev-1',
    attachedConversationIds: [],
  });
});

test('cross-user and cross-socket output/result messages are rejected', async () => {
  const ws1 = createFakeWs();
  const ws1OtherSocket = createFakeWs();
  const ws2OtherUser = createFakeWs();

  registerDevice(ws1, user1.id);
  handleDeviceWsMessage(
    ws1,
    { userId: user1.id },
    { type: 'device_attach', deviceId: 'dev-1', conversationId: conv1.id }
  );

  const chunks = [];
  const callPromise = callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_shell_exec',
    args: { command: 'whoami' },
    onOutput: (stream, chunk) => chunks.push({ stream, chunk }),
  });

  const callMsg = ws1.sent.find((m) => m.type === 'device_tool_call');
  assert.ok(callMsg);

  // Cross-socket attempt by same user must be ignored
  handleDeviceWsMessage(
    ws1OtherSocket,
    { userId: user1.id },
    { type: 'device_tool_output', requestId: callMsg.requestId, stream: 'stdout', chunk: 'spoof' }
  );
  handleDeviceWsMessage(
    ws1OtherSocket,
    { userId: user1.id },
    {
      type: 'device_tool_result',
      requestId: callMsg.requestId,
      ok: true,
      content: [{ type: 'text', text: 'spoof' }],
    }
  );

  // Cross-user attempt must be ignored
  handleDeviceWsMessage(
    ws2OtherUser,
    { userId: user2.id },
    { type: 'device_tool_output', requestId: callMsg.requestId, stream: 'stdout', chunk: 'spoof2' }
  );
  handleDeviceWsMessage(
    ws2OtherUser,
    { userId: user2.id },
    {
      type: 'device_tool_result',
      requestId: callMsg.requestId,
      ok: true,
      content: [{ type: 'text', text: 'spoof2' }],
    }
  );

  assert.equal(chunks.length, 0);

  // Real socket completes the call
  handleDeviceWsMessage(
    ws1,
    { userId: user1.id },
    {
      type: 'device_tool_result',
      requestId: callMsg.requestId,
      ok: true,
      content: [{ type: 'text', text: 'real-user' }],
    }
  );
  const res = await callPromise;
  assert.equal(res.ok, true);
  assert.deepEqual(res.content, [{ type: 'text', text: 'real-user' }]);
});

test('multi-device resolution by id or case-insensitive name and unadvertised tool rejection', async () => {
  const wsA = createFakeWs();
  const wsB = createFakeWs();

  registerDevice(wsA, user1.id, {
    deviceId: 'dev-a',
    name: 'Desktop Linux',
    tools: [sampleTools[0], sampleTools[1]],
  });
  registerDevice(wsB, user1.id, {
    deviceId: 'dev-b',
    name: 'Pixel Phone',
    platform: 'android',
    tools: [sampleTools[1]], // only device_info, no shell_exec
  });

  handleDeviceWsMessage(
    wsA,
    { userId: user1.id },
    { type: 'device_attach', deviceId: 'dev-a', conversationId: conv1.id }
  );
  handleDeviceWsMessage(
    wsB,
    { userId: user1.id },
    { type: 'device_attach', deviceId: 'dev-b', conversationId: conv1.id }
  );

  // Missing device arg when >1 attached fails with invalid_args
  const missingArg = await callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_device_info',
    args: {},
  });
  assert.equal(missingArg.ok, false);
  assert.equal(missingArg.error?.code, 'invalid_args');

  // Calling tool not advertised by target device fails with not_supported
  const unadvertised = await callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_shell_exec',
    args: { device: 'pixel phone', command: 'id' },
  });
  assert.equal(unadvertised.ok, false);
  assert.equal(unadvertised.error?.code, 'not_supported');

  // Case-insensitive name resolution routes to dev-b
  const infoPromise = callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_device_info',
    args: { device: 'PIXEL PHONE' },
  });
  const callB = wsB.sent.find((m) => m.type === 'device_tool_call');
  assert.ok(callB);
  assert.equal(callB.deviceId, 'dev-b');
  assert.deepEqual(callB.args, {});
  handleDeviceWsMessage(
    wsB,
    { userId: user1.id },
    { type: 'device_tool_result', requestId: callB.requestId, ok: true, content: [] }
  );
  assert.equal((await infoPromise).ok, true);

  // ID resolution routes to dev-a
  const shellPromise = callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_shell_exec',
    args: { device: 'dev-a', command: 'pwd' },
  });
  const callA = wsA.sent.find((m) => m.type === 'device_tool_call');
  assert.ok(callA);
  assert.equal(callA.deviceId, 'dev-a');
  handleDeviceWsMessage(
    wsA,
    { userId: user1.id },
    { type: 'device_tool_result', requestId: callA.requestId, ok: true, content: [] }
  );
  assert.equal((await shellPromise).ok, true);
});

test('admin settings: disabled setting rejects registration and hides tools; allowedTools & timeout clamp enforced', async () => {
  const ws = createFakeWs();
  registerDevice(ws, user1.id);
  handleDeviceWsMessage(
    ws,
    { userId: user1.id },
    { type: 'device_attach', deviceId: 'dev-1', conversationId: conv1.id }
  );

  // Timeout clamping + allowedTools persistence
  const updated = updateSiteSettings({
    deviceToolTimeoutMs: 99_999_999,
    deviceAllowedTools: ['device_info'],
  });
  assert.equal(updated.deviceToolTimeoutMs, 900_000);
  assert.deepEqual(updated.deviceAllowedTools, ['device_info']);

  const lowClamp = updateSiteSettings({ deviceToolTimeoutMs: 10 });
  assert.equal(lowClamp.deviceToolTimeoutMs, 1000);
  assert.equal(getDeviceControlSettings().toolTimeoutMs, 1000);

  // Only allowed tool + stable device_list/device_call are exposed
  const filteredTools = getDeviceToolsForConversation(user1.id, conv1.id);
  assert.deepEqual(
    filteredTools.map((t) => t.name),
    ['device_list', 'device_call', 'device_device_info']
  );

  // Disallowed tool rejected with not_supported (both typed and device_call)
  const disallowedRes = await callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_shell_exec',
    args: { command: 'ls' },
  });
  assert.equal(disallowedRes.ok, false);
  assert.equal(disallowedRes.error?.code, 'not_supported');

  const disallowedCallRes = await callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_call',
    args: { tool: 'shell_exec', args: { command: 'ls' } },
  });
  assert.equal(disallowedCallRes.ok, false);
  assert.equal(disallowedCallRes.error?.code, 'not_supported');

  // Disabled setting returns empty tools and rejects new registrations
  updateSiteSettings({ deviceControlEnabled: false });
  assert.equal(getSiteSettings().deviceControlEnabled, false);
  assert.deepEqual(getDeviceToolsForConversation(user1.id, conv1.id), []);

  const disabledCall = await callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_device_info',
    args: {},
  });
  assert.equal(disabledCall.ok, false);
  assert.equal(disabledCall.error?.code, 'capability_disabled');

  const wsDisabled = createFakeWs();
  registerDevice(wsDisabled, user1.id, { deviceId: 'dev-disabled' });
  assert.deepEqual(wsDisabled.sent[0], {
    type: 'device_register_rejected',
    deviceId: 'dev-disabled',
    reason: 'disabled_by_admin',
  });
});

test('always exposes device_list and device_call when enabled even with nothing attached, and device_call routes like typed tools', async () => {
  const baselineTools = getDeviceToolsForConversation(user1.id, conv1.id);
  assert.deepEqual(
    baselineTools.map((t) => t.name),
    ['device_list', 'device_call']
  );

  const deviceCallSchema = baselineTools[1];
  assert.match(deviceCallSchema.description, /Share this device/);
  assert.match(deviceCallSchema.description, /device_list/);
  assert.deepEqual(
    deviceCallSchema.inputSchema.properties.tool.enum,
    DEVICE_TOOL_NAMES.filter((n) => n !== 'fs_transfer_download' && n !== 'fs_transfer_upload')
  );
  assert.equal(deviceCallSchema.inputSchema.properties.args.type, 'object');
  assert.equal(deviceCallSchema.inputSchema.properties.device.type, 'string');

  const emptyList = await callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_list',
    args: {},
  });
  assert.equal(emptyList.ok, true);
  assert.deepEqual(JSON.parse(emptyList.content[0].text), []);

  const unattachedCall = await callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_call',
    args: { tool: 'shell_exec', args: { command: 'pwd' } },
  });
  assert.equal(unattachedCall.ok, false);
  assert.equal(unattachedCall.error?.code, 'device_offline');
  assert.match(unattachedCall.error?.message || '', /Share this device/);

  // Attach device mid-conversation -> device_call works without needing re-fetch of tools/list
  const ws = createFakeWs();
  registerDevice(ws, user1.id);
  handleDeviceWsMessage(
    ws,
    { userId: user1.id },
    { type: 'device_attach', deviceId: 'dev-1', conversationId: conv1.id }
  );

  // Unadvertised tool via device_call is rejected with not_supported
  const unadvertised = await callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_call',
    args: { tool: 'screen_capture', args: {} },
  });
  assert.equal(unadvertised.ok, false);
  assert.equal(unadvertised.error?.code, 'not_supported');

  // Advertised tool via device_call unwraps args, strips device, streams output, and resolves
  const chunks = [];
  const callPromise = callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_call',
    args: {
      tool: 'shell_exec',
      args: { command: 'pwd', device: 'ignored-inner' },
      device: 'kitchen laptop',
    },
    onOutput: (stream, chunk) => chunks.push({ stream, chunk }),
  });

  const callMsg = ws.sent.find((m) => m.type === 'device_tool_call');
  assert.ok(callMsg);
  assert.equal(callMsg.tool, 'shell_exec');
  assert.deepEqual(callMsg.args, { command: 'pwd' });

  handleDeviceWsMessage(
    ws,
    { userId: user1.id },
    { type: 'device_tool_output', requestId: callMsg.requestId, stream: 'stdout', chunk: '/home\n' }
  );
  handleDeviceWsMessage(
    ws,
    { userId: user1.id },
    {
      type: 'device_tool_result',
      requestId: callMsg.requestId,
      ok: true,
      content: [{ type: 'text', text: '/home\n' }],
    }
  );
  const res = await callPromise;
  assert.equal(res.ok, true);
  assert.deepEqual(chunks, [{ stream: 'stdout', chunk: '/home\n' }]);
});

test('disabled capability returns capability_disabled on typed and device_call paths while unsupported/absent capability returns not_supported', async () => {
  const ws = createFakeWs();
  registerDevice(ws, user1.id, {
    name: 'E2E Linux Box',
    capabilities: {
      shell: false,
      files: true,
      input: false,
      uiTree: false,
      apps: true,
      info: true,
      // screen intentionally omitted (unsupported/absent on headless box)
    },
    tools: [sampleTools[1]], // only device_info advertised; shell_exec omitted because shell=false
  });
  handleDeviceWsMessage(
    ws,
    { userId: user1.id },
    { type: 'device_attach', deviceId: 'dev-1', conversationId: conv1.id }
  );

  const sentBefore = ws.sent.length;

  // Typed device_shell_exec with capabilities.shell = false -> capability_disabled
  const typedDisabled = await callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_shell_exec',
    args: { command: 'echo should-not-run' },
  });
  assert.equal(typedDisabled.ok, false);
  assert.equal(typedDisabled.error?.code, 'capability_disabled');
  assert.match(typedDisabled.error?.message || '', /shell/);
  assert.match(typedDisabled.error?.message || '', /Remote Control settings/i);

  // device_call { tool: 'shell_exec' } with capabilities.shell = false -> capability_disabled
  const genericDisabled = await callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_call',
    args: { tool: 'shell_exec', args: { command: 'echo should-not-run' } },
  });
  assert.equal(genericDisabled.ok, false);
  assert.equal(genericDisabled.error?.code, 'capability_disabled');
  assert.match(genericDisabled.error?.message || '', /shell/);
  assert.match(genericDisabled.error?.message || '', /Remote Control settings/i);

  // Absent capability (screen omitted) -> not_supported on both paths
  const typedAbsent = await callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_screen_capture',
    args: {},
  });
  assert.equal(typedAbsent.ok, false);
  assert.equal(typedAbsent.error?.code, 'not_supported');

  const genericAbsent = await callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_call',
    args: { tool: 'screen_capture', args: {} },
  });
  assert.equal(genericAbsent.ok, false);
  assert.equal(genericAbsent.error?.code, 'not_supported');

  // Capability enabled (apps: true) but tool unsupported on platform (app_install omitted) -> not_supported
  const typedPlatformUnsupported = await callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_app_install',
    args: { path: '/tmp/app.apk' },
  });
  assert.equal(typedPlatformUnsupported.ok, false);
  assert.equal(typedPlatformUnsupported.error?.code, 'not_supported');

  const genericPlatformUnsupported = await callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_call',
    args: { tool: 'app_install', args: { path: '/tmp/app.apk' } },
  });
  assert.equal(genericPlatformUnsupported.ok, false);
  assert.equal(genericPlatformUnsupported.error?.code, 'not_supported');

  // No device_tool_call messages were sent to the socket
  assert.equal(ws.sent.length, sentBefore);

  // Admin allowedTools policy still takes precedence and returns not_supported
  updateSiteSettings({ deviceAllowedTools: ['device_info'] });
  const adminBlocked = await callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_shell_exec',
    args: { command: 'echo blocked' },
  });
  assert.equal(adminBlocked.ok, false);
  assert.equal(adminBlocked.error?.code, 'not_supported');
  updateSiteSettings({ deviceAllowedTools: null });

  // Exhaustively verify all DEVICE_TOOL_NAMES map to their spec capability
  const expectedCapabilityByTool = {
    device_info: 'info',
    shell_exec: 'shell',
    fs_list: 'files',
    fs_read: 'files',
    fs_write: 'files',
    fs_delete: 'files',
    fs_download: 'files',
    fs_transfer_download: 'files',
    fs_transfer_upload: 'files',
    screen_capture: 'screen',
    input_click: 'input',
    input_type: 'input',
    input_key: 'input',
    input_scroll: 'input',
    input_drag: 'input',
    ui_tree: 'uiTree',
    ui_action: 'uiTree',
    app_launch: 'apps',
    app_install: 'apps',
  };
  assert.deepEqual(Object.keys(expectedCapabilityByTool).sort(), [...DEVICE_TOOL_NAMES].sort());

  registerDevice(ws, user1.id, {
    name: 'All Disabled Box',
    capabilities: {
      info: false,
      shell: false,
      files: false,
      screen: false,
      input: false,
      uiTree: false,
      apps: false,
    },
    tools: [],
  });

  const internalPrimitives = new Set(['fs_transfer_download', 'fs_transfer_upload']);
  for (const [toolName, expectedCap] of Object.entries(expectedCapabilityByTool)) {
    const typedRes = await callDeviceTool({
      userId: user1.id,
      conversationId: conv1.id,
      tool: `device_${toolName}`,
      args: {},
    });
    assert.equal(typedRes.ok, false, `expected ${toolName} typed call to fail`);
    if (internalPrimitives.has(toolName)) {
      assert.equal(typedRes.error?.code, 'not_supported', `expected internal primitive device_${toolName} blocked`);
    } else {
      assert.equal(typedRes.error?.code, 'capability_disabled', `expected capability_disabled for device_${toolName}`);
      assert.match(typedRes.error?.message || '', new RegExp(`"${expectedCap}"`));
    }

    const callRes = await callDeviceTool({
      userId: user1.id,
      conversationId: conv1.id,
      tool: 'device_call',
      args: { tool: toolName, args: {} },
    });
    assert.equal(callRes.ok, false, `expected ${toolName} device_call to fail`);
    if (internalPrimitives.has(toolName)) {
      assert.equal(callRes.error?.code, 'not_supported', `expected internal primitive device_call ${toolName} blocked`);
    } else {
      assert.equal(callRes.error?.code, 'capability_disabled', `expected capability_disabled for device_call ${toolName}`);
      assert.match(callRes.error?.message || '', new RegExp(`"${expectedCap}"`));
    }
  }
});

test('approval wait pauses timeout until resume and remains scoped to owner socket', async () => {
  const ws = createFakeWs();
  const otherWs = createFakeWs();
  registerDevice(ws, user1.id, {
    deviceId: 'dev-pause-1',
    name: 'Approval Pause Phone',
    platform: 'android',
    capabilities: { input: true },
    tools: [
      {
        name: 'input_click',
        description: 'Click on screen',
        inputSchema: { type: 'object', properties: {} },
        capability: 'input',
        risk: 'write',
      },
    ],
  });
  handleDeviceWsMessage(ws, { userId: user1.id }, {
    type: 'device_attach',
    deviceId: 'dev-pause-1',
    conversationId: conv1.id,
  });

  const promise = callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_input_click',
    args: { x: 10, y: 20 },
    timeoutMs: 80,
  });

  const sentCall = ws.sent.find((m) => m.type === 'device_tool_call');
  assert.ok(sentCall, 'expected device_tool_call message');

  // Cross-user / foreign socket wait must be ignored.
  handleDeviceWsMessage(otherWs, { userId: user2.id }, {
    type: 'device_tool_approval_wait',
    requestId: sentCall.requestId,
  });

  // Owner socket pauses timeout while user reads permission prompt.
  handleDeviceWsMessage(ws, { userId: user1.id }, {
    type: 'device_tool_approval_wait',
    requestId: sentCall.requestId,
  });

  await new Promise((r) => setTimeout(r, 140));
  assert.equal(
    ws.sent.some((m) => m.type === 'device_tool_cancel'),
    false,
    'expected timeout to stay paused while awaiting user approval'
  );

  // Resume timeout and reply with success before timeout elapses.
  handleDeviceWsMessage(ws, { userId: user1.id }, {
    type: 'device_tool_approval_resume',
    requestId: sentCall.requestId,
  });
  handleDeviceWsMessage(ws, { userId: user1.id }, {
    type: 'device_tool_result',
    requestId: sentCall.requestId,
    ok: true,
    content: [{ type: 'text', text: 'ok' }],
  });

  const result = await promise;
  assert.equal(result.ok, true);
});

test('approval wait still cancels on AbortSignal', async () => {
  const ws = createFakeWs();
  registerDevice(ws, user1.id, {
    deviceId: 'dev-abort-1',
    name: 'Abort Pause Phone',
    platform: 'android',
    capabilities: { input: true },
    tools: [
      {
        name: 'input_click',
        description: 'Click on screen',
        inputSchema: { type: 'object', properties: {} },
        capability: 'input',
        risk: 'write',
      },
    ],
  });
  handleDeviceWsMessage(ws, { userId: user1.id }, {
    type: 'device_attach',
    deviceId: 'dev-abort-1',
    conversationId: conv1.id,
  });

  const ac = new AbortController();
  const promise = callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_input_click',
    args: { x: 1, y: 2 },
    timeoutMs: 60,
    signal: ac.signal,
  });

  const sentCall = ws.sent.find((m) => m.type === 'device_tool_call');
  assert.ok(sentCall);

  handleDeviceWsMessage(ws, { userId: user1.id }, {
    type: 'device_tool_approval_wait',
    requestId: sentCall.requestId,
  });

  await new Promise((r) => setTimeout(r, 100));
  ac.abort();

  const result = await promise;
  assert.equal(result.ok, false);
  assert.equal(result.error?.code, 'cancelled');
  assert.equal(
    ws.sent.some((m) => m.type === 'device_tool_cancel' && m.reason === 'turn_cancelled'),
    true
  );
});

test('approval resume restarts timeout and fires timeout when device stops responding', async () => {
  const ws = createFakeWs();
  registerDevice(ws, user1.id, {
    deviceId: 'dev-resume-1',
    name: 'Resume Timeout Phone',
    platform: 'android',
    capabilities: { input: true },
    tools: [
      {
        name: 'input_click',
        description: 'Click on screen',
        inputSchema: { type: 'object', properties: {} },
        capability: 'input',
        risk: 'write',
      },
    ],
  });
  handleDeviceWsMessage(ws, { userId: user1.id }, {
    type: 'device_attach',
    deviceId: 'dev-resume-1',
    conversationId: conv1.id,
  });

  const promise = callDeviceTool({
    userId: user1.id,
    conversationId: conv1.id,
    tool: 'device_input_click',
    args: { x: 5, y: 6 },
    timeoutMs: 60,
  });

  const sentCall = ws.sent.find((m) => m.type === 'device_tool_call');
  assert.ok(sentCall);

  handleDeviceWsMessage(ws, { userId: user1.id }, {
    type: 'device_tool_approval_wait',
    requestId: sentCall.requestId,
  });
  await new Promise((r) => setTimeout(r, 100));

  handleDeviceWsMessage(ws, { userId: user1.id }, {
    type: 'device_tool_approval_resume',
    requestId: sentCall.requestId,
  });

  const result = await promise;
  assert.equal(result.ok, false);
  assert.equal(result.error?.code, 'timeout');
});
