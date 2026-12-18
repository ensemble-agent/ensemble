# Container Hardening & Antigravity `sbox` Isolation

Ensemble isolates each ACP session inside a dedicated container (`ghcr.io/ensemble-agent/ensemble-acp-session:latest`, defined in [`Dockerfile.acp-session`](../Dockerfile.acp-session)) configured in [`server/acp-manager.ts`](../server/acp-manager.ts).

## Default Session Container Profile (`ensemble.sec_v2=v3`)

All standard ACP providers (`claude-code-acp`, `codex-acp`, `opencode-acp`, `gemini-acp`, `ensemble-sandbox`, custom harnesses) run with:

- `--cap-drop=ALL`, `--security-opt no-new-privileges:true`, `--security-opt label=disable`, `--read-only`, `--pids-limit 256` (or `128` for disposable probes), `--ulimit core=0:0`.
- Docker's default seccomp profile (`SCMP_ACT_ERRNO` `EPERM`), which blocks `clone(CLONE_NEW*)`, `unshare`, `mount`, `umount2`, `pivot_root`, and `sethostname` when `CAP_SYS_ADMIN` is dropped.
- Docker's default `MaskedPaths` and `ReadonlyPaths` over `/proc/*` and `/sys/*`.
- Separate UIDs: `acp` (`10001:10002`) runs the ACP server with `LD_PRELOAD=/usr/local/lib/libensemble_nodump.so` (`PR_SET_DUMPABLE=0`), `acp-exec`, `ENSEMBLE_SCRUB_MARKER=1`, and `shell-scrub` (`sh`/`bash`) scrubbing `ENSEMBLE_SECRET_KEYS`, while `sandbox` (`10002:10002`) owns `/workspace`.
- Server-side credential injection (`server/secret-gateway.ts`) keeps raw upstream API keys out of the container environment.

## Antigravity Profile (`ensemble.sec_v2=v3-userns` / `v3-userns-aa-unconfined`)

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
   - `detectContainerRuntime()` inspects structured JSON from `docker version --format '{{json .}}'` and `docker info --format '{{json .}}'` (catching `podman-docker` shims and remote `DOCKER_HOST` Podman sockets via both native `host`/`store` metadata and Podman's Docker-compat `info` fields, caching verified results). Unknown or ambiguous runtime detection fails closed rather than emitting `systempaths=unconfined`.
   - On **Docker**, CLI flags cannot unmask `/proc/*` selectively (`--security-opt mask=/...` and `unmask=/...` are rejected), so `buildContainerSecurityArgs` passes `--security-opt systempaths=unconfined` together with `--tmpfs /sys/firmware:ro,nosuid,nodev,noexec`.
   - On **Podman**, `buildContainerSecurityArgs` uses the narrower `--security-opt unmask=/proc/acpi:/proc/asound:/proc/interrupts:/proc/kcore:/proc/keys:/proc/latency_stats:/proc/scsi:/proc/timer_list:/proc/sysrq-trigger:/proc/bus:/proc/fs:/proc/irq:/proc/sys` plus `--tmpfs /sys/firmware:ro,nosuid,nodev,noexec`, keeping `/sys/firmware` and `/sys/devices/virtual/powercap` masked. Note that full session creation still requires a Docker daemon (`ensureChatContainer` adds `--tmpfs /home/sandbox:...uid=10002,gid=10002,mode=0770` for all providers/images, and hardened/unauthenticated `runDisposableAcpProbe` paths add `--tmpfs /var/lib/ensemble-acp:...uid=10001,gid=10001,mode=0700`, which Podman 6.2 rejects; tracked in #47).
   - `--security-opt label=disable` has been set on all session containers since initial commit `fa79a40` (and on `ensemble-web` in `compose.yaml`). On SELinux enforcing hosts (both Docker 29.9 and Podman 6.2), removing it triggers `avc: denied { mount } ... dev="proc" ino=1 scontext=system_u:system_r:container_t:s0:c... tcontext=system_u:object_r:proc_t:s0 tclass=filesystem permissive=0`, causing `mount("proc", ...)` inside the `sbox` user namespace to fail with `EACCES` (`Permission denied`). Un-relabeled host bind mounts (`admin_home_t`, `gconf_home_t`) also fail under `container_t` without `:z`. See SELinux analysis below for narrower alternatives tested on Fedora CoreOS 45.
   - **AppArmor relaxation on Docker hosts:** `detectContainerAppArmorEnabled()` parses `docker info --format '{{json .}}'` `SecurityOptions` for `name=apparmor`. When detected (e.g. Ubuntu 26.04/Debian with Docker's `docker-default (enforce)` profile), Antigravity (`usernsSandbox`) containers receive `--security-opt apparmor=unconfined` **only when** the admin setting `allowAntigravityAppArmorUnconfined` ("Allow AppArmor relaxation for Antigravity sandbox", default **on**, Admin Panel → Containers) is enabled. Other harnesses, Podman, and SELinux/non-AppArmor Docker hosts are unchanged. When the setting is off on an AppArmor host, Ensemble fails closed before container creation with an error naming the setting; containers also carry the label `ensemble.sec_v2=v3-userns-aa-unconfined` so stale containers created with an older security profile are recreated. Turning the setting off immediately stops and removes running relaxed Antigravity containers (and ends their live sessions) via `enforceAntigravityAppArmorContainers()` under the per-conversation lifecycle lock; Docker/enforcement failures keep the setting saved as `false`, are logged server-side, are returned to the Admin Panel as `enforcement: { removed, failed }` (shown as a non-blocking themed warning), and are retried by the existing reaper loop. `ensureSession()` also refuses to reuse a live Antigravity session/container while relaxation is off on an AppArmor host (tearing it down under the same lock and failing closed), and `ensureChatContainer()` removes any pre-existing relaxed container/session before failing closed. Admin settings endpoints reject non-boolean `allowAntigravityAppArmorUnconfined` values with HTTP 400 (and the DB layer refuses to coerce malformed values). See AppArmor analysis below.
   - Every Antigravity container path enforces `/sys/firmware` masking before executing the agent: `verifyUsernsSandboxInContainer` (hardened session containers), `verifyFirmwareMaskedInContainer` (non-hardened/custom session containers), and `buildDisposableProbeTargetArgs` (disposable ACP probes on both hardened and custom images).
   - `verifyUsernsSandboxInContainer` distinguishes `mount("proc")` failures by errno: `EACCES`/`errno=13` reports an AppArmor denial and names the `allowAntigravityAppArmorUnconfined` setting; `EPERM`/`errno=1` reports `mnt_already_visible()` and the required `systempaths=unconfined`/Podman `unmask=/proc/...` flags; `unshare(CLONE_NEWUSER)` `EPERM` points at host unprivileged-userns policy.

### Exact Exposure Breakdown under Docker `systempaths=unconfined` + `--tmpfs /sys/firmware:ro,nosuid,nodev,noexec`

| Path | Status for `uid 10001:10002` & inside `sbox` | Notes |
| --- | --- | --- |
| `/sys/firmware` (`memmap`, `efi`, `acpi`, `dmi`) | **Masked (empty read-only `tmpfs`)** | Re-masked by `--tmpfs /sys/firmware:ro,nosuid,nodev,noexec`; verified by `verifyUsernsSandboxInContainer`. |
| `/proc/kcore`, `/proc/timer_list`, `/proc/sysrq-trigger` | **Denied (`EACCES`)** | Owned by `root:root` (`0400`/`0200`); inaccessible with `--cap-drop=ALL` and `no-new-privileges:true`. |
| `/proc/sys/*` writes (`core_pattern`, `drop_caches`, etc.) | **Denied (`EACCES` / `EPERM`)** | Host sysctls cannot be written by `10001:10002` (only `ns_last_pid` is writable inside `sbox`'s own child PID namespace). |
| `/proc/keys`, `/proc/latency_stats` | **Read-only, minimal** | `/proc/keys` shows only the process's own empty keyring metadata (`keyctl` is blocked by seccomp). |
| `/proc/scsi`, `/proc/acpi`, `/proc/asound`, `/proc/interrupts`, `/proc/bus`, `/proc/fs`, `/proc/irq` | **Accepted read-only host-hardware-inventory exposure** | Re-masking `/proc/*` subpaths re-triggers `mnt_already_visible()` `EPERM` on `sbox`'s `mount("proc", ...)`. Virtual SCSI model strings (`QEMU HARDDISK`/`DVD-ROM`) and ACPI wakeup/sound/IRQ listings are readable read-only. |
| `/sys/devices/virtual/powercap` | **Unmasked if present on host** | Cannot be unconditionally `--tmpfs` mounted because `/sys` is read-only and hosts without `powercap` fail `mkdirat` with `EROFS`. Remains masked on Podman hosts via narrower `unmask=/proc/...`. |

### SELinux Enforcement Analysis (Fedora CoreOS 45, Docker 29.9 & Podman 6.2)

Under default `container_t` (without `--security-opt label=disable`), `remount_private`, `bind_root`, and `sethostname` succeed inside `sbox`, and only `mount("proc", ...)` fails with `EACCES`:

```text
type=AVC ... avc:  denied  { mount } ... name="/" dev="proc" ino=1
  scontext=system_u:system_r:container_t:s0:c731,c888
  tcontext=system_u:object_r:proc_t:s0 tclass=filesystem permissive=0
```

Alternatives verified on this host (`Enforcing`, `container-selinux` priority 200):

| Option | Result | Notes / Trade-offs |
| --- | --- | --- |
| Default `container_t` + `virt_sandbox_use_sys_admin=on` | **Fails (`EACCES`)** | Boolean only grants `capability`/`cap_userns` `sys_admin`, not `filesystem mount` on `proc_t`. No boolean in `container.cil` grants `container_t` `proc_t:filesystem mount`. |
| `--security-opt label=type:container_userns_t` (with `--init`) | **Fails (`entrypoint`)** | Built-in type keeps SELinux enforcing + MCS, and grants `proc_t:filesystem mount`, but `--init` bind-mounts host `/usr/sbin/docker-init` / `/run/podman-init` (`bin_t`), which `container_userns_t` lacks `entrypoint` on. |
| `--security-opt label=type:container_userns_t` (no `--init`) | **Works (both runtimes)** | All `sbox` steps pass on Docker 29.9 and Podman 6.2 with MCS isolation (`s0:cX,cY`). Requires dropping `--init` (`server/container-init.ts` does not reap zombies), `:z` on bind mounts (`admin_home_t`/`gconf_home_t` otherwise denied), and a policy defining `container_userns_t`. |
| Custom CIL `(allow container_t proc_t (filesystem (mount)))` | **Works (Docker)** | Minimal 1-line module allows `sbox` under `container_t` with `--init` and zero AVCs, but requires manual host-wide `semodule -i`. |
| `--security-opt label=disable` (`spc_t`) | **Works (both runtimes)** | Disables SELinux confinement (`spc_t:s0`). Already set on all harnesses since `fa79a40` because bind mounts omit `:z` (host `admin_home_t`/`gconf_home_t` fail under `container_t`) and host-mode `gateway.sock` (`unconfined_t`) denies `connectto` from `container_t` (`spc_t` `ensemble-web` sockets succeed). |

### AppArmor Enforcement Analysis (Ubuntu 26.04 Proxmox LXC, Docker 29.10, Issue #52)

Production `10.0.0.115` is an Ubuntu 26.04 Proxmox LXC container (kernel `7.0.14-30-pve`, Docker `29.10.2`, AppArmor enabled, no SELinux, lxcfs mounts on the LXC host `/proc`). Inside the LXC itself `/proc/self/attr/current` and `/proc/self/attr/apparmor/current` are both `unconfined`, `CapEff=000001ffffffffff`, `uid_map` is `0 100000 65536`, `kernel.unprivileged_userns_clone=1`, and `kernel.apparmor_restrict_unprivileged_userns=0` — so Proxmox/LXC confinement is **not** the cause. Inside a throwaway Docker container from `ensemble-acp-session:latest` with `systempaths=unconfined`, `/proc/self/mountinfo` shows only a single `proc` mount; none of the LXC's 10 `fuse.lxcfs` mounts leak into the container. `docker info` reports `SecurityOptions: ["name=apparmor,profile=default","name=seccomp,profile=builtin","name=cgroupns"]`, and the default container profile is `docker-default (enforce)`.

With the pre-#52 Ensemble args (no AppArmor flag), the preflight fails with `mount(proc) in userns failed: Permission denied (errno=13)` (`EACCES`), while `unshare(CLONE_NEWUSER)`, `uid_map` setup, and `sethostname` succeed. Toggling one variable at a time in throwaway containers:

| Case | `apparmor` | `seccomp` | `systempaths` | Result |
| --- | --- | --- | --- | --- |
| Exact pre-#52 args | `docker-default` | `seccomp-acp-sandbox.json` | `unconfined` | FAIL `EACCES(13)` on `mount("proc")` (also `mount(MS_REC\|MS_PRIVATE)` / bind root) |
| AppArmor unconfined | `unconfined` | `seccomp-acp-sandbox.json` | `unconfined` | **PASS** full sbox probe (pivot_root, umount2, sethostname, all 11 blocked syscalls `EPERM(1)`, `/proc/1/environ` & `/proc/<pid>/environ` denied, `/sys/firmware` empty, `core_pattern`/`drop_caches` writes `EACCES(13)`) |
| Seccomp unconfined only | `docker-default` | `unconfined` | `unconfined` | FAIL `EACCES(13)` on `mount("proc")` |
| AppArmor unconfined, default systempaths | `unconfined` | `seccomp-acp-sandbox.json` | Docker default masks | FAIL `EPERM(1)` on `mount("proc")` (`mnt_already_visible()`) |
| AppArmor + seccomp unconfined, default systempaths | `unconfined` | `unconfined` | Docker default masks | FAIL `EPERM(1)` on `mount("proc")` |
| `--privileged` (diagnostic only) | `unconfined` | `unconfined` | `unconfined` | PASS (never used as the fix) |

Both fixes are independently required on AppArmor hosts: `apparmor=unconfined` avoids `EACCES` from `docker-default`, and `systempaths=unconfined` avoids `mnt_already_visible()` `EPERM`.

**Chosen fix & isolation trade-off:** `docker-default` cannot be extended at runtime by `ensemble-web` (`CapAdd=[]`, `Privileged=false`, no `/sys/kernel/security` mount), so a custom host-installed AppArmor profile would require manual `apparmor_parser -r` on every Ubuntu/Debian deployment. Instead, Ensemble applies `--security-opt apparmor=unconfined` **only** to Antigravity (`usernsSandbox`) Docker containers, matching the already-required `label=disable` SELinux parity on all session containers. All other boundaries remain enforced: `docker/seccomp-acp-sandbox.json` (`EPERM`), `--cap-drop=ALL`, `no-new-privileges:true`, `--read-only`, `--pids-limit`, `--tmpfs /sys/firmware:ro,nosuid,nodev,noexec`, `--user 10001:10002`, and the `sbox` user namespace itself. The trade-off is losing `docker-default`'s redundant MAC rules over `/proc`/sysrq/ptrace/raw paths, which are still covered by seccomp, capability dropping, file permissions, and the unprivileged user namespace. Operators who want strict AppArmor confinement can disable the Admin Panel toggle and install a custom profile; Antigravity then fails closed with an actionable error instead of a raw `Permission denied`.

**Verified on production `10.0.0.115`:** A locally built `Dockerfile.acp-session` image (temporary `agy-debug-session:verify` tag, loaded and removed afterwards) was run in `--rm` throwaway containers with the exact args emitted by `buildContainerSecurityArgs` + `buildAcpHardenedEnvArgs` (`--security-opt apparmor=unconfined`, `seccomp=/tmp/agy-debug-seccomp.json`, `systempaths=unconfined`, `label=disable`, `no-new-privileges:true`, `--cap-drop=ALL`, `--pids-limit 256`, `--read-only`, `--tmpfs /sys/firmware:ro,nosuid,nodev,noexec`, session `/tmp`/`/run`/`/home/sandbox` tmpfs, `--ulimit core=0:0`, `--user 10001:10002`, `ENSEMBLE_SCRUB_MARKER=1`). The repo preflight exited `0` and the full `sbox` probe printed `FULL_SBOX_PROBE_OK` with exit `0` (including all blocked syscalls returning `EPERM(1)`, `/proc/1/environ` and `/proc/<pid>/environ` denied, `/sys/firmware` empty, and private procfs containing only child PIDs). Production state (`ensemble-web`, `/root/ensemble`, other chat containers, host configs) was untouched and all debug images/containers/temp files were removed.

**Why it "worked a few releases ago":** Before PR #40 (`53eff7c`, `v0.1.18`), `server/acp-manager.ts` had no `USERNS_SANDBOX_PREFLIGHT_SCRIPT`, no `--sandbox` flag for `agy acp`, no `docker/seccomp-acp-sandbox.json`, and no `systempaths=unconfined`; `mount("proc")` inside a userns was never attempted or probed at startup. PR #40 introduced `sbox` + the fail-closed preflight, which passed on Fedora CoreOS (`10.0.0.112`, SELinux + `label=disable`) but exposed Docker's AppArmor denial on Ubuntu (`10.0.0.115`). `Dockerfile.acp-session` has zero diff between that release and current `main`.
