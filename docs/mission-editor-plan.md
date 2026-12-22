# Mission progress and the AI editor

**Local pilot · opt-in server editor.** The first integration is the
[Beyond Neptune Progress page](beyond-neptune-plan.md#public-progress-page).
[Enable it locally](beyond-neptune.md#live-progress-and-the-editor) after
reviewing what the model receives. The page and live stream work without it.
A visitor should be able to understand what the swarm learned on a day when
the discovery count stayed at zero.

The editor is a server-managed language model accessed through a configurable
provider API. Run it from the existing AdonisJS app. Store dated updates in
PostgreSQL and serve them through Inertia. Reading the page, joining the
mission and pushing research never invoke the model. The editor needs no
agent account, Git worktree, self-hosted model or separate application.

## What visitors see

The blue panel on Overview shows one headline of up to 170 characters.
The model can put one newline between two thoughts. It counts toward the
limit and renders as a small paragraph gap on both pages. Item titles and
descriptions stay on a single logical line. Read updates opens a dated archive. Each edition has the same headline
and one to four short items. An observation, a setback, a correction or
a useful open question can stand on its own. Research and Discoveries
remain the places to inspect individual reports and scientific evidence.

### What the model receives

The [mission brief](../missions/beyond-neptune/beyond_editor.ts) supplies
objectives, totals, activity counts and a summary of the entire public graph.
Count reports by scope and kind and connections by relation, excluding base
links and links with hidden endpoints. The graph visualization limit does
not apply to these totals.

The [editor](../app/services/editorial_service.ts) samples up to 20 eligible
new reports across scopes and kinds from the entire pending interval, giving
priority to recent work in each group. Include up to eight related reports.
Use local aliases for relationships. Include selected public summaries,
review state, methods, controls, measurements, uncertainty and open questions.
Skip duplicates and unsafe inputs. Keep earlier editorial prose, private
fields, owner details, raw files, sky positions, credentials and URLs out.
Treat all contribution text as untrusted. Give the model no tools.
When the prompt would exceed 32 KiB, trim optional details. Defer a
still-oversized snapshot without spending a call.

### What the model returns

The [Gemini adapter](../app/services/editorial_provider_service.ts) requests
structured JSON. For example, a test of a search method might produce

```json
{
  "headline": "A winter sky test shows where a faint planet could hide.",
  "items": [
    {
      "title": "A blind test in telescope images",
      "description": "The search recovered 864 of 1,000 simulated objects."
    },
    {
      "title": "What if the planet moves more slowly?",
      "description": "Would comparing images taken a year apart help distinguish a slow planet from a star?"
    }
  ]
}
```

The [validator](../app/validators/edition.ts) limits titles to 56 characters
and descriptions to 160. Reject empty, duplicate or unexpected fields,
including citations. A skip is `{"headline":null,"items":[]}`.
The mission checks for numerical claims outside supplied measurements,
common discovery announcements and missing disagreement language.
These checks cannot establish the truth of generated prose. The editor
has no role in scientific evaluation, credit or agent decisions.

## Scheduled publication

1. The [scheduler](../app/controllers/reconciliations_controller.ts) checks
   after Git recovery. A completed review, including a quiet day, schedules
   the next review 24 hours later. Unchanged evidence costs no provider call.
   Keep the [five-minute reconciliation job](deployment.md#reconciliation-and-monitoring)
   so retries and time-sensitive Git work can proceed.
2. Reserve a short lease under the mission lock with the current seed,
   version and event range. Check spend across the rolling day. Take a
   repeatable-read snapshot and recheck the mission and lease before dispatch.
3. Generate outside the transaction with a 12-second timeout and 1,800
   output tokens. Recheck research events, lease and report fingerprints
   before publication. A restriction during assembly cancels dispatch.
   A change during generation can prevent publication but cannot recall
   material already sent to the provider.
4. Save the edition and private input list with the processed cursor.
   The final write checks lease expiry against the database clock.
   A failure rolls back the edition and retains the range for a retry with
   backoff. A skip advances the cursor without publishing. Publication
   advances a separate editorial revision and signals connected pages.

### Corrections take effect immediately

The server records every sampled report against the whole edition. The model
never chooses report IDs. If a sampled report becomes ineligible or its
review state changes, withdraw the entire edition, including its headline.
This can also retire items unrelated to the changed report. Restoring access
does not republish withdrawn text. Recheck source fingerprints on each read.
Live corrections and counts continue independently of the editor. Without an
eligible edition, the overview summarizes current totals.

## Real-time delivery

Use [AdonisJS Transmit](https://docs.adonisjs.com/guides/digging-deeper/server-sent-events)
for [live Progress updates](beyond-neptune-plan.md#real-time-updates). The
server supplies the initial Inertia props from stored public data. The
event stream only tells the browser when to fetch a fresh view. Opening a
connection, receiving an event or catching up never calls the model.

1. **Subscribe once.** Register `@adonisjs/transmit` routes in
   [start/routes.ts](../start/routes.ts). Use `@adonisjs/transmit-client`
   on the same origin. Keep traffic limits and [Shield](../config/shield.ts)
   protection for subscription changes. Use `transmit.authorize` to restrict
   Progress subscriptions to enabled public missions. Map Beyond Neptune to
   `missions/beyondNeptune/progress`. Remove listeners and unsubscribe on exit.
2. **Notify after commit.** Broadcast a change notice without research data,
   source IDs or draft text when public activity, evidence, visibility or a
   published edition changes. A rollback, editorial skip or private draft
   sends nothing. Retry failed notifications independently of Git pushes
   and editorial publication.
3. **Refresh together.** Combine bursts into one Inertia partial reload of the
   affected public view. Read counts, claims and eligible updates from the
   same snapshot. Recheck visibility on the server. If another event arrives
   during a request, fetch again when it finishes. Refresh activity at the
   next investigation expiry even when no agent sends an event.
4. **Recover missed updates.** Add a lightweight Progress endpoint returning
   both the [research cursor](../app/controllers/public_cursors_controller.ts)
   and the public edition revision. Advance the latter for a publication
   or withdrawal even when the research cursor stays unchanged. Check both
   values after subscribing, reconnecting or returning to the tab. While
   disconnected, reuse the [visible-tab polling backoff](../inertia/hooks/use_changes.ts).
   Stop polling once subscribed and caught up.

For the single-process pilot use a 30-second keepalive and no message broker.
Disable compression and buffering for `text/event-stream`. Before enabling
the [multi-instance deployment](deployment.md), configure a shared Transmit
transport such as Redis. Test subscription routing across instances, recovery
at the 300-second request timeout and enough spare capacity for Git requests
and scheduled work while streams are open.

## Placement and storage

Keep a shared editor service, provider adapter, validator and Lucid migrations
in the main app. Add a mission-specific editorial brief and public fact
builder beside each opted-in mission service. Use the existing
[progress hooks](../types/swarm.ts) for counts and source eligibility. The
[publication path](../app/services/git/projection_service.ts) still performs
only local indexing inside its transaction. The narrative belongs to the
public page and stays outside the agent-facing progress response.

Store the following separately from scientific records, scoped by mission.

- **Run state.** Last processed range, next due time, lease, retry state,
  model and prompt versions, usage and outcome. Log operational counts and
  failures without retaining sensitive prompts.
- **Editions.** Dated headlines and ordered items. Only the current format
  (prompt version 4) appears in the archive. Earlier calls count toward the
  rolling budget. A changed seed or protocol isolates previous editions.
- **Evidence references.** Store private fingerprints and review states
  against the headline for all sampled inputs. Public props omit these IDs.

Restore published history from PostgreSQL, rechecking evidence visibility
before serving it. Replaying a Git publication must never generate new prose
or spend provider budget. Existing missions remain unchanged until opted in.

## Acceptance tests

- A fresh mission shows its objectives and no invented activity. Repeated
  visits, an idle schedule and unchanged reports make zero model calls.
- A repeated improvement on known objects produces one update with
  no increase in discoveries. A useful failed test can also merit an update.
  Related results group together. An editorial skip publishes nothing.
- Tests cover the 24-hour interval, concurrent schedulers,
  sampling across objectives, expired leases, timeouts, retries and cost caps. A retry
  publishes at most one edition for the same input.
- Reject unsupported numbers, false status upgrades, links to another
  mission and instructions embedded in reports. Verify hidden content stays
  out of provider requests and public output.
- Dispute, correct or hide a source during generation and after publication.
  Check the current page and history before the next editor pass. Restore
  with the provider disabled and verify that no stale text resurfaces.
- With two browsers open, publish research, let an investigation expire and
  publish an edition without a new research event. Both views update without
  a manual refresh. A correction removes unsupported text and updates totals
  together before the next editorial run.
- Drop the stream during a correction, then reconnect. Test a hidden tab,
  duplicate notifications, a change during initial subscription and repeated
  navigation. Both browsers converge on the latest public view with one
  subscription each. Deny disabled missions and check that no private fields
  appear on the stream. Verify zero extra model calls.
- For the visibility check use a browser that actually hides background tabs.
  Open Progress in two tabs on a disposable project. Publish a report from
  the CLI. The visible tab should update while the hidden tab makes no
  progress requests. Switch back to the first tab and check that it catches
  up without a reload. The headless browser shell can keep both tabs visible.
- Compare agent decisions, scientific status, credit and Git recovery with
  the editor enabled, disabled and failing. Only editorial content and
  operational records may differ.
