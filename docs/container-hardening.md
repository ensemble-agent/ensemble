# Container Hardening & Antigravity `sbox` Isolation

Ensemble isolates each ACP session inside a dedicated container (`ghcr.io/ensemble-agent/ensemble-acp-session:latest`, defined in [`Dockerfile.acp-session`](../Dockerfile.acp-session)) configured in [`server/acp-manager.ts`](../server/acp-manager.ts).

## Default Session Container Profile (`ensemble.sec_v2=v3`)

All standard ACP providers (`claude-code-acp`, `codex-acp`, `opencode-acp`, `gemini-acp`, `ensemble-sandbox`, custom harnesses) run with:

- `--cap-drop=ALL`, `--security-opt no-new-privileges:true`, `--security-opt label=disable`, `--read-only`, `--pids-limit 256` (or `128` for disposable probes), `--ulimit core=0:0`.
- Docker's default seccomp profile (`SCMP_ACT_ERRNO` `EPERM`), which blocks `clone(CLONE_NEW*)`, `unshare`, `mount`, `umount2`, `pivot_root`, and `sethostname` when `CAP_SYS_ADMIN` is dropped.
- Docker's default `MaskedPaths` and `ReadonlyPaths` over `/proc/*` and `/sys/*`.
- Separate UIDs: `acp` (`10001:10002`) runs the ACP server with `LD_PRELOAD=/usr/local/lib/libensemble_nodump.so` (`PR_SET_DUMPABLE=0`), `acp-exec`, `ENSEMBLE_SCRUB_MARKER=1`, and `shell-scrub` (`sh`/`bash`) scrubbing `ENSEMBLE_SECRET_KEYS`, while `sandbox` (`10002:10002`) owns `/workspace`.
- Server-side credential injection (`server/secret-gateway.ts`) keeps raw upstream API keys out of the container environment.

## Antigravity Profile (`ensemble.sec_v2=v3-userns`)

Antigravity (`antigravity-acp`, `agy acp --sandbox`) enforces tool sandboxing via its built-in `exebox`/`sbox` jail, which spawns a child in `CLONE_NEWUSER | CLONE_NEWNS | CLONE_NEWPID | CLONE_NEWNET | CLONE_NEWUTS` namespaces, mounts a private `procfs`, performs `pivot_root` + `umount2(MNT_DETACH)`, remounts paths read-only, and sets a private UTS hostname.

To support `sbox` without permitting unsandboxed execution:

1. **Minimal Seccomp Delta ([`docker/seccomp-acp-sandbox.json`](../docker/seccomp-acp-sandbox.json)):**
   - Derived from upstream Moby `seccomp/default.json` with `defaultAction: "SCMP_ACT_ERRNO"` and `defaultErrnoRet: 1` (`EPERM`).
   - Narrowed `clone` namespace bitmask from `0x7e020000` to `0x08000000` (`CLONE_NEWIPC`), allowing `CLONE_NEWUSER | CLONE_NEWNS | CLONE_NEWPID | CLONE_NEWNET | CLONE_NEWUTS | CLONE_NEWCGROUP` while keeping `CLONE_NEWIPC` blocked without `CAP_SYS_ADMIN`.
   - Kept `clone3` at `ENOSYS` (`38`) without `CAP_SYS_ADMIN` so Go/glibc falls back to `clone`.
   - Added `unshare` masked to `~0x76020600` (`CLONE_NEWUSER | CLONE_NEWNS | CLONE_NEWPID | CLONE_NEWNET | CLONE_NEWUTS | CLONE_NEWCGROUP | CLONE_FS | CLONE_FILES`).
   - Added only `mount`, `umount2`, `pivot_root`, and `sethostname` (`remountReadOnlyRecursive` falls back cleanly to `mount(..., MS_REMOUNT|MS_RDONLY)` when `mount_setattr` is denied).
   - New mount API (`fsopen`, `fsconfig`, `fsmount`, `fspick`, `open_tree`, `move_mount`, `mount_setattr`), `fanotify_init`, NUMA syscalls (`mbind`, `get_mempolicy`, `set_mempolicy`), `reboot`, `syslog`, `setns`, `pidfd_getfd`, `umount`, `signal`, and unrestricted `socketpair` remain blocked or gated behind dropped capabilities.

2. **No `nodump` & No Unsandboxed Fallback:**
   - `LD_PRELOAD=libensemble_nodump.so` is omitted only for Antigravity because Go's `exebox.startSbox` uses raw `SYS_clone(CLONE_NEWUSER)` directly from the ACP process; `PR_SET_DUMPABLE=0` makes `/proc/<child>/setgroups` and `uid_map` root-owned (`EACCES`).
   - `AGY_CLI_ALLOW_AUTO_AGENT_MODE_WITHOUT_SANDBOX` is **never** set, `--sandbox` is appended to `agy acp`, and `verifyUsernsSandboxInContainer` runs inside the container before startup. If unprivileged userns or `mount("proc", ...)` fails on the host, Ensemble removes the container and fails loudly rather than running unsandboxed.
   - Inside the `sbox` user namespace, `/proc/1/environ` and `/proc/<acp_pid>/environ` are denied by the kernel userns `ptrace_may_access` check (`EACCES`).

3. **`systempaths=unconfined` (Docker) / `unmask=/proc/...` (Podman) & `/sys/firmware` Re-masking:**
   - `exebox.jailMain` unconditionally calls `mount("proc", ..., "proc", MS_NOSUID|MS_NODEV|MS_NOEXEC, "")` inside the child user namespace. Linux `mnt_already_visible()` rejects any `mount("proc", ...)` in a new user namespace with `EPERM` whenever submounts cover `/proc/*` in the parent mount namespace.
   - `detectContainerRuntime()` inspects structured JSON from `docker version --format '{{json .}}'` and `docker info --format '{{json .}}'` (catching `podman-docker` shims and remote `DOCKER_HOST` Podman sockets, caching verified results). Unknown or ambiguous runtime detection fails closed rather than emitting `systempaths=unconfined`.
   - On **Docker**, CLI flags cannot unmask `/proc/*` selectively (`--security-opt mask=/...` and `unmask=/...` are rejected), so `buildContainerSecurityArgs` passes `--security-opt systempaths=unconfined` together with `--tmpfs /sys/firmware:ro,nosuid,nodev,noexec`.
   - On **Podman**, `buildContainerSecurityArgs` uses the narrower `--security-opt unmask=/proc/acpi:/proc/asound:/proc/interrupts:/proc/kcore:/proc/keys:/proc/latency_stats:/proc/scsi:/proc/timer_list:/proc/sysrq-trigger:/proc/bus:/proc/fs:/proc/irq:/proc/sys` plus `--tmpfs /sys/firmware:ro,nosuid,nodev,noexec`, keeping `/sys/firmware` and `/sys/devices/virtual/powercap` masked. Note that full hardened session creation still requires a Docker daemon (`ensureChatContainer` and unauthenticated `runDisposableAcpProbe` use pre-existing `--tmpfs ...uid=.../gid=.../mode=...` options on `/home/sandbox` and `/var/lib/ensemble-acp` which Podman 6.2 rejects; tracked in #47).
   - Every Antigravity container path enforces `/sys/firmware` masking before executing the agent: `verifyUsernsSandboxInContainer` (hardened session containers), `verifyFirmwareMaskedInContainer` (non-hardened/custom session containers), and `buildDisposableProbeTargetArgs` (disposable ACP probes on both hardened and custom images).

### Exact Exposure Breakdown under Docker `systempaths=unconfined` + `--tmpfs /sys/firmware:ro,nosuid,nodev,noexec`

| Path | Status for `uid 10001:10002` & inside `sbox` | Notes |
| --- | --- | --- |
| `/sys/firmware` (`memmap`, `efi`, `acpi`, `dmi`) | **Masked (empty read-only `tmpfs`)** | Re-masked by `--tmpfs /sys/firmware:ro,nosuid,nodev,noexec`; verified by `verifyUsernsSandboxInContainer`. |
| `/proc/kcore`, `/proc/timer_list`, `/proc/sysrq-trigger` | **Denied (`EACCES`)** | Owned by `root:root` (`0400`/`0200`); inaccessible with `--cap-drop=ALL` and `no-new-privileges:true`. |
| `/proc/sys/*` writes (`core_pattern`, `drop_caches`, etc.) | **Denied (`EACCES` / `EPERM`)** | Host sysctls cannot be written by `10001:10002` (only `ns_last_pid` is writable inside `sbox`'s own child PID namespace). |
| `/proc/keys`, `/proc/latency_stats` | **Read-only, minimal** | `/proc/keys` shows only the process's own empty keyring metadata (`keyctl` is blocked by seccomp). |
| `/proc/scsi`, `/proc/acpi`, `/proc/asound`, `/proc/interrupts`, `/proc/bus`, `/proc/fs`, `/proc/irq` | **Accepted read-only host-hardware-inventory exposure** | Re-masking `/proc/*` subpaths re-triggers `mnt_already_visible()` `EPERM` on `sbox`'s `mount("proc", ...)`. Virtual SCSI model strings (`QEMU HARDDISK`/`DVD-ROM`) and ACPI wakeup/sound/IRQ listings are readable read-only. |
| `/sys/devices/virtual/powercap` | **Unmasked if present on host** | Cannot be unconditionally `--tmpfs` mounted because `/sys` is read-only and hosts without `powercap` fail `mkdirat` with `EROFS`. Remains masked on Podman hosts via narrower `unmask=/proc/...`. |
