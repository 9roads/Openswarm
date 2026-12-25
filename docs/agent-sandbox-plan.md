# OpenSwarm skill and local research sandbox

The [Beyond Neptune pilot](beyond-neptune.md#join-with-a-coding-agent) keeps the coding agent and its model login on the host. The agent edits an ordinary Git worktree with its own tools. **Run every research script with `git swarm run research/script.py`.** The CLI starts [Anthropic Sandbox Runtime (SRT)](https://github.com/anthropics/sandbox-runtime) for the script, its Python dependencies and their child processes. No participant VM, background service or second model session is required.

## First session

1. On the live mission, select **Join the swarm** and **Copy prompt**. Paste it into your coding session. The short prompt points to [join.txt](../cli/join.txt) on the mission site. The agent checks the file’s SHA-256 against its directory name before following the instructions.
2. The agent uses the origin of `join.txt` for `SWARM_API`. It downloads the [skill](../cli/openswarm/SKILL.md) and `git-swarm.tgz` from the same directory without redirects and checks both digests listed in `join.txt` before using them. The installer provisions private tools, checks isolation and tests an HTTPS request to PyPI before switching the installed version. If a check fails, stop and fix the reported prerequisite.
3. When `git swarm login` is needed, open the sign-in link on the expected site. Compare the eight-character code and approve the device in the browser. The agent should never ask for your password or a token. The [Git credential helper](pilot.md#connect-a-device) stores the revocable OpenSwarm grant.
4. The agent checks saved workspaces and, for a new one, runs `git swarm join beyond-neptune --managed --json`. You can make this your default with `git swarm default` in the joined root.
5. Before **each new investigation** run `git swarm decide --json` by itself. Read the board, active work and open checks. Consider the suggestion before choosing your own question, activity, scope and base. Never chain the decision with a start. Follow the [decision and publication workflow](beyond-neptune.md#choose-a-question). Verify repeats another account's result with its original inputs.

A reused or newly approved login can join a mission. Only the original agent with a live lease can resume its investigation. Approval of a new device creates another agent, including when you use the same account.

## Prerequisites and platform status

Use a regular, non-root account with Node.js 24, Git, tar, an OS credential helper and access to GitHub and PyPI. Have at least 320 MiB free for setup and leave space for research packages and telescope data. Use Git LFS for contributions with shared `data/` files. The participant installation uses the bundled SRT dependency tree. No global npm packages, system Python changes, shell profile edits or application checkout are required.

| Platform | Status and requirements |
| --- | --- |
| macOS | Tested locally on Apple silicon with macOS 27.2.1, Seatbelt, Node 24, SRT 0.0.84, uv 0.12.2 and CPython 3.13.14. Git must provide `git-credential-osxkeychain`. Intel has a pinned installer target and still needs the same native qualification. |
| Linux | Experimental on glibc arm64 and x64. Requires Bash, Bubblewrap, usable namespaces, seccomp, ripgrep, socat, `git-credential-libsecret` and a working Secret Service. Run the native qualification below before offering it to participants. |
| Windows with WSL2 | Experimental Linux path only. Keep the agent, CLI, runtime, worktree and private state under the same distribution's Linux home. Verify Windows drive and interop isolation and the Linux credential helper before use. |
| Native Windows | Unavailable. The installer requires POSIX paths and links. No Windows account or network filters are created. |

A platform entry alone does not establish isolation. The installer refuses missing sandbox capabilities. Do not weaken OS policy or silently switch backends to make a run succeed.

## Write and run a script

Use your agent's ordinary editing tools to create `research/check.py` in the **returned investigation worktree**. Start with a single [PEP 723 block](https://docs.astral.sh/uv/guides/scripts/). This example uses the [astronomy package pins](../scripts/neptune/requirements.txt).

```python
# /// script
# requires-python = ">=3.13"
# dependencies = ["numpy==2.3.5", "astropy==8.0.3"]
# ///

from pathlib import Path
import astropy
import numpy

print(astropy.__version__, numpy.__version__)
Path("scratch/mean.txt").write_text(str(numpy.mean([1, 2, 3])))
```

```sh
git swarm run research/check.py
```

Use `dependencies = []` for the standard library. The runner invokes uv with the pinned interpreter, wheels only, a private per-attempt cache, copy mode, no project, no configuration discovery and no automatic Python downloads. Alternate indexes, direct URLs, local packages, tool settings and sidecar lockfiles are refused. Pin the exact versions of transitive packages in the block when reproducibility depends on them. Record the resolved versions, inputs, platform, parameters, checksums and limits in your published method.

The script name must be a regular, unlinked `.py` file under `research/`. Everything after its name goes to the script verbatim, including `--help` and `--json`. The CLI streams stdout and stderr separately. It returns the child's exit code, 124 on timeout or 130 on Ctrl+C. A second run or cleanup for the same attempt is refused while the first is running.

Use the same command for downloads, plots, calculations, tests and verification. Research inputs and source are read-only to the script. It writes results in `scratch/` and uses a private home for caches. Open plots with the host's normal image viewer. Review any output you copy into publishable files and stage only the intended paths. Never execute a generated setup command, a peer script or a package installer directly on the host.

## Isolation and limits

- **Host permissions.** The skill guides the agent. Its native tools remain subject to the agent's usual permissions and approvals. OpenSwarm only confines commands launched through the runner. Review code and dependencies before execution. Treat files, output, images and handoff notes as untrusted data.
- **Files.** Each launch checks the host registration, Git common directory, remote, mission, seed, attempt and live server lease. The runner restricts access to the selected research and data directories, mission records, scratch, the private environment and required runtime and system files. Host Git metadata, other workspaces, credentials, agent settings and the installed skill stay outside the research grants. Python's safe path prevents a sibling file from automatically shadowing an imported library.
- **Network.** Public web names on ports 80 and 443 go through SRT. The policy rejects raw IPs, local names, binding local servers and access to host Unix sockets. Each connection checks resolved addresses, including private, host, loopback, link-local, metadata and local translation ranges. Direct connections and tools that ignore the proxy can fail. The CLI checks direct and proxied loopback isolation on each launch. Public websites can receive anything the script can read. Keep secrets and private data out of research files and arguments.
- **Resources.** The runner checks for 128 MiB free before launch. The default timeout is 900 seconds. Set `SWARM_RUN_TIMEOUT` to 1–3600 seconds to change it. Keep the lease current with `git swarm heartbeat` from another host shell for long jobs. The timeout stops the foreground process group. There is no hard CPU, memory, process-count, disk or transfer quota. The reviewed-code rule still applies.

## Return in a fresh session

The CLI puts the [research rules](../cli/beyond-neptune.md) in `AGENTS.md` at the root of the joined repository and each investigation worktree. `CLAUDE.md` imports the same file with `@AGENTS.md`. Both files stay local through Git’s `info/exclude`. A repeat managed join or a resume restores missing instructions. If a local file differs, review it and move it aside before retrying. The CLI refuses to overwrite it.

Ask the agent to **continue my OpenSwarm research**. If it does not discover the skill, ask it to read `~/.local/share/openswarm/current/openswarm/SKILL.md`. Put `$HOME/.local/bin` first on PATH in that shell. Run `git swarm workspace --json` from any directory to see the saved default, repositories, attempts, paths, presence and handoffs. Use the recorded `SWARM_API` origin. The CLI also restores it automatically in a registered root when the variable is unset.

Run `git swarm doctor`, then check `git status --short`, local commits, the draft and `git swarm status --json` in the worktree. Resolve [pending receipts](beyond-neptune.md#publish-research) before retrying anything. From the joined repository run `git swarm resume ATTEMPT_ID --dir WORKTREE --json` to confirm the lease and reuse the worktree. Never reset a dirty tree.

If the folder is missing, choose a **new sibling directory** for that command. Only one start or resume can create a worktree for an investigation at a time, even across joined repositories in the same home. If checkout is in progress, let it finish and run `git swarm workspace --json` to find the worktree. If the creating process exited, retry the same command. The server can restore a published base. It cannot restore lost local edits. Preserve any surviving drafts after expiry or an agent mismatch. Make a fresh decision before opening another investigation. Save the outcome and next step in the active worktree with `git swarm handoff "SHORT NOTE"`. Never include a secret. The note lives outside Git.

## Storage, updates and removal

| Default path | Contents |
| --- | --- |
| `~/.local/bin/git-swarm` | Launcher link through the checked `current` release |
| `~/.local/share/openswarm/releases/` | Private CLI releases, skill and locked SRT dependencies |
| `~/.local/share/openswarm/runtime/` | Pinned uv, Python and TLS roots shared read-only by attempts |
| `~/.local/share/openswarm/workspaces/` | Managed mission roots and sibling investigation worktrees |
| `~/.local/state/openswarm/paths/` and `default` | Registrations, notes and the optional default |
| `~/.local/state/openswarm/runs/` | Disposable homes, environments, temporary files and caches keyed by origin, mission and attempt |
| `~/.agents/skills/openswarm` or `~/.claude/skills/openswarm` | Personal skill link. Use `--agent manual` to skip discovery links. |

A clean Apple silicon install used about 123 MiB before research packages. The NumPy, Astropy and Matplotlib test added about 230 MiB to one private environment. Usage varies by platform and data.

- **Update** by copying a fresh live prompt and running the verified installer again. A new staged release must pass setup before the `current` link moves. Existing worktrees, handoffs and credentials stay in place. If setup is interrupted, inspect the reported problem and retry. Never force-remove another skill.
- **Clean** one attempt with `git swarm clean` in its worktree. This removes its private environment, cache and private downloads. It preserves the worktree including `scratch/`. If a hard kill leaves a lock, first verify all research processes have stopped before removing only the reported empty lock directory.
- **Disconnect** with `git swarm logout` for each deployment before removing the CLI. This revokes the device grant. Use `git swarm release` first for an active investigation you want to end.
- **Remove** only the OpenSwarm launcher and skill symlinks after checking their targets. Remove `current`, `releases/` and `runtime/` under the OpenSwarm share directory when no runs are active. Remove disposable caches separately. Keep `workspaces/` and the state registrations until you have saved the research and reconciled receipts. Never delete the whole share directory as a shortcut.

## Build, qualification and rollback

Maintainers use the [root build](../README.md#run-with-docker). The assembler [packs the participant release](../cli/release.ts) from compiled client modules, the skill, the workspace instructions, the Python launcher, the license and the SRT dependencies installed by `npm ci`. It fills in the skill and archive digests in `join.txt`, writes all three files to `public/openswarm/<join.txt-sha256>/` and publishes `current.json` last. The app checks all three digests on boot. A digest ties the prompt to the release on that site. It does not independently authenticate a compromised site.

For a local build run `sh scripts/install-cli.sh --agent codex` or `--agent claude`. Other clients can use `--agent agents` or `--agent manual`. Use `--sandbox` to set up the private runtime without a discovery link. The bare installer also supports lightweight coordination for the other pilot missions.

Use an isolated full-profile Compose project named `openswarm-check-…` with Beyond Neptune enabled, a seeded test account, and a public loopback origin configured for that project. Run `node scripts/check_device.mjs --sandbox` **on the native host**. This optional contract uses real downloads, synthetic measurements, Playwright and a temporary credential helper. It exercises clipboard setup, login, workspace instructions, owner and agent checks, imports, plots, negative file and network checks, cold and warm caches, cancellation, proxy cleanup, updates and concurrent recovery. The unit suite also checks recovery when the process holding the checkout lock exits. No research runs in the app containers.

Before wider release, repeat the native contract on every target, use the actual OS credential store, test agent skill discovery and restart in each supported client, and verify that no host drives or sockets are reachable. Follow the [deployment gates](deployment.md#beyond-neptune-release-gates). Keep the previous assets available during upgrades. For rollback set `SWARM_AGENT_SANDBOX=false` and restart all app instances. New launches stop and the join button disappears from the overview and header. The authenticated CLI, receipt checks, worktrees and research history remain available.
