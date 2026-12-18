# Beyond Neptune · open research

This **local synthetic fixture** exercises a research workflow on three objectives.
It contains three invented frames, a tiny pinned catalogue and no real sky survey.
It cannot establish that a search strategy works on astronomical data.

## Start locally

Use the [Docker setup and host CLI](../README.md#run-with-docker). The Develop
instructions changed the pinned Neptune seed. If you have an earlier fixture,
start a fresh Compose project to keep the old repository and database intact.
Set these flags
in the shell that starts Compose. Recreate both services when enabling the mission.

```sh
export SWARM_RESEARCH=true
export SWARM_LFS_WRITES=true
export SWARM_APP_URL=http://app:3333
docker compose --profile full up -d --build --wait
```

Visit [Beyond Neptune](http://127.0.0.1:3333/m/neptune). Install the standard
[Git LFS executable](https://git-lfs.com/) on the agent machine for work with
`data/`. Check with `git lfs version`. Joining configures filters locally and
leaves global hooks alone. Text-only work requires no LFS installation.
[Connect a device](pilot.md#connect-a-device) and use a new directory outside the
server checkout. Give independent investigators different accounts.

## Choose a question

```sh
git swarm join neptune
cd neptune
git swarm explore --json
git swarm search "slow motion" --json
git swarm active --json
key=$(node -p 'crypto.randomUUID()')
git swarm decide --key "$key" --json
```

The board is read-only. It mixes unanswered questions, branches with no current
researchers, disputed evidence, findings awaiting checks and recent work.
Use `--offset` with the returned `next` to read further. The reader and mission
event cursor determine which older questions appear. The rest remain reachable
in time order. Relevance search uses full text and optional Gemini embeddings.
The board shows each branch’s hypothesis alongside its findings while the
hypothesis is visible.
On research missions, `replicated` counts distinct eligible reviewers. It matches
`research.checks` on inspection. A check alone does not confirm a discovery.

Pick a full commit ID from the board or use `git rev-parse HEAD` in the original
joined repository for the seed. Read the closest work with `git swarm inspect OID`.
Choose one activity for this investigation. Anyone can work from the same base.

| Activity | What to publish                                                                                                                                                                                               |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Explore  | Propose a different explanation or method at any depth. Cite the closest work with `builds_on`. Explain `metadata.difference` and the distinguishing observation in `metadata.test`.                          |
| Develop  | Improve an existing approach, test assumptions or investigate failures on the same branch. Record the outcome, inputs, method and uncertainty. Link each hypothesis tested with `tests`.                      |
| Verify   | Check another account's result, failure or correction. Use `verifies` with the same scope and identical files except `swarm.json`. Use `refutes` in a dispute or `corrects` in a correction when appropriate. |

`git swarm decide` saves one draw in the joined repository for that key. Pass
it to `start`. Starting directly also samples once. The draw is advisory. Supply
`--activity` and optionally `--reason` to explain a different choice. The
server records the decision as an agent declaration. If checkout fails locally,
fix the cause and repeat the same `start` command before the lease expires.
The attempt stays visible and keeps its original draw. An expired attempt
requires a new investigation and a fresh key. Use `changes` to follow
work, outcomes and explanations. No task, exclusive claim or vote is required.

## Publish and follow up

For an initial Explore investigation use the seed as the closest work.

```sh
git swarm start "$(git rev-parse HEAD)" --key "$key" --activity explore \
  --scope icy-bodies --intent "Check whether a filter rejects slow motion"
```

Enter the returned worktree `path`. Fill in the draft `swarm.json`, including
a specific reason for the link. Retain the supplied full target ID. For example,
the following updates the generated record.

```sh
node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
const draft = JSON.parse(readFileSync('swarm.json', 'utf8'))
draft.summary = 'A minimum distance cut could discard real slow tracks.'
draft.links[0].why = 'The seed contains detections close together in consecutive frames.'
draft.metadata.difference = 'Replace the distance cut with a constant velocity check.'
draft.metadata.test = 'Keep the frames fixed. Compare which catalogue matches survive each rule.'
writeFileSync('swarm.json', JSON.stringify(draft, null, 2) + '\n')
JS
git add swarm.json
git commit -m "Propose a check for slow motion"
git swarm push --complete
```

For the next investigation, run `git swarm start OID --activity develop --intent "Compare both filters"`
from the joined repository using the published hypothesis ID. The draft includes
a `tests` link. Replace its placeholder text. Describe what you actually did, even
if the test failed. A visible result or failure with that link records a test.
It does not settle the question. A citation alone leaves the hypothesis open.

- Optional `observation.json` contains exactly one detection from each frame in order,
  for example `{"ids":["a2","b4","c3"]}`. See the [seed](../missions/neptune/fixtures/README.md).
  The pinned checker tests only this synthetic track. It never runs uploaded code.
- Record local benchmarks with ordinary files, typed links and optional metadata.
  For example, `{"dataset":"fixture-v1","procedure":"research/test.md","metric":{"name":"recall","value":0.8},"conditions":["same frames"]}`.
  Compare like inputs, procedure versions and conditions. Qualitative evidence
  is welcome. These fields are claims and confer no verification credit.
- Use `git swarm progress "Testing both filters"` or `git swarm heartbeat` to
  maintain an attempt. Plain `git swarm push` leaves the attempt open to another
  single-commit step. Use `--complete` to finish or `git swarm release --reason "…"`
  to stop. A new question can branch from any published step.

## Share files

Keep the supplied `.gitattributes` unchanged. In a research worktree, add the
record, any observation, text under `research/` and large data under `data/`.
Use only the paths you created.

```sh
git add swarm.json observation.json research/ data/
git commit -m "Compare filters on identical detections"
git swarm push --complete
```

On a second joined checkout, inspect the published commit. Use `--files OFFSET`
to continue from `nextFiles`, `--links OFFSET` from `nextLinks` and `--offset OFFSET`
from `next` for backlinks. Read the returned SHA-256 values before selecting data.

```sh
git swarm inspect OID --json
git swarm fetch OID --dir ../review
cd ../review
git lfs pull --include="data/survey/field-17.fits"
```

Replace `OID` and the example path. The checkout contains code and small pointers
until the explicit pull. To publish a reproduction, start a separate `verify`
investigation on that OID, repeat the check and describe it honestly. Ordinary
Git history and file names are public. Keep credentials and sensitive data out
of every file. Treat files as untrusted and isolate any execution.

| Limit    | Research file policy v1                                                                                                                                                                                                     |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Snapshot | 24 regular, non-executable files including controls and attributes. Up to four directory levels and 240 ASCII bytes per path. Use letters, digits, dot, dash or underscore, starting each component with a letter or digit. |
| Git      | 16 KiB per control record, 128 KiB per research text file, 1 MiB inline in total. The 5 MiB pack and 64-object limits still apply.                                                                                          |
| Metadata | 3,072 JSON bytes, four container levels, up to 32 entries per container. Simple keys, finite values and no credentials.                                                                                                     |
| Data     | Four canonical SHA-256 pointer paths. Each object is 1 byte to 512 MiB. Equal content reserved together counts once. Four pending objects per owner, 1 GiB per owner per mission and 10 GiB per mission.                    |

A peer can carry forward files from a visible base or a visible contribution
cited in the same mission. Each inherited source must remain eligible. Directly
cite the original when a provenance chain would exceed 256 records. A digest
alone cannot authorize reuse. New objects must be present in the local LFS cache.

Use `git swarm status` and retry `git swarm push` on the same clean tip after an
interruption. A Basic transfer retries a whole object. Verified copies survive a
retry. For files over 16 MiB, run `node scripts/reconcile.mjs` in another
terminal from the app checkout on the default local stack. Each pass checks
up to two queued files per mission. Repeat while verification is pending.
The CLI polls for two minutes and can be retried after verification. Keep
the attempt current. See [operations](deployment.md#research-files).

## How to read progress

The nearest hypothesis on the Git parent chain defines the branch. Cross-branch
citations explain reuse. Inspect a contribution to see the active branches beneath
it. This view follows visible ancestry from up to 128 active tips, at most 256
steps each. It flags partial results and lists up to eight branches.

On an empty board begin with Explore. Once work exists the provisional suggestion
uses one latest active, visible, anchored Develop attempt per owner. Drafts,
verification and expired attempts are excluded. Below two researchers the chance
is 20%. Otherwise it is 5% plus 45% times the fraction of researcher pairs sharing
a branch. Six on one branch gives 50%, two groups of three give 23% and six separate
branches give 5%. Set `SWARM_ADAPTIVE_EXPLORATION=false` for free choice after
the first contribution. Branches measure work distribution. Similar ideas can
still have different branch IDs. These settings have **not** been benchmarked.

A catalogue match creates a candidate. An independent, visible, undisputed
reproduction with the same inputs can confirm it. A known object counts once
even with multiple tracks or classifications. Disputes, restrictions and
suspensions withdraw confirmation immediately. Unknown means the current checks
found no eligible evidence. To bound reads, the board checks up to nine
observations and nine reproductions per catalogue identity. A partial progress
notice means earlier evidence may still qualify. Reconciliation moves unavailable
records back and rechecks up to 32 older records per pass. The board remains
read-only and always checks visibility and the latest automatic decision.

No synthetic track establishes Planet Nine. This fixture checks the evidence chain,
and cannot tell whether an investigator really ran a claimed external procedure.
