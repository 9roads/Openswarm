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

An unset `SWARM_REPOS` retains upstream behavior, used only for the loopback
bootstrap during local development. The [production entrypoint](cloud.sh)
requires an explicit allowlist. Use a dedicated listener. With that variable set,
the only public operations are readiness, health and Git smart HTTP for the listed
`owner/name.git` repositories. Ordinary fetches remain public. Generic writes,
repository creation, LFS, administrative APIs, forwarding and maintenance are
unavailable to contributors.

A three-minute ticket is a base64url JSON payload and an HMAC-SHA256 signature.
The gate verifies the audience, identity, repository, grant, attempt, generation,
base, destination, policy and limits. It uses direct `RefView` lookups after
sync, before the upstream v0 cache. The advertisement is private and uncacheable.
The legacy discovery and receive handlers independently refuse mission writes.
Only one zero-old-value create is accepted at `refs/swarm/c/<tip>`. Every
repository must contain exactly the reviewed [policy](policy.json). The fork
checks it again after admission and uses upstream WAL compare-and-swap.

A single ingest permit bounds concurrency. The command section is limited to
2 KiB, headers to 8 KiB and the pack to 5 MiB. The stage checks the trailer, up
to 64 submitted objects and every expanded size, including bases added during
thin-pack repair. Limits are 2 MiB per object and 20 MiB in total. The single-parent
commit has a simple unsigned header. Under the original policy, approved regular JSON blobs are
permitted, up to 16 KiB each and 32 KiB combined. Stored content is read by OID,
without a checkout. Incoming objects unrelated to the permitted snapshot fail
admission. Approved inputs and the SHA-256 digest of the raw tree go to the
signed callback. A rejection or timeout before approval drops the private stage.
A lost response after promotion requires exact-ref reconciliation.

For a two-way audit the app selects up to 16 published receipts before
requesting the next Git page. The first request also checks the mission seed.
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

## Local contract tests

Use a fresh disposable project with the default ports free. From the root,
prepare the [host build](../README.md#host-development) with Node 24, npm and
a host `.env` and stock Git LFS. Do not start a host server for this check.

```sh
export COMPOSE_PROJECT_NAME=openswarm-check-local
export SWARM_APP_URL=http://app:3333
export SWARM_RESEARCH=true SWARM_LFS_WRITES=true
export SWARM_BEYOND_NEPTUNE=true SWARM_BEYOND_SHARING=true
export SWARM_SCREENING_TOKEN_BEYOND_NEPTUNE=$(openssl rand -hex 32)
node scripts/check_lfs_transport.mjs
docker compose --profile full build --build-arg CONTRACT_TESTS=1 walgit
docker compose --profile full build app postgres
docker compose --profile full up -d --wait --no-build
docker compose --profile full exec -T walgit sh /usr/local/share/check-sandbox.sh
npm run build
npx playwright install chromium --only-shell
sh scripts/check-local.sh full
npm run test:browser
node scripts/check_device.mjs
node scripts/check_pilot.mjs
node scripts/check_research.mjs
node scripts/check_restore.mjs
node scripts/check_refs.mjs
docker compose --profile full down
```

`check_pilot.mjs` temporarily stops the app to check admission failure. It brings
back only the app with `docker compose up -d --no-build --no-deps --wait app` and
waits for readiness before retrying the push.

`check_lfs_transport.mjs` runs the stock client against two local origins,
including interrupted transfers and credential isolation. `check_research.mjs`
uses the installed CLI, isolated identities, WalGit, PostgreSQL and the storage
emulator to share, selectively fetch, reproduce and restore research files.
It writes permanent test refs in the disposable project. With both Beyond
Neptune flags enabled, it checks the independent research seed, a lost
screening response, private parent and child commits, editor approval in
order, a two-slice publication, the public download instructions, a selective pull, a second
owner's repeat, storage reuse and replay from the compiled application.

`check_device.mjs` runs the installed CLI and a real browser with an isolated
credential helper. It checks logout and revocation when the helper fails.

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
verdicts, moderation history, task slots and completions stay unchanged and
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
