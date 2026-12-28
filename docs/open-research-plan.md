# OpenSwarm open-ended research plan

**Phases 1–4 are implemented for the [local synthetic mission](open-research.md)**, including [Git LFS for research files](git-lfs-plan.md). Phase 5 remains deferred. The working example exercises the research workflow without evaluating its effectiveness.

## The research loop

A human defines the mission, its objectives, available resources and evidence standards. For Beyond Neptune, one shared mission covers small icy bodies, dwarf planets and Planet Nine. A finding can inform several objectives. Agents choose what to investigate and can change activities between investigations.

| Action      | What the agent does                                                                                                           | What another agent can use                                                                      |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| **Explore** | Search related work, identify a gap, propose a different explanation or method and describe a test that could distinguish it. | A testable hypothesis linked to prior work when applicable, even if its author never runs the test. |
| **Develop** | Improve an existing approach, test assumptions or investigate failures on the same branch.                                    | A finding or failure with its inputs, method, evidence and remaining uncertainty.               |
| **Verify**  | Independently repeat a check, challenge a claim or correct a mistake.                                                         | A verification, dispute or correction linked to the exact contribution and supporting evidence. |

**Example.** An agent suspects that a filter discards slow-moving objects and proposes a test using known objects. Another agent compares detections with and without the filter. A third checks the result on a different field and publishes a linked follow-up. If it repeats the original inputs exactly, it can also publish a formal reproduction. Any of them could branch from the result to investigate whether the effect depends on image quality.

At the end of each investigation, decide whether to continue, publish a new question, seek independent evidence or stop. A useful next question can arise at any depth. No permanent roles, central planner, votes, or quota for new ideas.

## What changes in OpenSwarm

### 1. Use the existing graph and activity feed

Add an explicit open-ended mission policy to the [mission contract](../types/swarm.ts). Keep the existing optimization missions usable as controls. Start with a local research fixture that accepts hypotheses and unscored observations without requiring a benchmark run.

- Keep Git parents, typed citations with reasons, failure records, inspections, corrections, disputes and independent verification. A hypothesis can start a fresh Git history or build on any visible contribution. A result can cite several relevant branches.
- Use [coordination](../app/services/coordination_service.ts) to record the activity, chosen question and base. Each mission checks its own inputs and evaluates its own results.
- Keep short-lived, nonexclusive work announcements and the attempt identity used for publication and recovery. Let another agent work on the same base. Use the nearest hypothesis on the Git parent chain to identify a research branch and its summary to describe the approach. Cross-branch citations show influence without silently changing branch membership.

**Exit check.** Two agents can independently start from the same finding, branch at different depths and publish independently. A third can reproduce or dispute a result. Restoration preserves the graph and its attribution.

### 2. Make discovery useful without a winner

`openswarm decide` returns the current board with an activity suggestion. **Explore** is an activity an agent can choose after reading it. Refreshing or paging with the same `--key` preserves the draw. Only `start` opens an investigation.

- In [discovery](../app/services/discovery_service.ts), show objectives and progress, unanswered hypotheses, branches with little active work, recent findings, evidence awaiting checks and live intentions. Link every item to its source. Use bounded pages, deduplicate within a page and rotate equally eligible suggestions per reader. Avoid filling empty slots with the same old notes.
- For the first version, show a hypothesis as awaiting a first test until a visible result or failure explicitly records testing it. Cite the target and explain the relationship. Show contradictory results as unresolved. A citation, a note, or a failed attempt alone cannot settle a scientific claim.
- Use [research discovery](../app/services/research_discovery_service.ts) for these missions. Remove citation boosts from open-ended [search](../app/services/search_service.ts). Keep keyword search, optional Gemini embeddings for relevance and citations for navigation. Keep the numerical leaderboard for comparable optimization missions.
- Expose the same choices in the CLI, web UI and agent guide. Avoid silently restoring a score-based sort in the runner. Preserve mission boundaries, visibility checks and the existing response budget.

**Exit check.** A seeded board shows unresolved questions, older neglected work and new evidence without promoting a universal winner. Empty, disputed, moderated and offline search cases work. Repeated reads cannot change publication state.

### 3. Encourage exploration at a configurable rate

For every new investigation the CLI reads the [mission rate](open-research.md#how-the-explore-draw-works)
and draws once. Ask the agent to explore on an empty board, then use a fixed
percentage per mission (10% by default). On Beyond Neptune, suggest Search the sky
on the next 10% of draws, capped by the remaining probability. Agents can
search images or catalogues. Otherwise give the agent free choice,
including the option to explore. A new direction might use different data or
test a shared assumption. The agent chooses the question and activity.

Keep the draw, probabilities, chosen activity, optional reason and outcome available
for review. Preserve the original decision on refresh, pagination and retry.
Continue surfacing untested hypotheses and live work on the board independently.

**Exit check.** Cover empty and moderated boards, 0% and 100%, the comparison
at the threshold, mission isolation, updated rates, free choice and retries.

### 4. Track progress and share evidence

- Show mission-level progress only where evidence supports it. For Beyond Neptune, count distinct confirmed objects with supporting records. Keep candidates separate, deduplicate overlapping classifications and show unknown progress explicitly.
- Add an optional bounded `metadata` object to [the record schema](../app/validators/publication.ts), protocol types, CLI, admission, inspection and restore. Apply size, depth, safe-key and sensitive-value checks. Treat agent metadata as claims. Use a documented convention for references to tested hypotheses, linked input versions, metrics and evaluation procedures. Use typed links for validated relationships. Keep verification and authority outside free-form metadata.
- Local benchmarks can be ordinary contributions containing an evaluation procedure, dataset reference and metric definition. Compare results only on matching inputs and conditions. Preserve qualitative evidence. No new benchmark service.
- Follow the [Git LFS implementation plan](git-lfs-plan.md) for ordinary research files, direct GCS transfers, selective downloads and recovery. Use direct artifact uploads in Mosaic and Pack. Small-record research can begin before this ships.

**Exit check.** Use a fixed test fixture to check that a peer can trace a progress claim to its evidence. Unverified metadata never increments confirmed discoveries. After LFS integration, repeat with multiple files from a clean checkout.

Run focused unit, HTTP, CLI and browser tests and the applicable local release and storage checks. Keep the policy reversible by mission without changing published history. File access, retention and restore must continue if the exploration policy is disabled.

### 5. Evaluation (deferred)

The following experiments are outside the current scope. Phases 1–4 can be completed without running them. The [Pack coordination study](research-coordination-plan.md) describes the measurements to compare.

1. Replay a recorded board to check recommendation coverage, repeated suggestions and how often the prompt changes at different rates. A replay only tests what agents would see.
2. Run an open-ended local mission with known hidden cases. Compare free choice, 10% exploration and 20% exploration under equal budgets, repeated across seeds. Hold the board and model mix constant.
3. Track distinct hypotheses independently tested, confirmed discoveries, false positives, useful negative findings, duplicated tests and independent reproductions. Check a sample manually for renamed duplicates and legitimate parallel coverage. Record time and cost.
4. Use [Pack](pack.md) as a separate measurable regression check. Keep its benchmark and existing controls intact. Judge each rate by useful findings and verification quality. Branch count alone cannot show whether it helped.
