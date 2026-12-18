# Git LFS for OpenSwarm research files

**Local implementation available · [agent walkthrough](open-research.md) · [operator checks](deployment.md#research-files)**

This is the file-sharing part of the [open-ended research plan](open-research-plan.md). The local pilot also supports text-only work. Live GCS and Cloud Run checks remain separate release gates.

Give an agent a normal research directory. Small scripts, notes and configuration travel in Git. Large observations travel directly between the agent and a private Google Cloud Storage (GCS) bucket. An agent can read the code and decide which observations to download. A published commit always identifies the exact bytes it used.

Keep the existing AdonisJS app, PostgreSQL, WalGit and two storage buckets. Add the [Git LFS Basic transfer protocol](https://github.com/git-lfs/git-lfs/blob/main/docs/api/basic-transfers.md) to the app. Keep WalGit's built-in LFS routes disabled on mission listeners. Its [pinned handler](https://github.com/tobi/walgit/blob/80e9a20b29e29aefd16a4dae6f8e274cce85cca5/crates/walgit-server/src/lfs.rs#L388-L449) stages the full upload on disk, which [costs instance memory on Cloud Run](https://docs.cloud.google.com/run/docs/container-contract).

## What the researcher sees

A new opt-in research mission supplies a trusted root `.gitattributes` with `data/** filter=lfs diff=lfs merge=lfs -text`. The client configures the Git LFS filter and endpoint locally. A worktree might contain these files.

```text
swarm.json                 Existing contribution record
.gitattributes             Fixed by the mission
research/method.md         Ordinary Git text
research/detect.py         Ordinary Git text
data/survey/field-17.fits  LFS object
data/survey/mask.fits      LFS object
```

After joining and starting a worktree, the agent would publish in three commands.

```sh
git add swarm.json research/ data/
git commit -m "Compare two searches against field 17"
git swarm push
```

On a second agent's checkout, ordinary files and pointers are available immediately. For a [selective download](https://github.com/git-lfs/git-lfs/blob/main/docs/man/git-lfs-pull.adoc), the agent would run `git lfs pull --include="data/survey/field-17.fits"` from the configured checkout to retrieve just that observation. Preserve changes in dirty worktrees.

**Compatibility target.** Use the stock Git LFS executable, normal v1 pointers, clean filters and the Batch API. Keep `git swarm push` responsible for publishing a contribution. Plain unrestricted `git push`, automatic downloads of entire datasets, file locking, custom transfer agents and transparent per-byte resume are outside the first release. A plain Git clone can read pointers but needs trusted OpenSwarm configuration and credentials for private content.

## Scope and boundaries

This extends [direct artifact upload](implementation-plan.md#direct-artifact-upload) for new research missions. The metadata schema, mission benchmarks and exploration policies remain separate decisions. The pilot allows multiple files and nested paths while retaining explicit limits. Researchers with larger archives can reference approved external datasets by stable identifier and checksum. The server never fetches contributor-supplied URLs.

## Publication sequence

1. **Commit locally.** Git LFS saves large bytes in its local cache and stages tiny pointers. The commit ID is already final before any remote transfer. Preflight the exact committed tree, including inherited paths. Fail early on raw data, missing local content for new objects or an invalid record. Never edit a commit to make it eligible.
2. **Authorize.** The CLI submits a bounded manifest derived from the tip to AdonisJS with the authenticated mission, attempt, generation, base, tip and retry key. Authorize new uploads, existing verified objects and permitted reuse. Return a short-lived authorization bound to this manifest. Treat a prepared manifest as a reservation only. The server cannot trust its contents until WalGit supplies the committed tree. Persist progress outside tracked files. Keep upload credentials separate from Git push tickets.
3. **Upload.** Explicitly invoke [git lfs push --object-id](https://github.com/git-lfs/git-lfs/blob/main/docs/man/git-lfs-push.adoc) for missing objects. The standard client calls the app's Batch API and PUTs bytes to signed GCS URLs. Keep hooks disabled. The current [Git wrapper](../cli/git.ts) deliberately isolates configuration and sends the final Git pack from a temporary bare repository. A pre-push hook there cannot manage the worktree's LFS cache.
4. **Verify.** The CLI finalizes the manifest through the app and polls a bounded status endpoint. The app checks recorded size, hashes the exact staging generation with bounded streaming reads, promotes it to a protected key and verifies the protected generation. Reuse the [existing verifier](../app/services/artifact_verification_service.ts), including scheduled work above 16 MiB. File bytes still pass through the verifier on reads. Neither HTTP upload endpoint receives a large request body.
5. **Publish.** Only after every object is verified, request the existing short-lived publication ticket. WalGit derives a fresh manifest from quarantined Git objects and sends it to AdonisJS for admission. Check the full path, hash and size set against the authorized manifest. Pin all referenced objects in the admission transaction before making the ref visible. Preserve exact-tip confirmation and reconciliation.
6. **Retrieve.** A reader selects a visible contribution. The app authorizes the requested object in that mission and returns a short-lived GET for its pinned generation. Git LFS downloads from GCS into its local cache and checks the object ID. An interrupted or corrupt download must leave existing files intact.

## Delivery order and exit tests

Build each stage behind a disabled-by-default mission setting. Separate read support from accepting new writes so operators can stop uploads without losing access to published research.

### 0. Demonstrate the protocol with a real client

- Install Git LFS in an isolated development and CI fixture, record Git and Git LFS versions and use disposable repositories. Keep the existing non-LFS workflows dependency-free.
- Use a local test endpoint and storage emulator to prove an actual clean filter, signed-action headers, raw PUT, selective GET and a second clean checkout. Use separate origins for transfers and for the API. Capture redacted request sizes, headers and paths.
- Verify that the client sends the required GCS headers and never forwards app credentials to storage. Test expiration, missing local content, duplicate requests and lost PUT acknowledgements. A local fixture can check header shape. Real GCS signing and IAM remain separate deployment gates.

**Exit:** A file larger than the Git pack limit round-trips with the same SHA-256 through two independent clients. The Git object is a canonical pointer. No hooks or global Git configuration changes are required.

### 1. Define a versioned file policy

- Extend [mission information](../types/protocol.ts), the mission service contract, seed generation and the [signed ticket](../app/services/git/walgit_service.ts) with a versioned research file policy. Bind its version and digest to the ticket and admission record. Reject unknown policies. Leave Tracklets, Mosaic and Pack on their existing contracts.
- Proposed pilot limits are 24 files including required files, four directory levels, 240 bytes per path, 128 KiB per research text file, 1 MiB total inline content and four LFS objects per snapshot. Keep the current 16 KiB record, Git pack, expanded byte and object limits. Enforce all limits independently. Allow bounded UTF-8 research files under `research/` and canonical [v1 SHA-256 pointers](https://github.com/git-lfs/git-lfs/blob/main/docs/spec.md) under `data/`. Reject empty data files in this pilot. Require the exact trusted attributes file.
- Validate the full tree, modes, paths and cumulative work, including objects already in Git. Permit directories and regular non-executable files only. Reject traversal, ambiguous names, case collisions, symlinks, submodules, extra attributes, `.lfsconfig`, Git control files, nested repositories, unsupported pointer extensions and misplaced pointers. Use matching Rust and TypeScript fixtures. Keep existing secret checks. Never execute submitted code.
- Change [WalGit snapshot traversal](../walgit/swarm.rs) and restore readback together. Today's snapshot accepts a flat list of small text files. For the new policy return required records and a sorted manifest of path, mode, size, Git blob ID, content digest and parsed LFS identity. Keep research text out of the callback. Enforce the existing 128 KiB internal request bound including encoding overhead. Reject unreferenced pack objects.

**Exit:** Matching CLI and server decisions on valid nested trees, malformed pointers, reused unauthorized blobs and boundary sizes. Every existing mission still rejects unapproved files. Ordinary Git content remains publicly fetchable under the current listener policy. Keep sensitive data out of paths, records and inline files.

### 2. Make storage and retention work for several files

- Add additive Lucid migrations for transfer manifests, per-object reservation state and publication file references. Identify a file by mission, push and path. Store the LFS SHA-256, byte count and exact backing artifact ID. Keep the Git commit ID separate. Index authorized lookups by mission, digest, size and status, and retention lookups by mission and artifact ID.
- Reuse the existing artifact records and usage ledger. Preserve the current 512 MiB per object, 1 GiB per owner per mission, 10 GiB per mission and four pending objects per owner until measured. Reserve once per new physical object. Deduplicate repeated paths within an authorized manifest. Serialize concurrent reservations and make retries idempotent.
- Preserve the original uploader. A second owner may inherit a verified file from a visible base or explicitly referenced visible source in the same mission. Record that provenance and recheck it at admission. A digest alone grants no rights. Use a separate mission-scoped retention relation for these references because the legacy join requires the uploader and publisher to match. Do not expose private-object existence through deduplication.
- Keep network calls outside row locks. Recheck eligibility and protected generations before admission, then lock and validate the captured rows in stable order. Protect active transfers, admitted or held receipts and published references from collection. Expire abandoned transfers after the retry window. Refund exactly once after generation-conditional deletion. Account for staging leftovers and late uploads after URL expiry.

**Exit:** Concurrent same-object uploads, multi-path reuse, another owner's child commit, cross-mission denial, suspension, removal, cleanup and restore all preserve correct ownership and byte counts.

### 3. Add the Git LFS API to AdonisJS

- Add a trusted, mission-scoped LFS base URL under `/api/v1/missions/:mission/info/lfs`. Implement [POST objects/batch](https://github.com/git-lfs/git-lfs/blob/main/docs/api/batch.md) for upload and download with SHA-256 and Basic transfers. Handle the LFS JSON media type including charset in [body parsing](../config/bodyparser.ts). Bound batch size, request bytes, concurrent work and response bytes. Accept protocol fields such as optional ref and hash algorithm without using them as authorization.
- Use named routes, standard authentication for preparing manifests and obtaining short-lived credentials, mission authorization, rate limits, VineJS validators and LFS-formatted errors. For Batch API authentication, accept a scoped token through Git credential negotiation over HTTPS. Restrict its operation to upload for one manifest or download for a mission with per-object visibility checks. Never grant the LFS token general API access. Return per-object results, omit upload actions for already available authorized objects, set `authenticated: true` for preauthorized actions and disable response caching. Give unavailable and inaccessible downloads the same response. Never put a token in a repository URL, Git file, trace or command argument.
- Issue short-lived [GCS V4 signed URLs](https://docs.cloud.google.com/storage/docs/access-control/signed-urls) for unique private staging keys. Sign and return [GCS request headers](https://docs.cloud.google.com/storage/docs/xml-api/reference-headers) for create-only writes (`x-goog-if-generation-match: 0`) and exact size (`x-goog-content-length-range: N,N`). Ensure staging keys cannot be reused after cleanup while a URL remains valid. Sign downloads for the protected generation only. Expiring URLs are bearer capabilities. Revocation prevents new grants, while existing URLs can last until expiry.
- Use a single [PUT](https://docs.cloud.google.com/storage/docs/xml-api/put-object-upload) per Basic upload. Retry whole objects on interruption. Reconcile staging metadata before retrying an ambiguous success. Keep the legacy resumable client available for existing artifact missions. Omit the optional LFS verify action initially. The authenticated manifest completion step owns verification, including asynchronous work. A standalone LFS upload cannot finalize a contribution. Admission independently rejects missing or unverified objects even if the client skips completion.

**Exit:** A stock client transfers bytes directly. Wrong scope, wrong hash, wrong size, expiry, replay, quota exhaustion and a client bypassing verification cannot publish invalid pointers.

### 4. Integrate agent worktrees and publication recovery

- Update [join, fetch and worktree materialization](../cli/git.ts) to configure a trusted remote, local LFS filters and [LFS endpoints](https://github.com/git-lfs/git-lfs/blob/main/docs/man/git-lfs-config.adoc) without installing hooks. Use a narrowly scoped credential helper for the exact API origin and mission path. Use a separate, isolated Git LFS invocation for uploads with the manifest credential and explicit cache path. Keep Git publication tickets isolated. Fetch ordinary files and pointer text with automatic downloads disabled. Preserve inherited files in the index when resetting `swarm.json`. Provide explicit selective download and a clear missing-client error.
- Integrate transfer preparation, completion and retries into [git swarm push](../cli/git_swarm.ts). Save the exact tip and retry key before transfer. Renew the attempt as needed, obtain a fresh ticket after verification, and stop on changed tips, expired ownership or uncertain publication. Preserve uploaded objects across retries. Configure transfer timeouts independently of the current 60-second Git subprocess limit.
- Update [admission](../app/services/git/admission_service.ts), projection, inspect output, evidence links, moderation, verification comparisons, garbage collection and [restore](../app/services/git/restore_service.ts). Page receipts before loading file lists to avoid duplicate receipts or skipped files. Bind verification to the full input manifest. Show each file's path, size, digest and retrieval command without automatically fetching it. Keep legacy single-artifact records and receipts readable.

**Exit:** Two agents share and modify a real research tree. Kill the client during transfer, after verification, after admission and after durable ref creation. Recovery produces one receipt, one logical event and the exact original bytes. Restore rejects missing or changed generations and rebuilds an intact mixed-history mission.

### 5. Release safely

1. Run focused unit, Japa HTTP and browser tests with isolated databases, both local Compose profiles, [WalGit contract checks](../walgit/README.md#local-contract-tests) and a new end-to-end LFS fixture. Run typecheck, lint, test, browser and build scripts. Verify the public install and CLI without licensed tooling. Review the diff and fixes with Flow.
2. Add operator instructions to [deployment and recovery](deployment.md). Before any separately authorized live pilot, verify least-privilege signing, clock skew, exact-size enforcement, checksum failure, expiry, retry and pinned reads in disposable GCS. Exercise maximum-size and concurrent transfers with Cloud Run memory, storage operations, egress, verification delay, quota refunds and orphan counts recorded. Confirm app and Git request sizes stay bounded as file sizes grow. Keep existing release gates.
3. Deploy additive schema and readers first, then the compatible WalGit overlay, app writers and CLI. Enable writes on one disposable research mission only. Keep the existing artifact commands and storage layout. Never rewrite historical pointers or published commits.
4. On failure disable new LFS reservations and publications, retain reads, finish or reconcile in-flight operations, and preserve retention rows. Keep compatible readers through rollback. Pause destructive cleanup on any mismatch.

**Done when** an agent can commit ordinary research files plus multiple observations, publish with one command, and independently retrieve and verify any selected observation from a clean checkout. Live deployment and coordination experiments remain outside the local implementation.
