# WalGit mission overlay

The [Compose build](../compose.yaml) passes the [pinned upstream
source](https://github.com/tobi/walgit/tree/80e9a20b29e29aefd16a4dae6f8e274cce85cca5)
as an additional context. The image retains upstream's MIT license.
[mission.patch](mission.patch) installs the request gate, protects both upstream
write paths, chunks mission notifications and disables event redirects.
[import.patch](import.patch) drains the child output while feeding a large
ref import. Waiting for all input to be written first can fill both pipes.
[swarm.rs](swarm.rs) is compiled as a child of upstream's smart HTTP module.
[research.rs](research.rs) adds a ticket-bound research tree reader. The patch
declares the upstream lockfile's existing regex crate directly for server-side
text and path checks. It adds that dependency edge to the lockfile without
changing resolved versions.

## Listener contract

The private instructions writer sets `SWARM_RETAIN_EVENTS=1` for the same
checkpoint overlap while leaving the HTTP gate disabled. With neither variable
set, the upstream checkpoint policy applies. Local development uses this
only on private loopback listeners for provisioning and README updates.
The [production entrypoint](cloud.sh)
requires an explicit allowlist. Use a dedicated listener. With that variable set,
the only public operations are readiness, health and Git smart HTTP for the listed
`owner/name.git` repositories. Ordinary fetches remain public. Generic writes,
repository creation, LFS, administrative APIs, forwarding and maintenance are
unavailable to contributors.

A three-minute ticket is a base64url JSON payload and an HMAC-SHA256 signature.
The gate verifies the audience, identity, repository, grant, attempt, generation,
base, destination, policy and limits. It uses direct `RefView` lookups after
sync, before the upstream v0 cache. The advertisement is private and uncacheable.
The upstream discovery and receive handlers independently refuse mission writes.
Only one zero-old-value create is accepted at `refs/swarm/c/<tip>`. Every
repository must contain exactly the reviewed [policy](policy.json). The fork
checks it again after admission and uses upstream WAL compare-and-swap.

A single ingest permit bounds concurrency. The command section is limited to
2 KiB, headers to 8 KiB and the pack to 5 MiB. The stage checks the trailer, up
to 64 submitted objects and every expanded size, including bases added during
thin-pack repair. Limits are 2 MiB per object and 20 MiB in total.
A fresh push has explicit null `base` and `baseRef` fields. Its advertisement
uses the Git empty-repository capabilities line, and its commit must have no parent.
For follow-ups the only allowed parent is the exact OID named by the ticket
and its permanent `refs/swarm/c/<oid>` ref. The fork checks the parent count
and identity on both admission and restore. Both forms use a simple unsigned header.
Under the original policy, approved regular JSON blobs are
permitted, up to 16 KiB each and 32 KiB combined. Stored content is read by OID,
without a checkout. Incoming objects unrelated to the permitted snapshot fail
admission. Approved inputs and the SHA-256 digest of the raw tree go to the
signed callback. A rejection or timeout before approval drops the private stage.
A lost response after promotion requires exact-ref reconciliation.

On a Swarm writer, a checkpoint retains segments covering the last 256
entries for the event bridge. Serving readers continue from the checkpoint.
The bridge verifies a contiguous sequence before publishing or advancing
its cursor. If another checkpoint wins during the read, delivery retries
from the durable cursor. A longer outage can still exceed the overlap and
trigger the two-way audit. Run reconciliation throughout the pilot and schedule
periodic full audits for lost notifications. Apply the `audit_id` migration
before starting the updated app. A new gap restarts both scans with a new
ID so an older audit cannot erase the request. Ordinary retries resume at
the last saved page.

For a two-way audit the app selects up to 16 published receipts before
requesting the next Git page. The first request also checks that the instructions branch exists.
WalGit returns the forward page and the requested exact names in one read
of the synchronized repository. Only an explicit null object ID confirms
absence. If the reply contains a valid prefix, the app holds confirmed
mismatches together and retries from the same cursors. Rebuild the app and
WalGit together when changing this internal request format.

For [research missions](../docs/open-research.md#share-files), the signed
ticket includes a file policy version and digest. Unknown policies fail.
The same non-checkout walk validates nested paths, regular modes, inline
UTF-8, the trusted attributes file and canonical LFS pointers on admission
and restore. It visits inherited entries and rejects unrelated objects. A
sorted manifest and exact control files fit within the 128 KiB callback.
The app independently checks this against its reservation and pins verified
generations. Only the app exposes an LFS Batch API. WalGit's built-in LFS
listener remains disabled. No data object enters the Git pack.

[guard.c](guard.c) clears inherited descriptors, limits resources, allows writes only
in private scratch and limits access to trusted objects and Git runtime files.
Each child has 384 MiB of address space, five seconds of CPU, a twelve-second
alarm, 64 descriptors and a 32 MiB file limit. Git uses a clean environment with
hooks, external protocols and replacement objects disabled. The Linux kernel
must enforce Landlock ABI 3 or later and seccomp. The [probe](check-sandbox.sh)
checks real pack ingestion, read-only bases and forbidden reads. The shared
process, its Git dependencies and the storage credentials remain in the trust
boundary. Run a separate containment review on the target kernel before launch.

## Update the official mission instructions

Each mission starts with a single `README.md` on `main`. Participants read it
with `openswarm mission readme`. Every research publication belongs to a
separate history, so updating the README leaves investigations and their bases
unchanged. A restart preserves the stored README. Editing a local fixture
affects newly provisioned repositories only.

Both writers [check the README](../scripts/check-instructions.pl) before creating
Git objects. They reject invalid UTF-8, blank text, NUL bytes and strings matching
the CLI's [credential pattern](../lib/protocol.ts). Review the contents for
private data as well. The Git image includes Perl. A standalone provisioning
host needs Git and Perl to run `scripts/make-instructions.sh`.

For an existing local pilot, review the complete UTF-8 README (1–32,768 bytes)
and run this command as the operator. Choose the active Compose profile.

```sh
docker compose --profile full exec -T walgit sh /update-instructions.sh beyond-neptune \
  < missions/beyond-neptune/fixtures/README.md
```

[The operator script](../docker/update-instructions.sh) uses a temporary
authenticated loopback listener and its own cache. It fetches the latest
`main`, skips unchanged content, and pushes a direct child with only
`README.md`. A conflicting update requires another review. The mission
listener continues to reject all participant writes to `main`.

On a protected provisioning host, use a private WalGit writer with a dedicated
token for the `instruction-maintainer` principal, auto-creation disabled and the
same repository [policy](policy.json). Keep that writer off the public network.
Push only a reviewed fast-forward of `main` containing the README. Check that the
new commit ID agrees with the official mission response. The policy blocks
forced updates, deletion and creation of research refs by the maintainer.
A deployment with a different stored policy must install the reviewed policy under provisioning
authority before enabling writes.

## Local contract tests

Use a fresh disposable project with the default ports free. From the root,
prepare the [host build](../README.md#host-development) with Node 24, npm and
a host `.env`, stock Git LFS and Python 3.13. Activate the
[Neptune test environment](../docs/neptune.md#try-it-locally) so `python3`
has NumPy and Astropy for the reviewed reference detector. Do not start a host
server for this check.

```sh
export COMPOSE_PROJECT_NAME=openswarm-check-local
export SWARM_APP_URL=http://app:3333
export SWARM_RESEARCH=true SWARM_LFS_WRITES=true
export SWARM_BEYOND_NEPTUNE=true SWARM_BEYOND_SHARING=true
export SWARM_SCREENING_TOKEN_BEYOND_NEPTUNE=$(openssl rand -hex 32)
npm run cli:tools
npm run test:cli
node scripts/check_lfs_transport.mjs
python3 -m unittest discover -s scripts/research -v
node --import=@poppinss/ts-exec --test scripts/git_bridge.test.mjs
docker compose --profile full build --build-arg CONTRACT_TESTS=1 walgit
docker compose --profile full build app postgres
docker compose --profile full up -d --wait --no-build
docker compose --profile full exec -T walgit sh /usr/local/share/check-sandbox.sh
npm run build
npx playwright install chromium --only-shell
sh scripts/check-local.sh full
npm run test:browser
node scripts/check_device.mjs
node --test scripts/beyond-neptune/demo.test.mjs
node scripts/check_pilot.mjs --fixture
node scripts/check_research.mjs --fixture
node scripts/check_restore.mjs
node scripts/check_refs.mjs
docker compose --profile full down
```

The two `--fixture` checks load a test-only Microsandbox SDK substitute for
reviewed fixtures in private temporary directories. The HTTP, Git, LFS, storage
and CLI paths are real. This verifies recovery without exercising VM isolation.
Never use the substitute with peer input. For native qualification start a fresh
disposable project on a supported virtualization host and replace `--fixture`
with `--vm` on both checks. Also pass `--vm` to `check_device.mjs` for the
download, installation, edit, run and restart checks. Allow time for the
full five-minute idle shutdown. This check verifies that status, board reads
and lease renewal keep the disk stopped, then a guest file read wakes the
same VM and recovers the draft. With public archives
available, use `BEYOND_LIVE=1 node scripts/check_device.mjs --vm` to run the
Beyond Neptune archive tests in the same guest, including cold public reads
and verified cache hits. Run these commands on the host, outside the application
containers. Use
`node scripts/check_vm_lifecycle.mjs --vm` with `pgrep` to verify idle shutdown,
the lifetime limit and interrupted setup cleanup independently of the server.

`check_pilot.mjs` temporarily stops the app to check admission failure. It brings
back only the app with `docker compose up -d --no-build --no-deps --wait app` and
waits for readiness before retrying the push.

`check_lfs_transport.mjs` runs the stock client against two local origins,
including interrupted transfers and credential isolation. `check_research.mjs`
uses the installed CLI, isolated identities, WalGit, PostgreSQL and the storage
emulator to share, selectively fetch, reproduce and restore research files.
It writes permanent test refs in the disposable project. With both Beyond
Neptune flags enabled, it checks an independent research root, a lost
screening response, private parent and child commits, editor approval in
order, a two-slice publication, the public download instructions, a selective pull, a second
owner's repeat, storage reuse and replay from the compiled application.
It also checks an operator grant, publication without an editor, recovery
of a lost reply and the return to normal screening after revocation.

`check_device.mjs` runs the installed CLI and a real browser with an isolated
credential helper. It checks logout and revocation when the helper fails.
With Beyond Neptune screening enabled it checks that two logins on the same
account inherit the exemption. The fixture run also checks ten concurrent joins with one browser approval,
one shared VM, separate worktrees and leases, and account revocation.

Activate the [local Python environment](../docs/neptune.md#try-it-locally)
before running the Neptune check. It runs the shipped baseline over one row, verifies the published
script and field list, and repeats the search after a peer fetch. The operator
executes only the trusted baseline in a temporary folder.

`check_pilot.mjs` installs the built CLI into a temporary prefix. Independent
accounts share a negative result, discover the automatic replication task and
recover from a client killed after stock Git reports success. Another task
exercises a failed checkout, reassignment, intermediate publication and an
explicit squash of unpublished commits. Mosaic exercises a direct upload
with a forced interruption and an explicit unpublished conversion. The test stops
the app during a Git admission, verifies rejected objects and scratch cleanup,
sends a valid control and compares restored projections. It writes permanent
refs in this disposable stack. The checks refuse a project name outside
`openswarm-check-*`. Remove **only that disposable project's** volumes if you
want to reclaim the benchmark storage.

`check_restore.mjs` uses the pilot data from the preceding check. It approves a
local moderator in Chromium, temporarily hides a fixture and suspends its owner,
then copies the database with `pg_dump` and `pg_restore`. It reverses those
actions and revokes the token. Only the copy receives simulated damage and an
applied repair. With research enabled the drill also rebuilds Neptune's branch
assignments, citations and progress index. It checks that file pins, receipts,
verdicts, account workspace IDs, moderation history, task slots and completions stay unchanged and
removes the copy on exit. Use a disposable project without other writers.

`check_refs.mjs` imports distinct SHA-1 tips under a random RustFS prefix. A
private fixture signs off on the fixed benchmark input so the measurements
isolate the Git path. Each population uses a new server cache. The script
compares cold and 25 warm discoveries, races four creates with retries, decodes
the real pack headers and verifies every final ref. A change in the scoped wire
size across populations, a cacheable response or retransmitted history fails
the check. The benchmark reports the largest process high-water mark and counts
logged object-store requests. These development measurements on an Apple
silicon host with stock Git 2.50.1 are illustrative. Rerun on the target runtime.

| Distinct refs | Discovery | Largest pack | Objects |      Cold | Warm p95 | Peak process RSS | RustFS log operations |
| ------------: | --------: | -----------: | ------: | --------: | -------: | ---------------: | --------------------: |
|         1,002 |     199 B |        369 B |       4 |  25.70 ms |  6.65 ms |      126,088 KiB |                   105 |
|        10,002 |     199 B |        368 B |       4 |  50.22 ms | 11.53 ms |      128,788 KiB |                   105 |
|       100,002 |     199 B |        369 B |       4 | 508.16 ms |  9.20 ms |      202,292 KiB |                   104 |

Cold work and resident memory can grow with the ref snapshot. The wire bound
does not establish a bound on storage cost or cold latency. These runs use
local storage. Measure actual GCS operations and billing independently.

## Updating the upstream revision

1. Inspect upstream changes to repository routing, receive parsing, native CAS,
   policy parsing, exact lookups, v0 rendering, the event cursor and direct import.
2. In a separate temporary checkout, apply the two patches with `git apply --check`
   followed by `git apply`. Copy `swarm.rs`, `research.rs`, `research-tests.json`
   and `policy.json` to the server's `src` directory. Review the direct regex
   dependency and keep the build locked.
3. Refresh the small patches for the new source, the pinned context in Compose,
   the build SHA and the deployment build command. Preserve published PR history.
4. Run the entire local contract suite and [CI workflow](../.github/workflows/contract.yml).
   Compare timings, memory, logged object-store operations and the two ticket
   scopes. Repeat the [live release gates](../docs/deployment.md#release-gates)
   before deploying the new fork.
