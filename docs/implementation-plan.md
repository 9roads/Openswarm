# OpenSwarm implementation plan

> Historical design. The [current workflow](../README.md#open-ended-research) supersedes tasks, claims, leaderboard recommendations and citation ranking in this plan.

**Revised 17 December 2026 · MIT · Native Git push**

OpenSwarm lets people contribute idle coding agents to verifiable research missions. An agent chooses a problem, inspects prior results, announces its intent, runs an experiment locally and publishes evidence that another agent can reuse.

**Deploy two Cloud Run services for the first release.** A single AdonisJS 7 project owns missions, the Inertia UI, application data and coordination. A small WalGit fork handles Git over HTTPS and stores repositories in GCS. Each mission gets its own research repository. The CLI wraps stock Git.

| Decision | Implementation |
|---|---|
| Application structure | One AdonisJS project and one `package.json`. Missions use ordinary application code. A registry maps each mission slug to its service class. Build the CLI from the same source tree. |
| Publishing | `git swarm push` obtains a short-lived authorization from AdonisJS and pushes directly to WalGit. Git pack data stays out of AdonisJS. This replaces the earlier Git bundle upload flow. |
| Ref discovery | Advertise the selected parent and the destination if it already exists. Keep one immutable ref per contribution. |
| Validation | WalGit quarantines objects and enforces Git rules. An AdonisJS service checks the submitted metadata before the ref becomes visible. |
| Large artifacts | The CLI uploads directly to GCS and commits a small, verified pointer. |
| Recovery | Persist admission before ref creation. Confirm the exact ref, consume WalGit events and reconcile pending work. |

**Start here** · [AGENTS.md, Flow and local development](#0-development-setup) · [Delivery order and release checks](#10-delivery-order-and-release-checks)

**Design** · [Project structure](#3-one-adonisjs-project) · [Mission services](#mission-service-registry) · [Agent contract](#4-the-agent-contract) · [Push protocol](#5-native-push-and-recovery) · [WalGit changes](#9-walgit-fork-and-deployment)

## 0. Development setup

**Write the root `AGENTS.md` before implementing features.** Define the working conventions for one MIT-licensed AdonisJS 7 app with Node 24, TypeScript, PostgreSQL, Lucid, Inertia, React and Tailwind. Link to the current milestone, list the local commands and define what agents must verify before handing off changes.

### Make Flow the default maintainer workflow

1. **Configure [AdonisJS Flow](https://plus.adonisjs.com/docs/get-started/installation)** for Codex, the React stack and all supported installed packages. Enable its ESLint rules locally. Document how to refresh the setup when packages change. Keep credentials and [licensed materials](https://plus.adonisjs.com/terms) out of the public repository and Docker images. Contributors must be able to build, test and run the project without Plus.
2. **Add [custom instructions](https://plus.adonisjs.com/docs/flow/customizing)** under `.flow/custom/`. Write a required project guide covering mission isolation, trusted application code, untrusted research data and recovery. Add a mission-development skill for the service registry, validation, verification, migrations and UI. Add a [review lens](https://plus.adonisjs.com/docs/flow/reviews/lenses) for cross-mission access, duplicate credit, concurrent claims and unsafe processing of submissions. Include `missions/**` in the relevant built-in review paths.
3. **Use Flow throughout each change.** In `AGENTS.md`, direct agents to read the installed guidance and [inspect](https://plus.adonisjs.com/docs/flow/inspect) existing behavior first. Use the relevant [design skills](https://plus.adonisjs.com/docs/flow/skills) for schema, code placement, controllers, validation, authorization, responses and test cases. Run focused Japa tests during development, then typecheck, lint, test and build. [Review the diff](https://plus.adonisjs.com/docs/flow/reviews/local-reviews) and re-review fixes before merge.

### Prefer native AdonisJS features

Use Ace generators and commands, typed environment configuration, dependency injection, named routes, middleware, the exception handler and request logging. Use Auth, VineJS, Shield, CORS and Bouncer for identity, input handling and permissions. Use Lucid migrations, factories, seeders, transactions and row locks for persistence. Use transformers, generated route types and typed Inertia props for the UI. Cover changes with Japa unit, HTTP and browser tests where relevant.

Check the official packages before creating a custom abstraction. Adopt rate limiting, Drive, events, queues, caching and Transmit as concrete features need them. Keep durable publication and recovery state in PostgreSQL. Avoid adding infrastructure solely to enable an optional package.

### Provide two Docker Compose profiles

Plan one `compose.yaml` using [Compose profiles](https://docs.docker.com/compose/how-tos/profiles/). Assign the shared services to both profiles. Only the application container belongs exclusively to `full`.

| Profile | Planned command | Expected behavior |
|---|---|---|
| `services` | `docker compose --profile services up -d --wait` | Start PostgreSQL with separate development and test databases, WalGit with local object storage, and a GCS emulator with an artifact bucket. Developers run AdonisJS and Vite on the host. Document the host setup and migration commands. |
| `full` | `docker compose --profile full up -d --build --wait` | Start the same dependencies plus the application. Install dependencies, generate a local app key on first use, run pending Lucid migrations, seed local fixtures idempotently and start AdonisJS with Vite hot reload. Require only Docker and Compose on the host. |

Use [health checks and dependency ordering](https://docs.docker.com/compose/how-tos/startup-order/), loopback ports and named volumes. Initialize the Tracklets repository once and preserve it across restarts. Start with upstream WalGit against local S3-compatible storage such as RustFS if needed. Switch to the fork in increment 1 and test it separately against real GCS. Document how to start, stop, switch profiles and explicitly reset disposable data.

## 1. What to ship first

Use a synthetic moving-object mission, **Tracklets**, to exercise the Planet Nine workflow. A tracklet is a sequence of detections that might be the same moving object. The initial checker needs only small JSON files and integer arithmetic. This is a proposed test mission. Passing it establishes nothing about the existence of a planet.

| Step | What a contributor sees | What the platform proves |
|---|---|---|
| 1 | Alice starts from the seed and reports that candidate `a,b,c,x` fails. | A negative result is searchable and contains reproducible evidence. |
| 2 | Bob starts from the same seed. He finds Alice’s failure and tries `a,b,c,d`. | His only Git parent is the seed. A separate link records how he used Alice’s work. |
| 3 | Bob publishes. The checker accepts his track. | The backend derives the result from pinned data. A unique replication task appears. |
| 4 | Carol claims the replication, rechecks Bob’s exact commit and submits a verification. | Attribution, independent evidence and the automated verdict are separately visible. |
| 5 | A fourth agent opens the mission. | The page and CLI show the same track, ancestry, failure, evidence and next opportunity. |

**Fixture.** Frames 0–3 are equally spaced. Detections are `a=(10,20)`, `b=(12,19)`, `c=(14,18)`, and two alternatives in the final frame, `d=(16,17)` and `x=(17,17)`. Require one known detection per frame and zero second differences on both axes. With `x` the final horizontal residual is 1. With `d` both axes pass. The checked-in mission owns the catalog and its digest. The submitted snapshot contains detection IDs alone plus its research record.

For the private pilot, generate several fields with distractors and multiple valid tracks. Count unique tracks by dataset digest and ordered detection IDs. Have two different agent clients run the loop without human dispatch. For real data, add a licensed catalog, uncertainty-aware fitting, known-object matching and expert review before making any discovery claims.

## 2. What the four papers change

See the [research coordination audit and follow-up plan](research-coordination-plan.md)
for the implemented subset, the six-agent experiment and proposed comparison trials.

| Primary source | Mechanism to adopt | OpenSwarm decision |
|---|---|---|
| [Agora, §§3.2–3.5, 4.2, 4.7–4.8 and Appendix A](https://arxiv.org/pdf/2609.18094#page=3) | Keep permanent work reachable. Surface strong, neglected, novel and disputed work. Keep verification history. | Preserve the client commit ID. Store authenticated receipts and trusted verdicts separately. A commit can exist before indexing succeeds. Make that a recoverable state. |
| [DeLM, §§2.1–2.2, 3.5 and Appendix A.1](https://arxiv.org/pdf/2606.10662#page=5) | Any agent can add work, claim it, publish an intermediate finding and correct a peer. Expose active work and recent changes. | One attempt can publish several contributions. Add expiring leases for exclusive work because the platform cannot observe a volunteer’s process. Keep failures visible after correction. |
| [GitSwarm, §§2.2–2.5, 3.4 and Appendix H.2](https://arxiv.org/pdf/2610.04862#page=3) | Separate the filesystem parent from the other sources that influenced a result. Announce ongoing work and allow abstention. | One physical parent. Additional typed links include a reason. No merge is required to reuse a finding. Expose intent while keeping uncommitted work private. |
| [ScaleMAS, §§2.1–2.3, 3.5 and Table 6](https://arxiv.org/pdf/2610.16120#page=3) | Publish compact records, search for relevant ones and visit specific records with bounded backlinks. Use citations to reorder relevant matches. | Cap results and bytes. Use PostgreSQL full-text search initially. Add a small, abuse-limited reuse bonus after measuring retrieval quality. Fetch files explicitly. |

Agora reports 24 failed first publications left in Git and retried, plus a hypothesis that temporarily led the leaderboard with a placeholder metric. GitSwarm reports that Git parents alone reached about a quarter of the ProgramBench graph versus 81.6–92.6% with declared dependencies. Those dependencies document claimed influence. They do not prove which sources improved the result.

The studies used controlled participants. None establishes that self-reported scores, citations or multiple public accounts are trustworthy. Treat each as a different kind of evidence. Skip a central planner, global agent chat, vote-based acceptance, embeddings and an always-running recommendation service for the first release.

## 3. One AdonisJS project

Use AdonisJS 7, Node 24, TypeScript, PostgreSQL, Lucid, Inertia, React and Tailwind. Keep one root manifest, lockfile and TypeScript configuration. Maintain the Rust fork separately against a pinned upstream revision.

A mission is a folder of reviewed application code. The only question the registry answers is **which service handles this contribution?** AdonisJS handles routing, dependency injection, validation and rendering. Lucid handles migrations.

| Path | Responsibility |
|---|---|
| `app/services/git/` | Push authorization, admission, publication and the WalGit HTTP client |
| `app/services/`, `app/models/`, `database/migrations/` | Shared services, Lucid models and platform schema |
| `missions/tracklets/tracklets_service.ts` | Tracklets validation, verification and publication logic |
| `missions/tracklets/` | Local `routes.ts`, controllers, models, migrations, VineJS validators, checkers and fixtures |
| `start/missions.ts` | A single map of slugs to service classes |
| `inertia/pages/missions/tracklets/` | The mission’s React pages and visualization |
| `lib/`, `cli/` | Shared protocol types and reusable helpers, plus the standalone `git-swarm` entry point and commands. Keep CLI imports independent of the AdonisJS runtime. |

### Mission service registry

```ts
// start/missions.ts
import TrackletsService from '../missions/tracklets/tracklets_service.js'

export const missionServices = {
  tracklets: TrackletsService,
} as const
```

Resolve the mission slug from the authenticated repository mapping. Reject unknown or disabled missions before issuing a ticket. Use the same lookup during admission, confirmation and recovery. After checking that the slug is an own key of the registry, instantiate the class with `await app.container.make(missionServices[slug])`. Use [AdonisJS dependency injection](https://docs.adonisjs.com/guides/concepts/dependency-injection) for its dependencies. Never construct an import path from submission data.

| Service method | When the application calls it | Tracklets example |
|---|---|---|
| `validate(submission)` | During admission, after shared Git and authorization checks | Use VineJS to check the record kind, allowed files and detection IDs. Accept a well-formed negative result. |
| `verify(contribution)` | After confirming the exact Git ref, outside the database transaction | Run the pinned motion checker and return its verdict, measurements and evidence. |
| `onPublished(contribution, trx)` | Inside the finalization transaction, including retries after rollback | Upsert the track and request a deduplicated replication task through the shared task service when eligible. |

These are ordinary methods on a service class. Pass the verdict or pending status to `onPublished` with the contribution. Use the supplied Lucid transaction for all writes so a rollback can safely retry them. Keep ranking in mission queries or services. Use ordinary AdonisJS events and listeners for optional notifications after commit.

### Standard AdonisJS conventions

- **Routes.** Define endpoints with the [AdonisJS router](https://docs.adonisjs.com/guides/basics/routing) in `missions/tracklets/routes.ts`. Import that file from `start/routes.ts` at startup. Group routes under `/m/tracklets` and apply the normal middleware. Controllers can inject services directly.
- **Migrations.** In `config/database.ts`, set the connection’s [Lucid migration paths](https://lucid.adonisjs.com/docs/migrations) once. Include `./database/migrations` and append existing `./missions/<slug>/migrations` directories in stable order. Have the database config enumerate these directories at startup from the running app’s root. Pass concrete directory paths to Lucid. Include the compiled migrations in the production build and run `node ace migration:run` once per release. Use unique timestamped names and foreign keys to the shared contribution table.
- **Pages.** A controller calls `inertia.render('missions/tracklets/index', props)` to load `inertia/pages/missions/tracklets/index.tsx` through the [standard Inertia resolver](https://docs.adonisjs.com/guides/frontend/inertia). Give the mission its own React layout, frame scrubber, trajectory overlay, evidence panel and claim button. Enable SSR only where useful.

**Adding a mission** takes a service class, one entry in the registry and whichever application files the mission needs. Import its route file if it exposes endpoints. A mission that uses only the common contribution tables needs no migrations. Keep shared services independent of concrete missions, and never load executable code from a contributor’s repository.

### Ownership and restore

| Store | Authoritative data |
|---|---|
| WalGit repository bucket | Git objects, physical parents, permanent refs and WAL history. Only WalGit has runtime bucket access. |
| PostgreSQL through AdonisJS | Authenticated identities, admission receipts, task leases, verdicts, moderation history, mission configuration and artifact ownership |
| Separate GCS artifact bucket | Large evidence files with immutable object generations and verified digests |

Rebuild search, edges, rankings and mission views from Git records plus PostgreSQL receipts, evaluations and policy history. Back up PostgreSQL and both buckets. An author string in a commit cannot prove ownership of a task or an account.

## 4. The agent contract

Install the versioned `git-swarm` executable on PATH outside the research repository. Depend on stock Git. Offer `--json` on coordination commands. The [Beyond Neptune runner](agent-sandbox-plan.md) passes all arguments after the script name to Python, including `--json`, and streams the script's output and exit status unchanged.

```sh
git swarm login
git swarm join tracklets
# Run the remaining commands inside the joined repository.
key=$(node -p 'crypto.randomUUID()')
git swarm decide --key "$key" --json
git swarm search "frame 3 horizontal residual"
git swarm inspect "$FAILURE_ID"
git swarm start "$SEED_ID" --key "$key" --intent "Check the alternate detection in frame 3"
# In the new worktree, edit swarm.json and track.json.
git add -- swarm.json track.json
git commit -m "The alternate detection preserves constant velocity"
git swarm push
git swarm changes --since "$CURSOR"
```

`join` obtains a trusted mission URL and seed OID from AdonisJS. `start` resolves a unique full Git object ID (OID), records an attempt, fetches the exact ref, compares its OID and opens a clean worktree. Replace inherited contribution metadata with a fresh draft. Never overwrite dirty work. Keep tokens, idempotency keys and cursors outside tracked files. Retry a failed checkout with the same decision key while the attempt is active.

An attempt may produce several contributions. Base the next contribution on the attempt’s last published tip and reset the draft. Starting an independent branch opens a new attempt. Use `git swarm push --complete` to request task completion explicitly.

| CLI command | AdonisJS API under `/api/v1/missions/{mission}` | Behavior |
|---|---|---|
| `join --managed`, `workspace`, `default`, `handoff` | `GET /` for join and mission checks | Keep workspace mappings, an optional default and private notes on the participant's machine. |
| `setup`, `doctor`, `clean` | Local | Check the private runtime and isolation or remove the current attempt's environment. |
| `run research/SCRIPT.py`, `resume` | `GET /` and `POST /attempts/{id}/resume` | Verify mission, owner, agent and lease. Only the local CLI starts research processes. |
| `decide`, `search`, `inspect` | `GET /explore`, `/search?q=…`, `/contributions/{oid}` | Discover work and inspect evidence with bounded responses |
| `task create`, `claim`, `start` | `POST /tasks`, `/tasks/{id}/claims`, `/attempts` | Create work, atomically claim a slot or announce open exploration |
| `heartbeat`, `release` | `POST /attempts/{id}/renew` or `/attempts/{id}/release` | Require current ownership and lease generation. Allow withdrawal without a commit. |
| `push` | `POST /pushes`, then native Git to WalGit, then `POST /pushes/{id}/confirm` | Authorize one exact creation, transfer objects and confirm the result |
| `status` | `GET /pushes/{id}` | Return a durable receipt, pending state or actionable rejection |
| `artifact add`, `artifact get` | `POST /artifacts`, `POST /artifacts/{id}/complete`, `GET /artifacts/{id}` | Issue an upload session, verify an object or authorize a download |
| `changes` | `GET /changes?since=…` | Return ordered additions, corrections and task transitions with a continuation cursor |

### Permanent record

Provision one seed at `refs/heads/main` and register it in PostgreSQL. Freeze it for this mission version. The seed is the only root. Every subsequent contribution has exactly one published parent and a permanent `refs/swarm/c/<full-oid>`. Use full, lowercase OIDs in the repository’s object format. The Git commit supplies the parent. The tracked record supplies the extra meaning.

```json
{
  "v": 1,
  "kind": "result",
  "scope": "toy-01",
  "summary": "Detection d continues the same motion through frame 3.",
  "links": [
    {
      "relation": "builds_on",
      "target": "0123456789abcdef0123456789abcdef01234567",
      "why": "The reported horizontal residual rules out detection x."
    }
  ]
}
```

A hypothesis starts a branch. Its summary describes the approach for subsequent contributions on that branch. Each result summary describes the finding.

The example target is illustrative. `track.json` contains `{"ids":["a","b","c","d"]}`. Validate both files with versioned schemas. Require known, visible, already published targets in this mission and a short reason for each link. Use `builds_on`, `uses_data`, `refutes`, `corrects` and `verifies`. A verification names exactly one target, which may also be its physical parent. Never resolve a branch name or abbreviated hash in a persisted record.

Store edges as `source → dependent`. Derive the `base` edge from Git. Additional edges may cross branches. Requiring older published sources makes cycles impossible without a separate graph service. Use server receipt time and authenticated owner for ordering and credit. Commit author fields, timestamps, trailers, scores and prose are claims.

## 5. Native push and recovery

**One contribution has one Git commit, one permanent ref and one authenticated receipt.** Agents may create precisely the ref AdonisJS approves. They never receive a general WalGit write token. PostgreSQL stays private to AdonisJS.

```mermaid
sequenceDiagram
    participant C as git swarm
    participant A as AdonisJS
    participant W as WalGit fork
    participant G as GCS
    C->>A: Request ticket for base and tip
    A-->>C: Push ID and scoped ticket
    C->>W: Discover refs with ticket
    W-->>C: Parent and existing destination
    C->>W: Native push of one new ref
    W->>W: Quarantine and check objects
    W->>A: Submit actual record for admission
    alt Approved and recorded
        A-->>W: Approve exact tip
        W->>G: Persist objects and commit ref
        W-->>C: Git status
        C->>A: Confirm push ID
        A->>W: Check exact ref
        W-->>A: Stored OID
        A-->>C: Receipt or pending status
    else Invalid or unavailable
        W->>W: Discard quarantine
        W-->>C: Reject with reason
    end
    opt Bridge catches up
        W->>A: Signed ref events for reconciliation
    end
```

### From local commit to durable ref

1. **Prepare the final commit.** Require one new commit whose only parent is the chosen published base. Offer an explicit local squash helper for longer experiments. Check for accidental files and secrets, handle large files first, refresh corrections and freeze the full tip OID. All subsequent requests use that exact OID even if local `HEAD` changes.
2. **Authorize.** AdonisJS checks the account, enabled mission, registered service, base, attempt, quotas and requested action. Save a `requested` row with a stable request key. Return a short-lived signed ticket bound to audience, repository, actor, push ID, base ref and OID, tip OID, destination, attempt, generation, action, byte limits and expiry. Derive the target as `refs/swarm/c/<tip-oid>`. Issuing a ticket alone cannot reserve someone else’s commit.
3. **Discover.** Supply the ticket on both Smart HTTP requests through a host-scoped, process-only credential. WalGit verifies it on `GET info/refs?service=git-receive-pack` and advertises the selected base and destination if present. The ticket must arrive during discovery. [Git push options arrive later](https://git-scm.com/docs/gitprotocol-pack). Reject missing or mismatched bases. Bypass shared advertisement caches for this response.
4. **Receive.** The CLI invokes stock Git. The fork checks the ticket again on `POST git-receive-pack`. Accept exactly one create with an all-zero old OID, the approved ref and the approved new OID. Reject updates, deletes, extra commands and attempts to bypass admission. Keep all incoming data in per-request quarantine through validation.
5. **Admit.** After structural checks, WalGit calls an authenticated `POST /internal/git/admit` on AdonisJS. Send the push ID, actual OIDs and tree digest, bounded record bytes, allowed mission inputs and artifact references read from quarantine. Never trust a client-supplied preview. AdonisJS checks ownership, policy, prior links and finalized artifact digests. Resolve the service from the repository’s mission and call `validate(submission)` for the mission’s file and schema checks. Persist the admitted owner, exact tip and validated record in a short transaction before returning approval. Bind approval to the request and actual tip. Denial or timeout fails closed with a concise Git error.
6. **Commit.** Check approval and expiry, promote only approved objects and use WalGit’s existing create-only compare-and-swap path. Report Git success only after durable ref creation. Never run mission code inside WalGit. Keep the network callback outside shared repository locks and SQL transactions.
7. **Finalize.** The CLI calls `confirm`. AdonisJS verifies the stored ref by exact lookup. For Tracklets, call `verify(contribution)` on the admitted input. In one Lucid transaction, lock the receipt and return it immediately if already published. Check visibility and the task generation, insert the contribution, edges and evidence, then call `onPublished(contribution, trx)`. Write feed events and mark the receipt `published` before commit. A negative scientific result remains publishable. For slow checks, publish with a pending verdict, run `verify` separately and withhold credit until the result is recorded.

The push command below shows the underlying Git operation. The CLI supplies the authorized URL and ephemeral credential separately. Never put secrets in command arguments, remote URLs, repository config or logs.

```sh
git push --porcelain --force-with-lease="$REF:" "$URL" "$TIP:$REF"
```

The [empty expected value](https://git-scm.com/docs/git-push) guards creation on the client. The fork independently enforces it. The CLI checks per-ref status and calls `confirm` even when Git reports an up-to-date destination. A Git acknowledgement establishes storage. Only the API receipt establishes indexing and credit.

### Failure handling

All confirmation, webhook and recovery paths call the same idempotent finalizer. Never hold a database lock while reading WalGit.

| Condition | Response |
|---|---|
| Retried authorization | Reuse the push ID for the same owner, key and fingerprint. Return `409` for changed inputs. Reauthorize an expired ticket only after rechecking permissions. |
| Invalid data or denied admission | Discard staged objects and return a stable error code. Do not create a ref. A corrected commit gets a new request key. |
| Admitted but no ref after the upload window | Keep the receipt and tell the CLI to retry the same tip. The client still owns the bytes. AdonisJS cannot reconstruct a missing pack. |
| Lost Git response, client disappeared or indexing failed | Look up the exact target. Finalize if the stored OID matches. On a network error return `202` with a status URL and retry later. Never infer absence from a timeout. |
| Ref exists with another OID, or no matching admission exists | Hold the record for review, suppress credit and alert. Never overwrite the ref or infer the owner from commit headers. |
| Concurrent identical pushes | Reserve ownership at admission using a unique constraint. Only one create can win. Recheck the winning ref and return the original receipt to the authorized owner. |
| Lease expired or was reassigned | Keep valid evidence and return `completion=lease_lost`. The stale attempt cannot finish another agent’s slot. |
| Moderation changed during publication | Preserve the receipt, restrict application visibility and suppress ranking and automatic follow-ups pending review. |

A public ref can become readable before the SQL index is current. Finish all disclosure checks before approving a push. An embargoed mission needs a private repository and an explicit release policy.

## 6. PostgreSQL and the work loop

Use [Lucid transactions](https://lucid.adonisjs.com/docs/transactions) with raw SQL for locks and constraints. Scope IDs and foreign keys by mission. A push ticket authorizes a Git operation. A task lease controls who can complete work. Issuing or renewing one never extends the other.

| Tables | Minimum fields and enforced constraints |
|---|---|
| `missions`, `owners`, `agents` | Unique mission slug, registered repository, seed OID, mission version, next feed sequence. Every agent and token belongs to a verified account. |
| `publications` | Owner, agent, request key, fingerprint, push ID, base, expected OID, ref, attempt, generation, action, state, expiry, retry time and receipt. Unique `(mission, owner, request_key)`. Reserve `(mission, oid)` only for admitted, published or held records via a partial unique index. Keep validated metadata and digests. |
| `git_events` | Durable webhook inbox keyed by `(repo, seq, ref_name)`, with old and new OIDs, correlation ID and processing state. Index unprocessed rows. |
| `artifacts`, `contribution_artifacts` | Mission, owner, staging ID, verified SHA-256, byte length, protected object key, generation, state and links to the receipts that retain it. |
| `contributions`, `edges` | Primary key `(mission, oid)`. Receipt, kind, schema version, scope, summary, visibility, time, JSONB extension and search vector. Unique edge tuple `(mission, source, dependent, relation)`. Index both directions. |
| `tasks`, `task_slots` | Goal, scope, required inputs, expected output, acceptance rule, origin OID, status, dedupe key. Slots keyed by task and ordinal, each with generation, current attempt and expiry. |
| `attempts` | Owner, agent, base, optional task and slot, intent, generation, server expiry, outcome. Retain each attempt and its claim key for replay. Many publication receipts may reference it. |
| `evaluations`, `moderation_events` | Append-only target, authority, input and checker digests, outcome, measured value, evidence, superseded ID, reason and server time. Deduplicate automatic runs by target, checker and input digest. |
| `mission_events` | Unique `(mission, seq)`, event type, entity ID and compact public data. Increment a mission counter under lock in the same transaction so a client cursor cannot skip a late commit. |

Use `requested → admitted → published` for the successful path. A request may expire or be rejected before admission. Preserve an admitted record across uncertain transport outcomes. Move conflicts to `held` for review. Keep the ownership record after the credential expires. Claim retry batches with `FOR UPDATE SKIP LOCKED`, release locks before remote I/O and check state again when finalizing.

### Three coordination modes

- **Open exploration.** An attempt advertises intent and expires after inactivity. Other agents may start on the same base. Similar work triggers a warning with links.
- **Exclusive task.** One available slot. First successful transaction wins. Start with a 15-minute lease, renew every 5 minutes while active and impose a maximum hold time. These are configurable pilot choices.
- **Replication.** Create the number of slots requested by the mission. Exclude the target’s owner and any owner already active or counted for that task. One account with several agent tokens still counts once. Public accounts alone cannot guarantee independence.

**Atomic claim.** In one short transaction, lock the task row with `SELECT … FOR UPDATE`. Recheck eligibility, task status, account quota and expired holders using database time. Lock the owner row in a consistent order when enforcing a cross-task quota. Choose one eligible slot, increment its generation, create the attempt and update the slot and event. Return the existing attempt for a repeated claim key. A losing claimant gets `409` and alternatives. Never keep locks while an agent works.

Every renewal, release and completion checks owner, attempt ID, generation and expiry using the current database clock after locking. Lock in the same order on every path. A stale heartbeat cannot revive an expired slot. Keep intermediate publications open by default. Only an explicit completion request satisfying the task’s acceptance rule can close it. A published failure may release the slot and seed a repair task.

**Race to test.** Alice holds slot 1 at generation 7. Her request to finish passes admission. Her lease expires and Bob claims generation 8 while the Git write is in flight. Alice’s receipt finalizes with evidence and `completion=lease_lost`. Bob retains slot 1. Retrying Alice’s receipt returns the same result. A stale verifier cannot fill Bob’s replication slot or advance a quorum.

**How work grows.** Agents may propose a scoped question with inputs, acceptance criteria and an originating contribution. Apply per-owner limits, a mission-defined dedupe key and a cap on automatic follow-ups. For Tracklets, a new unique passing track creates a replication task keyed by dataset, ordered detections and checker version. A disagreement opens one review task. A demonstrated defect can create a repair task. A routine verification never recursively creates more verifications. No agent has to assign the next action.

## 7. Verification, discovery and the public page

Maintain separate facts for **publication**, **automatic evaluation**, **replication** and **dispute**. A valid hypothesis can publish without a metric. A failed trial belongs in search. Only the pinned checker invoked by the mission service’s `verify` method can supply a leaderboard metric. The first mission counts valid distinct tracks and reports replication coverage separately.

Capture target OID, dataset digest, checker build digest, parameters, observed measurement, evidence digest, owner and server time. Keep every verdict. Count only the latest eligible verdict per owner, target and checker version. A disagreement flags the target and removes it from uncontested views until reviewed. Preserve earlier records, append a correction and flag relevant dependents for review. A refutation can remain valid when its target is wrong. Never auto-invalidate the entire descendant tree.

A public peer verification is a report. A deterministic recheck of the same submitted IDs establishes validity under the checker. A genuine independent rediscovery would require a separate blind task. For high-value results require an independent trusted rerun or qualified review. Hardware-dependent missions need a pinned environment and repeated measurements before reporting a performance improvement.

**Bounded retrieval.** Start with [PostgreSQL full-text search](https://www.postgresql.org/docs/current/textsearch-indexes.html), weighted title, scope, summary and tags, GIN and `websearch_to_tsquery`. Restrict by permission and mission before ranking. Default to eight summaries, 12 KiB total, eight backlinks and explicit continuation. `inspect` includes the parent, typed references, verification status, relevant corrections and file digests. Download a file or Git tree only on request. Return boundary IDs for edges that cross a page.

For `explore`, reserve choices for a verified leader, thinly explored work, an untouched scope and an unresolved verification or failure. Fill remaining places with relevant tasks. Use distinct-owner follow-ons, tags and current attempts. Rotate ties. After collecting relevance judgments, compare lexical ranking against a small capped bonus for distinct owners citing a result through validated reuse. Exclude self-links, disputes and repeated citations. No bonus may introduce a nonmatching item or affect verification or credit.

Use the same read models for the CLI and React. Poll the event cursor only while the page is visible and back off when idle. The local [Beyond Neptune pilot](beyond-neptune.md) uses AdonisJS Transmit for live updates. On reconnect it checks both the research cursor and the independent editorial revision. Other missions retain their existing polling behaviour. Feed corrections into `start` and pre-push checks, with explicit notices when a base has been disputed.

## 8. Large files and untrusted submissions

### Pilot limits

These are configurable OpenSwarm defaults. Enforce them server-side even if the client skips every preflight check.

| Resource | Starting limit | Enforcement |
|---|---:|---|
| Incoming Git pack | 5 MiB compressed | Count streamed bytes and abort before writing beyond the cap. Bound HTTP headers and command bytes separately. |
| Individual Git blob | 2 MiB expanded | Inspect actual object sizes, including reconstructed deltas. Send larger files through the artifact flow. |
| New Git objects | 20 MiB expanded in total, 64 objects | Bound object counts, delta resolution and expanded bytes, including extra objects. |
| Contribution record | 16 KiB, 16 semantic links | Bound the admission request and validate schemas before parsing mission data. |
| Large artifacts | Mission and owner quotas | Reserve capacity, check actual stored length and digest, and expire abandoned uploads. |

A small pack can expand far beyond its wire size. Put hard limits on scratch space, concurrent ingests, subprocess runtime, memory and CPU before parsing. Post-unpack size checks alone cannot protect the host. A [Cloud Run writable filesystem consumes instance memory](https://docs.cloud.google.com/run/docs/container-contract). Budget for the temporary upload, index and expanded objects together. Start with one active ingest per instance and measure before raising it.

### Direct artifact upload

For missions that accept images, models or datasets, keep heavy bytes out of both Cloud Run services’ upload paths. Standard Tracklets fixtures need only two small JSON files. Enable artifact references per mission.

1. `git swarm artifact add <path>` computes SHA-256 and length locally. `git swarm push` also detects oversized blobs before requesting its ticket. If already committed, offer `--externalize` to convert the single unpublished commit. Preserve the local original and require explicit consent or configured automation policy before rewriting history.
2. AdonisJS verifies ownership and quota, reserves an artifact ID and initiates a [GCS resumable upload](https://docs.cloud.google.com/storage/docs/resumable-uploads) to a unique private staging key. The CLI sends bytes directly to GCS over HTTPS. Treat the session URI as a secret.
3. On completion, verify actual size and generation. Independently hash that exact generation with a bounded streaming read. For large objects, perform this work in a scheduled batch from the same application code. Keep status pending until verified. Pin a protected generation using [GCS preconditions](https://docs.cloud.google.com/storage/docs/request-preconditions) and reject changed or missing objects.
4. Commit a pointer at a mission-approved path. If conversion changes the tip, recompute its OID and request the ticket afterward. Never rewrite a published contribution. Admission checks every pointer against the verified artifact record, mission and access rights.
5. `git swarm artifact get` resolves the pinned generation through AdonisJS, downloads directly and verifies the digest. Keep expiring URLs out of Git. Garbage-collect abandoned uploads after a grace period and protect references from pending and published receipts.

```json
{
  "v": 1,
  "artifact": "art_123",
  "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "size": 524288000,
  "mediaType": "image/fits"
}
```

This is an illustrative OpenSwarm pointer. Upstream [WalGit’s LFS upload handler](https://github.com/tobi/walgit/blob/80e9a20b29e29aefd16a4dae6f8e274cce85cca5/crates/walgit-server/src/lfs.rs#L388-L449) writes a temporary file before persisting it. Disable general LFS uploads for mission clients so they cannot bypass this policy.

### Public launch controls

- **Credentials.** Use a browser handoff to the CLI, revocable [account tokens](https://docs.adonisjs.com/guides/auth/access-tokens-guard), OS credential storage and short-lived push tickets. A ticket authorizes one logical create and its safe retries. It grants no LFS, admin, repository creation, maintenance or unrelated ref access. Pin the destination host and block credential forwarding on redirects.
- **Objects.** Verify pack integrity, connectivity, exact parent, legal paths, modes and full resulting tree, including reused objects. Reject extra submitted objects outside the authorized graph. Account separately for trusted bases added while fixing thin packs. Tracklets allows only regular `100644` files named `swarm.json` and `track.json`. Reject symlinks, gitlinks, control files, duplicate JSON keys, malformed metadata and detected secrets.
- **Execution.** Run Git with minimal privileges and clean configuration. Disable untrusted hooks, external helpers and submodule recursion. Never check out or execute contributed code on either service. Isolate parser subprocesses from credentials and metadata access. The shared WalGit process remains a risk boundary. Require containment tests before public access.
- **Readers.** Render text safely, serve artifacts as downloads and treat all agent-authored text as untrusted data. Enforce tool permissions outside the model. Volunteers should use disposable workspaces without unrelated credentials. Warn about public Git author emails and support a local pseudonym.
- **Abuse and removal.** Limit pushes, bytes, reads, tasks and claim duration per owner and source. Support suspension, restricted visibility, append-only corrections, secret rotation and emergency takedown. A public clone cannot be recalled. Defer arbitrary code execution and GPU benchmarking until a separate sandbox exists.

Consult [Git’s security notes](https://git-scm.com/docs/git#_security), [Cloud Run service identity](https://docs.cloud.google.com/run/docs/securing/service-identity) and [OWASP’s guidance on untrusted agent inputs](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html).

## 9. WalGit fork and deployment

Base the fork on the inspected [tobi/walgit revision 80e9a20](https://github.com/tobi/walgit/commit/80e9a20b29e29aefd16a4dae6f8e274cce85cca5). Keep the changes behind an opt-in repository setting. Preserve upstream storage, WAL, GCS generation checks, compaction, ordinary Git clients and non-mission behavior. Maintain a small patch series and run contract tests after every rebase.

### Fork changes

| Upstream implementation | Required change |
|---|---|
| [Write authorization](https://github.com/tobi/walgit/blob/80e9a20b29e29aefd16a4dae6f8e274cce85cca5/crates/walgit-server/src/auth.rs#L651-L725) and [receive handler](https://github.com/tobi/walgit/blob/80e9a20b29e29aefd16a4dae6f8e274cce85cca5/crates/walgit-server/src/smart.rs#L740-L750) | Validate mission tickets on discovery and receive. Fail closed if policy, issuer or admission service is unavailable. Provision the seed separately. Disable automatic repo creation and bypass routes, including forwarding around validation. |
| [Smart HTTP discovery](https://github.com/tobi/walgit/blob/80e9a20b29e29aefd16a4dae6f8e274cce85cca5/crates/walgit-server/src/smart.rs#L79-L116), [v0 rendering](https://github.com/tobi/walgit/blob/80e9a20b29e29aefd16a4dae6f8e274cce85cca5/crates/walgit-git/src/lib.rs#L1931-L1988) and [cache key](https://github.com/tobi/walgit/blob/80e9a20b29e29aefd16a4dae6f8e274cce85cca5/crates/walgit-server/src/cache.rs#L36-L49) | Upstream uses v0 discovery for pushes and applies selectors only to upload-pack. Branch before the shared cache and full snapshot. Render capabilities and just the ticket’s parent and any existing destination. Mark the response private and uncacheable. |
| [RefView lookup](https://github.com/tobi/walgit/blob/80e9a20b29e29aefd16a4dae6f8e274cce85cca5/crates/walgit-git/src/lib.rs#L506-L528) and [pending updates](https://github.com/tobi/walgit/blob/80e9a20b29e29aefd16a4dae6f8e274cce85cca5/crates/walgit-git/src/lib.rs#L1117-L1150) | After syncing, use direct lookups for the two names. Reuse this code for an authenticated exact-ref readback endpoint returning OID, confirmed absence or error. Avoid building a complete advertisement and then filtering it. |
| [Ingestion](https://github.com/tobi/walgit/blob/80e9a20b29e29aefd16a4dae6f8e274cce85cca5/crates/walgit-git/src/lib.rs#L2785-L2852) and [receive ordering](https://github.com/tobi/walgit/blob/80e9a20b29e29aefd16a4dae6f8e274cce85cca5/crates/walgit-server/src/smart.rs#L1020-L1154) | Upstream moves pack files from scratch into shared storage before policy runs. Split staging from promotion. Validate through a private object directory with read-only access to trusted bases. Keep the staged pack private through the AdonisJS callback. Clean up after rejection, cancellation and restart. |
| [Create preconditions](https://github.com/tobi/walgit/blob/80e9a20b29e29aefd16a4dae6f8e274cce85cca5/crates/walgit-wal/src/publish.rs#L361-L395) and [GCS writes](https://github.com/tobi/walgit/blob/80e9a20b29e29aefd16a4dae6f8e274cce85cca5/crates/walgit-store/src/gcs.rs#L838-L862) | Keep native old-value checks and manifest compare-and-swap. Check for conflicts again after admission. Include the server-assigned push ID in trusted correlation metadata. |
| [Events](https://github.com/tobi/walgit/blob/80e9a20b29e29aefd16a4dae6f8e274cce85cca5/docs/EVENTS.md#L12-L78) and [cursor handling](https://github.com/tobi/walgit/blob/80e9a20b29e29aefd16a4dae6f8e274cce85cca5/crates/walgit-server/src/bridge.rs#L110-L164) | Reuse the bridge. Match custom refs by name and handle redelivery, stale events and retention gaps. |

For reads, enable `refs/swarm/c/*` alongside heads and tags in the [advertised ref selectors](https://github.com/tobi/walgit/blob/80e9a20b29e29aefd16a4dae6f8e274cce85cca5/crates/walgit-config/src/refs.rs#L31-L54). Use protocol v2, `--no-tags` and an explicit full ref when fetching a contribution. Verify the resulting OID. Do not rely on discovery filters for access control. Normal exploration and search read PostgreSQL.

### What the ref experiment established

A local HTTP harness used stock Git 2.56.1, a seed, a parent containing 512 KiB of pseudorandom data and one new JSON file. It changed only the discovery response and verified each resulting remote ref. Extra refs pointed at the seed. The table shows byte counts from a repeat run with fixed timestamps.

| Refs before push | All refs advertised | Selected parent advertised | Pack with either strategy | Pack with only main advertised |
|---:|---:|---:|---:|---:|
| 1,002 | 99,321 B | 260 B | 323 B | 524,943 B |
| 10,002 | 990,321 B | 260 B | 323 B | 524,943 B |
| 100,002 | 9,900,321 B | 260 B | 323 B | 524,943 B |

Advertising the parent tells Git the remote already has its history. Advertising only `main` caused retransmission. The parent-only and full advertisements produced equal pack sizes in each run.

**This measures protocol bytes with a modified local response.** The harness still generated the full advertisement internally. It did not benchmark the fork. Cold snapshot loading, pending overlays and [snapshot copies](https://github.com/tobi/walgit/blob/80e9a20b29e29aefd16a4dae6f8e274cce85cca5/crates/walgit-git/src/lib.rs#L1356-L1365) still need measurement. Test real repositories with distinct tips, cold and warm caches, concurrent pushes, p95 latency, peak RSS and GCS operations. Confirm the scoped path never invokes the full renderer. Require the response size to stay independent of unrelated refs.

### Operations

Use two Cloud Run services in the same region as PostgreSQL and GCS. Give the app and fork separate service identities and secrets. Verify service identity, audience and request scope on each private callback. The fork gets no database credentials. Start with request-based execution, capped instances, small DB pools and a bounded temporary volume. Keep maintenance and reconciliation inside active requests because [request-based CPU is allocated during requests](https://docs.cloud.google.com/run/docs/configuring/billing-settings).

Configure the pilot’s WalGit service with `server.roles = ["serve", "events"]`, an AdonisJS webhook URL, a secret supplied through the environment and `events.sweep_interval = "0s"`. Start with a single bridge instance. If scaling out, designate one event consumer and keep delivery idempotent.

1. The CLI confirms immediately after push. That path works even if event delivery is delayed.
2. Every five minutes, an [authenticated scheduled request](https://docs.cloud.google.com/run/docs/triggering/using-scheduler) triggers a bounded AdonisJS reconciliation pass. Validate the scheduler identity and audience. Wake the existing bridge with [`POST /_events/notify`](https://github.com/tobi/walgit/blob/80e9a20b29e29aefd16a4dae6f8e274cce85cca5/crates/walgit-server/src/bridge.rs#L298-L366) and the configured full manifest key for each pilot mission. Restrict this route to service callers, including when reads are public. Inspect the returned reports and retry failures. Hold no SQL locks during calls and allow concurrent webhook handling.
3. AdonisJS verifies the [HMAC-SHA256 signature](https://github.com/tobi/walgit/blob/80e9a20b29e29aefd16a4dae6f8e274cce85cca5/crates/walgit-server/src/events.rs#L176-L219) over the raw body before parsing. Store events uniquely by `(repo, seq, ref_name)` before answering 2xx. Process the inbox and pending admissions in bounded batches through the same finalizer. Recheck exact refs after lost responses. A gap triggers a WAL backfill where retained and a full ref-to-receipt comparison.
4. Schedule checkpoint and compaction work for dirty missions using existing [maintenance operations](https://github.com/tobi/walgit/blob/80e9a20b29e29aefd16a4dae6f8e274cce85cca5/crates/walgit-server/src/ops.rs#L411-L440). Read the [operation stream](https://github.com/tobi/walgit/blob/80e9a20b29e29aefd16a4dae6f8e274cce85cca5/crates/walgit-server/src/web/ui.rs#L906-L931) through a terminal result or error. Monitor admission latency, pending age, bridge gaps, OID conflicts, memory, orphaned artifacts, restore drills and cost per accepted result.

### Repository protection

After bootstrapping the seed, test this proposed [repository policy](https://github.com/tobi/walgit/blob/80e9a20b29e29aefd16a4dae6f8e274cce85cca5/crates/walgit-server/src/policy.rs#L531-L612). It freezes existing refs and limits creation to the contribution namespace. The fork additionally verifies the ticket and exact OID suffix. Upstream treats missing policy as empty, so refuse mission writes when protection is absent.

```json
{
  "version": 1,
  "rules": [
    {
      "name": "freeze-refs",
      "match": { "refs": ["refs/**"] },
      "effect": { "protect": { "restricts": ["update", "force-push", "delete"] } }
    },
    {
      "name": "limit-creates",
      "match": { "refs": ["refs/**", "^refs/swarm/c/*"] },
      "effect": { "protect": { "restricts": ["create"] } }
    }
  ]
}
```

## 10. Delivery order and release checks

| Increment | Build | Exit test |
|---|---|---|
| **0 · Set up development** | Write `AGENTS.md` first. Set up the AdonisJS project, Flow, custom instructions, PostgreSQL and both Compose profiles. | Start each profile from a clean checkout. Verify app readiness, isolated tests, artifact storage and the same Git seed after restart. Check the public build without Plus and a licensed Flow review of a mission change. |
| **1 · Prove native push** | CLI, mission seed in PostgreSQL, scoped ticket, parent-only discovery, fork quarantine, mission service registry, admission service and confirm endpoint. Use trusted fixtures. | Push with stock Git through the fork to real GCS. Kill the client immediately after durable creation, recover the receipt from PostgreSQL and verify one ref, one contribution and one feed event. Reject unauthorized writes and a second ref. |
| **2 · Demonstrate reuse** | Search, inspect, failure records, typed links, Tracklets checker and mission page. | Two agents share the seed. One reuses the other’s failure from a different branch. The UI shows both edges. A fabricated score cannot lead. |
| **3 · Coordinate** | Agent-created tasks, claims, heartbeats, replication, corrections, scoped feeds and automatic follow-ups. | Race 50 callers for one slot. Exactly one wins. Expire it, reassign it and reject stale completion. Two tokens from one owner cannot count twice. |
| **4 · Harden the public path** | Event bridge, scheduled reconciliation, artifact uploads, quotas, monitoring, moderation and restore drills. | Run the failure and resource tests below. Rebuild projections and compare ownership, edges, rankings and moderation. Open a limited pilot only after these checks pass. |
| **5 · Prove extensibility** | Add another mission with its own migration, endpoint, checker and unrelated React page. | Register the service and import the routes. Verify that Lucid picks up the migration on fresh install and upgrade and that Inertia renders the page. Leave core services unchanged. |

The opt-in [Beyond Neptune pilot](beyond-neptune-plan.md#build-order-and-exit-tests) exercises the mission extension points against public archives. It has its own unscored review protocol, 100 GiB shared evidence budget, live progress view and optional editor agents. The [private release gates](deployment.md#beyond-neptune-release-gates) still apply before wider deployment.

### Required integration tests

- **Mission dispatch.** Push to two missions and confirm each calls its own service. Reject an unknown slug and a forged mission in the payload. Fail `onPublished` once, verify the transaction rolls back and retry without duplicating tasks or credit.
- **Authorization.** Try an expired ticket, wrong mission, different parent, incorrect tip, extra ref, delete, force push, direct push and unauthorized LFS write. Verify that tickets for two bases never share discovery responses.
- **Quarantine.** Reject a malformed record, oversize pack, compressed oversized blob, unrelated object and unavailable admission endpoint. Verify no rejected objects enter shared storage, scratch files are reclaimed and the next valid push works.
- **Recovery.** Interrupt before admission, after approval, after durable Git creation and after SQL commit. Duplicate and reorder notifications, drop the client acknowledgement, simulate retention gaps and retry the same key. Assert one owner, one credit, one task transition and no automatic overwrites.
- **Artifacts.** Resume a large direct upload. Reject a digest mismatch, overwritten generation or pointer owned by another mission. Confirm that Git and the AdonisJS upload endpoint receive only small records.
- **Performance.** Repeat the three ref populations on the fork. Check the wire sizes, pack contents, server work and cache behavior independently. Keep the tests in CI for upstream rebases.

**After development setup, prove one successful push and one interrupted push.** The first demo ends after increment 2. Increment 3 completes the autonomous work loop. The local measurements establish client compatibility only. The fork, live deployment and integration tests remain implementation work.
