#!/usr/bin/env node
/**
 * Live Docker regression probe for Antigravity user-namespace (sbox) isolation (#35, #41, #42, #43).
 *
 * Verifies against the session container image (default: ghcr.io/ensemble-agent/ensemble-acp-session:latest):
 *  1. Supported path (buildContainerSecurityArgs({ usernsSandbox: true }) + buildAcpHardenedEnvArgs({ usernsSandbox: true })):
 *     - Unprivileged CLONE_NEWUSER|CLONE_NEWNS|CLONE_NEWPID|CLONE_NEWNET|CLONE_NEWUTS + uid_map + mount(proc) + pivot_root + umount2 + sethostname succeeds.
 *     - A model-run command inside the sbox userns CANNOT read /proc/1/environ or /proc/<acp_pid>/environ (EACCES).
 *     - Unnecessary syscalls (fsopen, fanotify_init, mbind, reboot, syslog, setns, pidfd_getfd, mount_setattr, keyctl, bpf, unshare(CLONE_NEWIPC)) return EPERM.
 *  2. Unsupported path (default Docker seccomp or masked /proc):
 *     - verifyUsernsSandboxInContainer fails loudly rather than permitting unsandboxed execution.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const {
  buildAcpHardenedEnvArgs,
  buildContainerSecurityArgs,
  buildDisposableProbeTargetArgs,
  detectContainerRuntime,
  verifyUsernsSandboxInContainer,
} = await import('../dist/server/acp-manager.js');

console.log('Detected container runtime:', detectContainerRuntime());

const image = process.env.ENSEMBLE_SESSION_IMAGE || 'ghcr.io/ensemble-agent/ensemble-acp-session:latest';
const agyBinary = process.env.AGY_BINARY || '/root/.local/bin/agy';
const secArgs = buildContainerSecurityArgs({ usernsSandbox: true, pidsLimit: 256 });
const envArgs = buildAcpHardenedEnvArgs({
  usernsSandbox: true,
  targetCmd: '/opt/acp-tools/antigravity-acp/antigravity',
});

if (envArgs.some((a) => a.includes('AGY_CLI_ALLOW_AUTO_AGENT_MODE_WITHOUT_SANDBOX'))) {
  throw new Error('AGY_CLI_ALLOW_AUTO_AGENT_MODE_WITHOUT_SANDBOX must not be set');
}

const probePy = `
import ctypes, os, shutil, sys
libc = ctypes.CDLL("libc.so.6", use_errno=True)
libc.syscall.restype = ctypes.c_long
acp_pid = os.getpid()

# 1. Verify unnecessary syscalls remain blocked with EPERM (1)
blocked = [
    ("fsopen", 430, 0, 0, 0),
    ("fanotify_init", 300, 0, 0, 0),
    ("mbind", 237, 0, 0, 0),
    ("reboot", 169, 0, 0, 0),
    ("syslog", 103, 0, 0, 0),
    ("setns", 308, -1, 0, 0),
    ("pidfd_getfd", 438, -1, 0, 0),
    ("mount_setattr", 442, -100, 0, 0),
    ("keyctl", 250, 0, 0, 0),
    ("bpf", 321, 0, 0, 0),
]
for name, nr, a1, a2, a3 in blocked:
    libc.syscall.argtypes = [ctypes.c_long, ctypes.c_long, ctypes.c_long, ctypes.c_long]
    r = libc.syscall(nr, a1, a2, a3)
    err = ctypes.get_errno()
    assert r == -1 and err == 1, f"{name} returned r={r} errno={err}, expected EPERM(1)"
assert libc.unshare(0x08000000) == -1 and ctypes.get_errno() == 1, "CLONE_NEWIPC must be blocked"

# 2. Fork into sbox-equivalent namespaces and verify parent ACP /proc/<pid>/environ is unreadable
p2c_r, p2c_w = os.pipe()
c2p_r, c2p_w = os.pipe()
pid = os.fork()
if pid == 0:
    os.close(p2c_w); os.close(c2p_r)
    assert libc.unshare(0x10000000 | 0x00020000 | 0x20000000 | 0x40000000 | 0x04000000) == 0
    os.write(c2p_w, b"1")
    os.read(p2c_r, 1)
    pid2 = os.fork()
    if pid2 == 0:
        assert libc.mount(b"none", b"/", b"", 0x40000 | 0x4000, b"") == 0
        os.makedirs("/tmp/sbox-root", exist_ok=True)
        assert libc.mount(b"/", b"/tmp/sbox-root", b"", 0x1000 | 0x4000, b"") == 0
        os.makedirs("/tmp/sbox-root/tmp/probe-proc", exist_ok=True)
        assert libc.mount(b"proc", b"/tmp/sbox-root/tmp/probe-proc", b"proc", 0xe, b"") == 0
        os.makedirs("/tmp/sbox-root/tmp/oldroot", exist_ok=True)
        libc.syscall.argtypes = [ctypes.c_long, ctypes.c_void_p, ctypes.c_void_p]
        assert libc.syscall(155, ctypes.c_char_p(b"/tmp/sbox-root"), ctypes.c_char_p(b"/tmp/sbox-root/tmp/oldroot")) == 0
        os.chdir("/")
        assert libc.umount2(b"/tmp/oldroot", 2) == 0
        assert libc.sethostname(b"sbox-probe", 10) == 0
        # Before pivoting proc onto /proc, verify ancestor userns /proc/<acp_pid>/environ is denied
        for target in ("/proc/1/environ", f"/proc/{acp_pid}/environ"):
            try:
                open(target, "rb").read()
                raise AssertionError(f"FAIL: model command read {target}")
            except PermissionError:
                pass
        # Verify /sys/firmware stays masked (empty or unreadable) inside sbox as well
        try:
            fw_entries = os.listdir("/sys/firmware")
            assert not fw_entries, f"FAIL: /sys/firmware exposed entries inside sbox: {fw_entries}"
        except (PermissionError, FileNotFoundError):
            pass
        # Also verify private proc mount shows only child PIDs
        child_pids = [p for p in os.listdir("/tmp/probe-proc") if p.isdigit()]
        assert "1" in child_pids and len(child_pids) <= 2, f"unexpected proc pids: {child_pids}"
        print("SUPPORTED_PATH_OK", flush=True)
        os._exit(0)
    _, st2 = os.waitpid(pid2, 0)
    os._exit(os.waitstatus_to_exitcode(st2))

os.close(p2c_r); os.close(c2p_w)
assert os.read(c2p_r, 1) == b"1"
uid, gid = os.getuid(), os.getgid()
open(f"/proc/{pid}/setgroups", "wb").write(b"deny")
open(f"/proc/{pid}/uid_map", "wb").write(f"0 {uid} 1\\n".encode())
open(f"/proc/{pid}/gid_map", "wb").write(f"0 {gid} 1\\n".encode())
os.write(p2c_w, b"1")
_, st = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(st))
`;

const containerName = `ensemble-agy-probe-${Date.now()}`;
const mounts = existsSync(agyBinary)
  ? ['-v', `${agyBinary}:/opt/acp-tools/antigravity-acp/antigravity:ro`]
  : [];

try {
  execFileSync(
    'docker',
    [
      'run',
      '-d',
      '--name',
      containerName,
      ...secArgs,
      '--tmpfs',
      '/tmp:rw,exec,nosuid,nodev,size=128m',
      '--tmpfs',
      '/var/lib/ensemble-acp:rw,nosuid,nodev,size=64m,uid=10001,gid=10001,mode=0700',
      ...mounts,
      image,
      'node',
      '/opt/acp-sandbox/container-init.js',
    ],
    { encoding: 'utf8' }
  );

  // 1. Preflight passes on supported container
  await verifyUsernsSandboxInContainer(containerName);
  console.log('verifyUsernsSandboxInContainer (supported): OK');

  // 2. Full sbox-equivalent probe with fake secrets in parent ACP env
  const probeOut = execFileSync(
    'docker',
    [
      'exec',
      ...envArgs,
      '-e',
      'SECRET_TOKEN=FAKE_SECRET_123',
      '-e',
      'GEMINI_API_KEY=FAKE_GEMINI_456',
      '-e',
      'ENSEMBLE_HARNESS_GATEWAY_URL=http://127.0.0.1:3001/api/gateway/FAKE_GW_TOKEN',
      containerName,
      '/usr/local/bin/acp-exec',
      'python3',
      '-c',
      probePy,
    ],
    { encoding: 'utf8' }
  ).trim();
  console.log('Probe output:', probeOut);
  if (!probeOut.includes('SUPPORTED_PATH_OK')) {
    throw new Error(`Unexpected probe output: ${probeOut}`);
  }
} finally {
  try {
    execFileSync('docker', ['rm', '-f', containerName], { stdio: 'ignore' });
  } catch {
    // ignore
  }
}

// 3. Verify preflight fails loudly on container without userns seccomp / systempaths=unconfined
const blockedContainer = `ensemble-agy-blocked-${Date.now()}`;
try {
  execFileSync(
    'docker',
    [
      'run',
      '-d',
      '--name',
      blockedContainer,
      ...buildContainerSecurityArgs({ usernsSandbox: false, pidsLimit: 128 }),
      '--tmpfs',
      '/tmp:rw,exec,nosuid,nodev,size=64m',
      image,
      'node',
      '/opt/acp-sandbox/container-init.js',
    ],
    { encoding: 'utf8' }
  );
  let failed = false;
  try {
    await verifyUsernsSandboxInContainer(blockedContainer);
  } catch (err) {
    failed = true;
    console.log('verifyUsernsSandboxInContainer (blocked) failed loudly as expected:', err.message);
  }
  if (!failed) {
    throw new Error('Expected verifyUsernsSandboxInContainer to fail when userns is blocked');
  }
} finally {
  try {
    execFileSync('docker', ['rm', '-f', blockedContainer], { stdio: 'ignore' });
  } catch {
    // ignore
  }
}

// 4. Verify disposable probe guard runs command cleanly with masked /sys/firmware and preserves env
const probeTarget = buildDisposableProbeTargetArgs({
  usernsSandbox: true,
  useHardenedSessionImage: true,
  cmd: 'python3',
  args: ['-c', 'import os; print("PROBE_GUARD_OK", os.environ.get("HOME"))'],
});
const probeEnvArgs = buildAcpHardenedEnvArgs({
  usernsSandbox: true,
  targetCmd: probeTarget.envTargetCmd,
});
const guardedProbeOut = execFileSync(
  'docker',
  [
    'run',
    '--rm',
    ...buildContainerSecurityArgs({ usernsSandbox: true, pidsLimit: 128 }),
    ...probeEnvArgs,
    '-e',
    'HOME=/var/lib/ensemble-acp',
    image,
    ...probeTarget.containerTargetArgs,
  ],
  { encoding: 'utf8' }
).trim();
if (!guardedProbeOut.includes('PROBE_GUARD_OK /var/lib/ensemble-acp')) {
  throw new Error(`Disposable probe guard failed or scrubbed HOME unexpectedly: ${guardedProbeOut}`);
}
console.log('Disposable probe guard:', guardedProbeOut);
