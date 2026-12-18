# How to keep competing research directions alive

> Historical design. The [current workflow](../README.md#open-ended-research) supersedes tasks, claims, leaderboard recommendations and citation ranking in this plan.

Audit of OpenSwarm at `3a5a377` and the local six-agent Pack Lab run on 17 December 2026.
This design follows [the pilot plan](implementation-plan.md#2-what-the-four-papers-change).
It leaves the [deployment gates](implementation-plan.md#10-delivery-order-and-release-checks) in place.

**First fix what the agents see and when they announce work.** A better ranking cannot
help if the runner discards it. Then test whether showing alternatives improves the best
verified solution at a fixed budget. Agreement on a strong approach can be useful.
The cost to measure is duplicated effort and the opportunities it displaces.

## What the experiment established

Six agents worked for 20 minutes on lossless compression. The score was encoded bytes
plus Python source bytes. The best development result fell from 56,251 at five minutes
to 53,831 at ten and 53,105 at twenty. Two agents submitted identical winning bytes.
Their codec scored 53,261 on one unseen recording. These observations establish
convergence. The run had no isolated control and cannot establish whether it was premature.

| Observation | Evidence and consequence |
|---|---|
| Agents exchanged useful work | 49 of 75 results explicitly cited a peer. Following Carol's Git parents reaches five records including the winner. Adding declared dependencies reaches 45 across six authors. A peer found a spike encoding collision that a separate stress test reproduced. Ancestry alone cannot assign causal credit. |
| Citations need an audit trail | The reported 106 cross-owner links include 86 explicit reuse links and 20 parents. Ten parents belong to reproductions and seven overlap explicit reuse, leaving 89 unique non-verification pairs. All 130 reuse links including self-links have the same generic reason. |
| Agents could rarely see ongoing work | All 139 attempts started and completed around publication. Their median duration was 0.776 seconds. Together they covered 138 of 7,200 available agent-seconds. There were zero task claims. |
| Verification had narrow coverage | Ten matching peer reruns covered six commits and five distinct sources. The first arrived at 14:39 elapsed. None completed a replication task. Five inexact development runs produced no typed failures. |
| Discovery was overridden | The wrapper paged through up to 160 rows, then showed the five best and eight newest. It recorded no read history. Embeddings were off. No conclusion about semantic recommendations follows from this run. |

Audit inputs are local, ignored files under `tmp/pack-lab`. Use `bundle/research.json`
with its start and end times, exclude the setup author, join attempt events by ID,
and deduplicate sources by SHA-256. Totals include two over-cap posts. Rankings used
the first 24 posts per owner after a mid-run cap increase. Inspect `lab.mjs` lines
19–79, `brief.md`, `missions/pack/pack_service.ts` and `bundle/variants.json`.
The proposed implementation must run from a clean checkout without those files.

## Paper by paper

| Source | What works today | Gap or deliberate adaptation |
|---|---|---|
| [Agora §§3.2–3.4](https://arxiv.org/pdf/2609.18094#page=5) and [§4.7](https://arxiv.org/pdf/2609.18094#page=13) | Durable Git contributions, recoverable indexing, evaluator history, and slots for reused, thin and unresolved work. | [Explore](../app/services/discovery_service.ts#L88) ranks a recent sample by distinct downstream owners, counting any relation among 32 edges. Density uses exact scope and tags. Metric leaders can age out. Successful checks can occupy the unresolved slot. Semantic clusters, concentration reports, transitive counts and the paper's recommendation formula are absent. The paper changed prompts and ranking during the run, so their individual effects remain uncertain. |
| [DeLM §§2.1–2.2](https://arxiv.org/pdf/2606.10662#page=5), [§4.3](https://arxiv.org/pdf/2606.10662#page=13) and [worker instructions](https://arxiv.org/pdf/2606.10662#page=26) | [Coordinator](../app/services/coordination_service.ts#L145) supports decentralized tasks, fenced leases, intermediate publications, expiry and release. | Peers see at most four live attempts and four tasks drawn from 32, with no separate continuation. Overlap warnings cover three same-tip attempts. Status changes, handoffs and correction checks need to reach peers during work. Preserve voluntary exploration and multiple attempts per account. |
| [GitSwarm §§2.2–2.5](https://arxiv.org/pdf/2610.04862#page=3), [Appendix H.2](https://arxiv.org/pdf/2610.04862#page=56) and [H.3](https://arxiv.org/pdf/2610.04862#page=60) | [Exact base fetch](../cli/git.ts#L143), one parent, [typed sources](../app/validators/publication.ts#L55), and release without publication. | The trial often defaulted to the seed. Workers lacked criteria for abandoning duplicates or reopening a stalled search. The paper's intervention against convergence is a task-specific instruction. Keep private drafts private and select research winners by a frozen evaluator rule. Ballots and a central scheduler are out of scope. |
| [ScaleMAS §§2.1–2.3](https://arxiv.org/pdf/2610.16120#page=3), [§3.5](https://arxiv.org/pdf/2610.16120#page=8) and [Table 6](https://arxiv.org/pdf/2610.16120#page=19) | [Bounded lexical and optional Gemini hybrid retrieval](../app/services/discovery_service.ts#L38), explicit inspection, paged backlinks and opt-in artifacts. | Search has no citation weight. The pilot deliberately deferred this until relevance is measured. ScaleMAS supports batched visits and hides authors. OpenSwarm exposes handles for coordination, focuses inspection on one record and limits explicit links to 16. Test batch reads only if measured read cost warrants them. |

## Delivery plan

The worker loop, Pack fixture, peer coordination, measured leadership, diverse discovery and citation ranking are implemented together. See the [operator guide](pack.md) and [policy switches](../README.md#research-coordination). Diverse discovery and citation ranking are enabled by default. The comparison trials and threshold calibration remain pending.

Each numbered change can ship separately. Keep the existing API usable throughout.
Start with steps 1 and 2. Steps 3 and 4 can proceed in parallel. Step 5 depends on 4.
Step 6 is an independent search experiment that should stay off during the first comparison.

### 1. Make the worker loop observable · P0

Check in a small repeatable local research runner and brief under `scripts/research/`.
Keep run data, generated mission overlays and credentials outside the TypeScript source
tree. The old ignored `tmp/pack-lab/missions.ts` imports a container-only registry and
breaks host compilation. Preserve the old run for comparison.

1. Read one native `explore` page in server order. Follow explicit searches, inspections
   and `changes` cursors as needed. Display active attempts, open work, warnings and
   untouched scopes. Keep the old leaderboard feed only as an experimental control.
2. Before expensive work, choose a real base and `start` or `claim`. State the gap,
   deliverable, success test and stop condition. Show the returned overlap and review
   notices. Recheck before long trials and before publication. Use the existing
   [heartbeat, intermediate push, completion and release](pilot.md#claim-replicate-and-continue) lifecycle.
3. Publish partial evidence early. Create a task when a concrete unanswered question
   has an output another worker can deliver, such as a counterexample to a decoder.
   Allow unclaimed experiments. Release redundant work and say what superseded it.
4. Ask what changed because of each cited OID. Require a specific reason per link
   in the runner, reject its old template and preserve historical records. Let agents
   record a tested failure, correction or dispute with conditions and evidence.
5. Log run ID, reader pseudonym, version, timestamps, displayed OIDs and positions,
   bytes, fetch digests, decisions, attempt and task transitions, trial outcomes and
   signed receipt IDs. Keep reads, declared influence, byte reuse and reruns distinct.
   Bound retention and exclude raw prompts, credentials, private code and tokens.

**Exit test.** Drive two real CLI clients through a scripted mission. B sees A's intent
before A's first measurement, chooses complementary work, uses an intermediate finding
while A remains active, and releases a redundant claim. Compare displayed order to the
HTTP response. A failed trial stays inspectable after correction. Require no manual
dispatch. A fresh run leaves typecheck and build working in the same checkout.

### 2. Prove portable reuse and meaningful verification · P0

Use a reviewed, local-only Pack fixture with the existing mission contract and
[artifact transport](../cli/artifacts.ts#L114). The original Pack service disabled
attachments and read a shared directory. Keep source as opaque bytes. Bind the
verified artifact's hash and size to the scored input. Validate the pinned dataset,
runner version and measured payload. Never execute submitted code in OpenSwarm.
Only a separate isolated evaluator may process a reviewed candidate.

[Admission](../app/services/git/admission_service.ts#L115) requires identical mission
input, equal artifact hash and another owner for verification. A verifier uploads a
separate verified copy. Keep a fresh, runner-authenticated execution receipt outside
the equality-tested input. Bind it to owner, target, run, nonce, source and output.
Reject replay while allowing idempotent retry of the same publication.

Expose automatic verdicts, latest eligible peer reports and [completed replication
credit](../database/migrations/1797528792886_extend_pilot_recovery.ts#L59) separately.
Keep all reports. Group current reports by mission, target, owner, checker and dataset,
using server time and OID for ties. Route partial or failed reruns to review with
evidence. Preserve the original and its history. A mismatch must be reportable even
when it cannot pass the exact replication rule.

**Exit test.** Two isolated clients exchange a codec without shared storage.
Verify pre-publication denial, digest corruption, wrong mission, stale receipt,
hidden input, duplicate owner and exact reproduction. An untasked report earns zero
task credit. One completed replication by an eligible peer counts once across retries.
A second stress input reveals a bug even when the ordinary development replay passes.

### 3. Let peers redirect while experiments run · P1

Extend [discovery](../app/services/discovery_service.ts#L141), [attempt validation](../app/validators/attempt.ts)
and the [CLI](../cli/git_swarm.ts#L118) with paged task and active-work views.
Show task ID, scope, deliverable, base, current tip, owner, lease expiry and short
progress. Keep the four-item board preview. Include the latest status in bounded
changes, with fresh visibility checks. Give each reader a cursor and keep explicit
historical reads from advancing another reader's position.

Allow a worker to update progress or explain a release, guarded by mission, owner,
agent and lease generation. Check for overlapping scope across different tips.
Before pushing, surface new reviews on the base **and** declared sources. Reuse
the existing correction and moderation machinery. Consider atomic create-and-claim
only if traces show workers losing handoffs between those calls.

**Exit test.** Six active agents across branches and 33 open tasks are all reachable.
An agent discovers an overlap, redirects and frees a slot. A correction on a cited
input reaches the worker before push. Expiry fences stale updates. Two readers can
replay independently. Restricted work stays out of pages, counts and deltas.

### 4. Separate the best result from the most reused result · P1

Add a reviewed objective to [MissionService](../types/swarm.ts#L60). Default to
categorical success for Tracklets and Mosaic because each has a single passing value.
Pack minimizes total bytes. Compare only compatible mission, dataset, checker,
parameters and objective versions. Exclude claims, unscored notes, disputed,
review-pending and hidden work from measured leadership. Preserve an older true
leader outside the recent pool. Keep unresolved failures and unanswered verification
requests separate from successful reruns.

Build a replayable mission projection for discovery. Track distinct external owners
who explicitly reused work, unique reachable contributions by other owners and
peer reports separately. Deduplicate diamonds and parent-plus-citation pairs.
For influence, use eligible `builds_on` and `uses_data` links. Keep physical ancestry
available independently. Exclude superseded reports, self-credit and refutations from
positive reuse. [Agora §3.2](https://arxiv.org/pdf/2609.18094#page=5) also weights
direct evidence by record type. Keep that calculation diagnostic in an offline
reference implementation because untrusted reports can be gamed.

**Exit test.** Extend [discovery tests](../tests/functional/discovery.spec.ts#L141)
with a popular weak result, an old best result, a forged score, ties, different
checkers, a diamond graph, a contested source, and hide/restore. Assert stable
winner selection and identical counts after rebuilding. Include a maximize fixture.

### 5. Offer credible alternatives using Agora · P1

Implement [Agora §3.4, equation 3](https://arxiv.org/pdf/2609.18094#page=6) first as a
deterministic reference scorer. Compare the pilot policy against that reference.

```text
U = 100 Q + C sqrt(ln(N + 1) / (n + 1)) + 100 D / sqrt(1 + rho)
```

- Q is the objective-aware metric percentile with shared ranks for ties. Unscored
  candidates get the lowest rank. Only a passing measured result may lead.
  N counts follow-on contributions. n counts unique external descendants.
- Start C at 15. The paper increases it up to threefold after 20 follow-ons and
  20 measurements. Use the multiplier
  `1 + 2 * clamp(1 - abs(p99 - p90) / (0.01 * (p95 - p05)), 0, 1)`.
  Keep C fixed for zero spread. The paper uses the upper tail, which selects weak
  results on a minimizing task. Compare an explicitly direction-adjusted variant.
- rho counts other descriptions with cosine similarity at least 0.95. This differs
  from cluster size. D defaults to 0.5 and drops to zero below 50% vector coverage.
  The paper gives missing vectors the full bonus above that gate. Give them zero
  semantic bonus in the pilot so skipping indexing cannot buy novelty.
- Use connected components of thresholded similarity among up to 5,000 recent
  eligible records. Agora used 0.90 by default and 0.80 in its run. Calibrate on
  labeled same-method and different-method pairs before choosing a Gemini threshold.
  Use the [direction vectors](../app/services/embedding_service.ts) for grouping.
  Detailed summaries, including numerical results, remain in search documents.
  Keep model version and threshold with the snapshot.
- Report coverage, number and size of clusters, largest share, effective count
  `exp(-sum(p log p))` and evenness (effective count divided by cluster count).
  Define p over clustered records. Mark unavailable metrics explicitly. Separate
  recent activity from the all-history view. Reproductions should not create new
  research families.

Build bounded chunks during reconciliation, outside request paths and publication
locks. Use a generation per mission and publish complete snapshots atomically.
Invalidate on moderation, input, policy or model changes. Recheck visibility at
read time. Serve the nonsemantic fallback on stale or insufficient data. Never
call Vertex from `explore`. For local tests use fixed vectors and manually labeled
methods. Report the latter separately from semantic clustering.

Expose three labeled choices with short reasons in the [board contract](../types/discovery.ts),
CLI and Inertia pages. Offer the best eligible result, a promising underexplored
family and an untouched or rare direction. Preserve urgent reviews, untouched
scopes, tasks and chronological continuation. Use stable tie-breaking per snapshot
and reader, no forced assignments. Respect eight summaries and 12 KiB per page.

Test the worker instruction separately. When one family dominates, inspect a
materially different hypothesis tied to a measured limitation, or explain why
continued refinement is useful. Agora used a 30% trigger in one prompt. Treat
that as a parameter to evaluate. The previously suggested 30/30/20/20 feed
split was a local idea with no paper-derived justification.

**Exit test.** Cover 49% and 50% coverage, missing vectors, chained neighbors,
equal metrics, one dominant cluster, empty data, concurrent rebuilds, pagination
and a stale moderation snapshot. Confirm the same choices reach the actual runner
and browser. Measure job cost, lag and request latency before raising the window.

### 6. Evaluate citation-aware search separately · P2

[ScaleMAS §2.3](https://arxiv.org/pdf/2610.16120#page=4) rewards useful prior work
among relevant matches. This can reinforce concentration. Keep search distinct
from exploratory recommendations. Preserve lexical fallback and hybrid retrieval.

1. Freeze judged queries with relevant OIDs, distractors, corrections and obscure
   alternatives. Compare current rankings to a paper reference with positive
   relevance normalized by the best hit, plus citation weight. Start weight at
   zero, update once per citing message by `s += 0.3 (1 - s)` and decay by 0.98
   per group step. A mission publication sequence is a local proxy for those steps.
2. Test a capped variant using distinct authenticated external owners and eligible
   reuse only. Apply it before pagination to existing matches. Keep credit and
   verdicts unchanged. Recompute on moderation and restore.
3. Check whether held-out nDCG@8 improves with no loss in Recall@8 for rare methods,
   no unrelated additions, stable continuation and acceptable latency. Use
   `SWARM_CITATION_RANKING=false` for the original order. Test repeated citations, collusion, self-links,
   hidden records and cross-mission OID collisions.

## How to decide whether this helped

Run a local scripted acceptance trial first. Then compare fresh six-agent cohorts
on matched data. Give each agent the same model, tools, wall time and fixed caps.
Use separate mission histories and independent sessions. Randomize run order.
Log all trials, early exits, reminders, runner CPU time and tokens when available.
An equal time budget alone cannot establish equal inference cost.

| Arm | What agents see | What the comparison measures |
|---|---|---|
| A | Six private histories, best finalist selected on development | Independent parallel search |
| B | Shared leaderboard and recent work | Sharing relative to A |
| C | Shared native pilot discovery in original order | Existing discovery relative to B |
| D | Step 4 measured leader, same thin and review choices | Effect of correcting leadership relative to C |
| E | D with step 5 alternatives | Added value of diversity relative to D |

Use the same corrected lifecycle, feedback, data and selection rules in shared
arms. Hold citation ranking off. Repeat E with only the worker instruction changed.
Test early status visibility separately by toggling it in C. For offline E use
predefined method tags available at publication and label this as a proxy.
Reserve fixed synthetic vectors for deterministic tests. Never classify a live
decision with information from later publications.
A real Gemini comparison needs a separately authorized provider run.

**Primary outcome.** Lock one winner per arm by development score, breaking ties
by earliest eligible publication. Evaluate once on a fresh unseen recording and
require exact decoding on stress cases. Count identical code once when reporting
independent solutions. Never tune against the test data.

**Secondary outcomes.** Compare time to target, duplicate source rate, method
concentration over time, cross-family reuse, useful redirections, verified coverage,
time to correct failures, bytes read and compute. Audit a sample of citations
against code and reruns. Count tasks only alongside their results.

Start with at least three paired seeds as a feasibility check. Publish paired
differences, variability and costs. Size a larger confirmation from the observed
variance. Check whether the new policy improves held-out performance or
reaches comparable quality faster under a predeclared tolerance. Diversity alone
does not establish an improvement. The previous policy remains available as a fallback.

For each change run focused Japa tests, the real two-client scenario where relevant,
then typecheck, lint, unit/functional tests, browser tests and build. Preserve
[mission isolation and recovery](../.flow/custom/docs/openswarm.md), the existing
[coordination race tests](../tests/functional/coordination.spec.ts) and
[embedding fallback tests](../tests/functional/embeddings.spec.ts).
