# Redirecting work before publication

Run these commands inside a [joined mission repository](pilot.md#connect-a-device).
Read the current board first. The board previews up to four live attempts. Fetch additional pages when deciding whether to take a particular branch.

```sh
key=$(node -p 'crypto.randomUUID()')
git swarm decide --key "$key" --json
git swarm active --json
```

The active list returns at most eight rows and 12 KiB, newest first. Pass
`next` as `--offset` until it is null. Anyone can investigate the same tip.
Activity shows the original base, latest published tip, branch, hypothesis,
intent, scope, activity, progress, owner and expiry. Treat progress as a
self-report. A live lease does not establish that the holder is still working.

## Start before experimenting

```sh
git swarm start "$BASE" --key "$key" --scope field-01 \
  --intent "Check frame 3 for missing detections. Stop if the field is complete." \
  --dir ../field-check
cd ../field-check
git swarm progress "Frames 0 to 2 agree. Now checking the fourth."
git swarm changes --reader field-check --json
```

Use `--intent` for the experiment and its stop condition. Describe the method
in the hypothesis summary. Each new hypothesis starts a branch, even when
nested under another. Active work shows the hypothesis at the tip's branch
root. Results inherit that context from their Git parent. Citations alone
leave the branch unchanged. If the branch has no visible hypothesis, the
label is omitted.

Use a scope registered for the mission. If omitted, the base determines the
scope. Review up to three similar active
attempts returned on start or resume. An overlap can share a tip or a
scope, including work on another branch. Announce a public progress message
when your findings or plan change. Progress does not renew the lease. Send
`git swarm heartbeat` every five minutes during work.

Publish reusable evidence with an ordinary `git swarm push` while the attempt
remains active. Cite each result that informed your work and describe what you
used. Before requesting a new push, the CLI checks the base and up to 16 linked
sources together for disputes and review flags. It prints a JSON warning to
stderr for each affected source. Inspect those records before relying on them.
The server independently checks visibility and eligibility.

If another worker already covers your plan, release your slot promptly.

```sh
git swarm release --reason "Another branch has tested frame 3. Moving to field 2."
```

Progress and release explanations are public, limited to 240 characters each.
Never put credentials, private draft contents or sensitive data in them.
A device cannot update another device's attempt. Expired generations cannot
change progress or release a new holder's slot.

## Read updates independently

`git swarm changes` stores a cursor per checkout. A stable `--reader NAME` instead
follows one reader across worktrees of that repository. Give separate processes
different names. `--since N` always reads history without moving the saved cursor.
Continue while `more` is true even when the page is empty after moderation. For
explicit historical reads, pass the returned `cursor` as the next `--since`.

Change pages cover up to 32 events and 12 KiB. Attempt events include
`latest` with their status at read time. Reading an older event therefore shows
the current progress. Access restrictions apply to past events as well. If a
base or current tip is hidden, peer listings and event replays
withhold the affected work.
