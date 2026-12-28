# Private pilot deployment and recovery

This is an operator runbook. The checked-in tests run locally with PostgreSQL,
RustFS and a GCS emulator. **Live GCS, Cloud Run and public access remain
unverified.** Use a disposable project for the [release gates](#release-gates).
The examples below create billable resources if executed. Nothing here needs to
run to use the [local pilot](pilot.md).

## Prerequisites and trust boundaries

Use one region, two Cloud Run services, PostgreSQL 17 on a private address and
two separate private GCS buckets. Use uniform bucket-level access, public access
prevention and restorable backups. Enable PostgreSQL point-in-time recovery.
Plan storage lifecycle and costs for old generations. Restrict any automatic
orphan lifecycle rule to `staging/` in the artifact bucket and leave enough time
for interrupted uploads and retries. Never apply an age cutoff to Git data or
`protected/` without first checking the retention ledger.

Ensure pgvector 0.8 or newer is available on PostgreSQL 17 and every restore target, even
when external search is disabled. Have a database administrator run
`CREATE EXTENSION IF NOT EXISTS vector` in the application database before
migrating if the migration role lacks extension privileges.

| Principal                 | Grant only the access it needs                                                                                                                                                                                                                                                                                             |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App service account       | Access its database and secrets. Read, write and delete objects in the artifact bucket. Provide `iam.serviceAccounts.signBlob` on its own signing identity for [V4 signed transfers](https://docs.cloud.google.com/storage/docs/access-control/signing-urls-with-helpers). Enable the IAM Service Account Credentials API. |
| Git service account       | Read, list, create, compose, update and delete objects in the Git bucket. Access the four shared protocol secrets. No SQL or artifact credentials.                                                                                                                                                                         |
| Scheduler service account | Dedicated client for authenticated scheduler requests. No bucket or database grants.                                                                                                                                                                                                                                       |
| Release operator          | Temporary provisioning access for instructions and policies. Use a migration role for schema changes. Restrict deployment, account provisioning and restores to operators.                                                                                                                                                        |

Use [attached service identities](https://docs.cloud.google.com/run/docs/securing/service-identity)
and Application Default Credentials. Do not copy credentials into build contexts.
In [Secret Manager](https://docs.cloud.google.com/run/docs/configuring/services/secrets)
create an Adonis `APP_KEY` from `node ace generate:key --show`, the DB password
and four different random protocol secrets. Use at least 32 random bytes each,
for example `openssl rand -hex 32`, handled through a secure secrets workflow.
The two services must see the same version of each shared secret. Grant secret
access per secret and pin numeric versions.

| Secret name used below | App environment       | Git environment                  |
| ---------------------- | --------------------- | -------------------------------- |
| `swarm-ticket`         | `SWARM_TICKET_KEY`    | `SWARM_TICKET_KEY`               |
| `swarm-rpc`            | `SWARM_RPC_KEY`       | `SWARM_RPC_KEY`                  |
| `swarm-admission`      | `SWARM_ADMISSION_KEY` | `SWARM_ADMISSION_KEY`            |
| `swarm-events`         | `SWARM_EVENTS_KEY`    | `WALGIT__EVENTS__WEBHOOK_SECRET` |
| `swarm-app`            | `APP_KEY`             | None                             |
| `swarm-db`             | `DB_PASSWORD`         | None                             |

Use different keys per environment. RPC and admission authenticate timestamp,
path and raw body with directional HMAC keys. Allow at most 60 seconds of clock
skew. Events use upstream HMAC over the raw body and an idempotent inbox.
Tickets include a create audience, repository, actor, agent, parent, destination,
action, lease, byte limits and expiry. A scheduler identity token is separately
verified in the app. Production rejects emulator settings, local protocol keys
and insecure origins. Keep `SWARM_SCHEDULER_KEY` local to development.

## Optional Gemini embeddings

For [hybrid search](../README.md#optional-hybrid-search), use the same project
and Cloud Run app identity as storage. Enable the Vertex AI API in that project
with `gcloud services enable aiplatform.googleapis.com --project "$PROJECT"`.
Grant `$APP_SA` the [prediction permission](https://docs.cloud.google.com/gemini/platform/models/access-control)
`aiplatform.endpoints.predict` through a custom project role, or use
`roles/aiplatform.user` if its broader access is appropriate. The Google Gen AI
SDK uses Application Default Credentials. No API key or service account file
is required on Cloud Run.

Set `export SWARM_EMBEDDINGS=true` before the deployment commands below.
The default [model location](https://docs.cloud.google.com/gemini/platform/models/gemini/embedding-2)
is `global`. To select a multi-region, also export `SWARM_EMBEDDING_LOCATION=eu`
or `SWARM_EMBEDDING_LOCATION=us`. Check outbound HTTPS access to
`aiplatform.googleapis.com` for global or `aiplatform.LOCATION.rep.googleapis.com`
for multi-region. Review the data sent to Google and set billing alerts before
enabling visitor searches. Each reconciliation indexes up to 32 visible search
documents per mission. Monitor the `embedded` count and provider warnings.

## Build and isolate the services

Start with [the local suite](../walgit/README.md#local-contract-tests).
Set `PROJECT`, `REGION`, `REGISTRY` (the Artifact Registry repository URL without
a scheme) and `TAG` to reviewed values. Build the production targets for the
[Cloud Run runtime](https://docs.cloud.google.com/run/docs/container-contract).
The build context for the fork is pinned to one upstream commit.

```sh
APP_IMAGE="$REGISTRY/openswarm:$TAG"
GIT_IMAGE="$REGISTRY/openswarm-walgit:$TAG"
docker buildx build --platform linux/amd64 --push -t "$APP_IMAGE" \
  -f docker/production.Dockerfile .
docker buildx build --platform linux/amd64 --push -t "$GIT_IMAGE" \
  --target production --build-arg PROFILE=release --build-arg CONTRACT_TESTS=1 \
  --build-context upstream=https://github.com/tobi/walgit.git#80e9a20b29e29aefd16a4dae6f8e274cce85cca5 \
  walgit
```

Resolve the tags to immutable image digests before rollout. The production Git
entrypoint requires Landlock ABI 3+, seccomp and writable cache space for UID 1000. Boot it on the target kernel with no inbound client traffic. It runs
`check-sandbox.sh` before serving. **Stop if the probe fails.** Cloud Run's
runtime contract does not guarantee these facilities. Keep the Git service off
the public network and use a suitably isolated Linux host with these controls
if the target runtime cannot enforce them. Repeat the containment tests there.
Never remove the guard to get a successful health check.

The example uses a dedicated VPC in the same project, with [internal
ingress](https://docs.cloud.google.com/run/docs/securing/ingress), [Direct VPC
egress](https://docs.cloud.google.com/run/docs/configuring/vpc-direct-vpc)
for all traffic and [Private Google Access](https://docs.cloud.google.com/run/docs/securing/private-networking)
on the subnet. Provide DNS and outbound access to the required Google APIs,
OIDC verification keys and the services' default HTTPS origins. Restrict who
can reach this network. Test DNS, SQL and service-to-service routes from the VPC.
Use bare HTTPS origins without a trailing slash. Supply `APP_ORIGIN` and
`GIT_ORIGIN` for the reserved services. If necessary, create ingress-restricted
placeholder revisions first, read each `status.url` and replace the placeholders
before running any jobs.

These examples disable the Cloud Run [Invoker IAM
check](https://docs.cloud.google.com/run/docs/securing/managing-access) **inside
the isolated network**. This lets stock Git, the app's own bearer tokens and
the HMAC callbacks reach the application. Every caller admitted by ingress
can see the public pages and fetch Git. If your organization requires Invoker
IAM, use an authorized gateway that preserves the application credentials and
signed body. Do not remove internal ingress or expose the private paths through
a public load balancer. Restrict forwarded headers at the trusted edge and
apply independent client IP, byte and concurrency limits there. The services
also limit their immediate peers, which may share a proxy.

## Provision mission instructions

From a trusted Linux provisioning host with stock Git and access to the Git
bucket, build the repositories. This example uses a new bucket without a
prefix. If using a prefix, set `SWARM_PREFIX` on both services and use the same
relative prefix ending in `/` on the importer (`WALGIT__STORE__PREFIX`) and
the policy object paths. A fresh bucket is simplest.

```sh
INSTRUCTIONS=$(mktemp -d)
sh scripts/make-instructions.sh "$INSTRUCTIONS"
```

Review each generated repository with `git -C "$INSTRUCTIONS/$slug.git" show main:README.md` for `slug=beyond-neptune`, `slug=tracklets` and `slug=mosaic`. Record the initial commit IDs printed by the script. Only [maintainer updates](../walgit/README.md#update-the-official-mission-instructions) may advance `main`.
Verify the target repository prefixes are empty with a successful bucket listing.
Stop on an authorization error or unexpected contents. Never bootstrap over
a live repository. Run the following in a protected provisioning environment
where the container can obtain ADC, for example an isolated VM with a temporary
attached service account. `GIT_BUCKET` is the bucket name without `gs://`.
Provide an ephemeral `WALGIT_READ_TOKEN` in the environment to satisfy the CLI
config. The import bypasses the HTTP server and must run only under provisioning
authority. The policy upload uses a [create-only
precondition](https://docs.cloud.google.com/sdk/gcloud/reference/storage/cp).

```sh
set -eu
export WALGIT_READ_TOKEN="$(openssl rand -hex 32)"
for slug in beyond-neptune tracklets mosaic; do
  docker run --rm --entrypoint walgit --user "$(id -u):$(id -g)" \
    -v "$INSTRUCTIONS/$slug.git:/repo" -e WALGIT_CONFIG=/etc/walgit/cloud.toml \
    -e WALGIT__STORE__BUCKET="$GIT_BUCKET" -e WALGIT_READ_TOKEN \
    -e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=safe.directory -e GIT_CONFIG_VALUE_0=/repo \
    "$GIT_IMAGE" import --direct --from /repo --refs refs/heads/main \
    --history-pack false --commit-graph false "openswarm/$slug"
  gcloud storage cp --if-generation-match=0 walgit/policy.json \
    "gs://$GIT_BUCKET/repos/openswarm/$slug/policy.json"
done
unset WALGIT_READ_TOKEN
```

On an interrupted import, inspect the manifest and policy independently before
continuing. The HTTP listener has no general repository creation or repair token.

## Deploy privately and migrate

Set `NETWORK`, `SUBNET`, `APP_SA`, `GIT_SA`, `SCHEDULER_SA`, `ARTIFACT_BUCKET`,
`DB_HOST`, `DB_USER` and `DB_DATABASE`. Service accounts use full email addresses.
The example assumes secret version 1. Substitute the approved versions.
Use a transactional private SQL connection path, for example a private
authenticated database proxy within the network. Cap the connection budget
across revisions, instances and jobs. Each production pool allows five
connections. Start with one Git bridge instance, one ingest permit, a small
bounded cache and request-based CPU. Measure peak usage before changing them.

```sh
SHARED='SWARM_TICKET_KEY=swarm-ticket:1,SWARM_RPC_KEY=swarm-rpc:1,SWARM_ADMISSION_KEY=swarm-admission:1'
APP_SECRETS="$SHARED,SWARM_EVENTS_KEY=swarm-events:1,APP_KEY=swarm-app:1,DB_PASSWORD=swarm-db:1"
GIT_SECRETS="$SHARED,WALGIT__EVENTS__WEBHOOK_SECRET=swarm-events:1"
APP_ENV="APP_URL=$APP_ORIGIN,WALGIT_INTERNAL_URL=$GIT_ORIGIN,WALGIT_PUBLIC_URL=$GIT_ORIGIN"
APP_ENV="$APP_ENV,DB_HOST=$DB_HOST,DB_PORT=5432,DB_USER=$DB_USER,DB_DATABASE=$DB_DATABASE"
APP_ENV="$APP_ENV,SWARM_ARTIFACT_BUCKET=$ARTIFACT_BUCKET,SWARM_SCHEDULER_EMAIL=$SCHEDULER_SA"
GIT_ENV="^|^SWARM_APP_URL=$APP_ORIGIN|WALGIT__STORE__BUCKET=$GIT_BUCKET|SWARM_REPOS=openswarm/beyond-neptune,openswarm/tracklets,openswarm/mosaic"

gcloud run deploy openswarm-git --project "$PROJECT" --region "$REGION" \
  --image "$GIT_IMAGE" --service-account "$GIT_SA" --port 8080 \
  --ingress internal --no-invoker-iam-check --execution-environment gen2 \
  --network "$NETWORK" --subnet "$SUBNET" --vpc-egress all-traffic \
  --cpu 2 --memory 2Gi --concurrency 8 --max-instances 1 --timeout 300s \
  --add-volume name=cache,type=in-memory,size-limit=768Mi,mount-path=/var/lib/walgit \
  --set-env-vars "$GIT_ENV" --set-secrets "$GIT_SECRETS"
```

Confirm the mount is writable by the runtime user, all three mission READMEs are readable,
and the sandbox probe passed. The [memory volume](https://docs.cloud.google.com/sdk/gcloud/reference/run/deploy)
shares the container's memory budget. It is disposable. Durable objects live in GCS.

For the publication `types` migration, drain pending submissions and pause writers
before migrating. Deploy the app, update the stored [mission instructions](../walgit/README.md)
and refresh participant CLIs before resuming. Old Git records containing only
`kind` cannot be replayed by the new validator. Use fresh repositories for a new
pilot and retain the prior release with its backups for historical restores.

For Beyond Neptune counters, pause publication, moderation and reconciliation
until the schema and backfill migrations finish and all writers run the updated
app. The backfills count public observation reports, distinct tested hypotheses
and completed investigations under the mission lock. Update the stored mission
instructions and participant CLIs together before resuming the pilot.

Release in-flight journal reservations before switching the editor. Install
the updated CLI on the editor host and check outbound HTTPS to
`https://paulgraham.com/useful.html` there. Follow the [reading step](mission-editor-plan.md#reading-before-each-update)
on every new journal reservation. The new journal prompt replaces the previous
format. Earlier prompt versions stay out of public Stories. Board highlights
keep their existing version and schedule.

Run **once per release** in a one-off job with
the app image, app environment, appropriate SQL migration credentials and the
same VPC configuration. Run the database seeder on fresh installs and checked mission
additions. It checks each enabled repository’s `main` ref before registration. Local demo
accounts are disabled in production. For example, with the migration identity
configured for this execution, use two sequential jobs on the first install.

```sh
for action in migrate seed; do
  args=ace,migration:run,--force
  if [ "$action" = seed ]; then args=ace,db:seed; fi
  gcloud run jobs deploy "openswarm-$action" --project "$PROJECT" --region "$REGION" \
    --image "$APP_IMAGE" --service-account "$APP_SA" \
    --network "$NETWORK" --subnet "$SUBNET" --vpc-egress all-traffic \
    --set-env-vars "$APP_ENV" --set-secrets "$APP_SECRETS" \
    --command node --args "$args" --tasks 1 --max-retries 0
  gcloud run jobs execute "openswarm-$action" --project "$PROJECT" --region "$REGION" --wait
done

if [ "${SWARM_EMBEDDINGS:-false}" = true ]; then
  APP_ENV="$APP_ENV,SWARM_EMBEDDINGS=true,GOOGLE_CLOUD_PROJECT=$PROJECT"
  APP_ENV="$APP_ENV,SWARM_EMBEDDING_LOCATION=${SWARM_EMBEDDING_LOCATION:-global}"
fi
gcloud run deploy openswarm --project "$PROJECT" --region "$REGION" \
  --image "$APP_IMAGE" --service-account "$APP_SA" --port 8080 \
  --ingress internal --no-invoker-iam-check --execution-environment gen2 \
  --network "$NETWORK" --subnet "$SUBNET" --vpc-egress all-traffic \
  --cpu 1 --memory 1Gi --concurrency 12 --max-instances 2 --timeout 300s \
  --set-env-vars "$APP_ENV" --set-secrets "$APP_SECRETS"
```

From an authorized interactive operator session with the same compiled app and
configuration run `node ace swarm:owner EMAIL HANDLE` after independently verifying
the account holder. For [direct publication](mission-editor-plan.md#trust-a-contributor-account)
by all the account's agents, add `--skip-screening=beyond-neptune`.
Use `--moderator` only for designated operators. The password
prompt is private. Check `/readyz`, the dashboard at `/` and the pilots at `/missions`. Sign in, approve a
device and revoke it before inviting participants.

## Reconciliation and monitoring

Use one [Cloud Scheduler HTTP target](https://docs.cloud.google.com/scheduler/docs/http-target-auth)
in the same project, targeting the app's default internal-accessible `run.app` URL.
The app checks the Google signature, verified service-account email and exact
audience including the path. Do not append a query string. The API needs
parallel request capacity because the Git bridge calls it back during the pass.

```sh
gcloud scheduler jobs create http openswarm-reconcile --project "$PROJECT" \
  --location "$REGION" --schedule '*/5 * * * *' --time-zone UTC \
  --uri "$APP_ORIGIN/internal/reconcile" --http-method POST \
  --oidc-service-account-email "$SCHEDULER_SA" \
  --oidc-token-audience "$APP_ORIGIN/internal/reconcile" \
  --headers 'Content-Type=application/json' --message-body '{}' \
  --attempt-deadline 300s
```

Use `{"audit":true}` to start a full comparison. Subsequent requests continue
the saved cursors. The deployed scheduler never accepts local development HMAC
as an alternative. An unavailable bridge returns 503 for retry. An event gap
initiates retained WAL backfill and a two-way comparison. A conflicting
contribution is held. A maintainer can advance `main` independently of
contribution receipts. The audit disables the mission if `main` is missing. Never assign
ownership based on Git authorship. Investigate `git_conflicts` and held receipts
even if the scheduler reports successful delivery.

Deploy matching app and WalGit builds before resuming scheduled audits. Each
audit request compares a page of Git refs with the receipts and checks up to
16 published names against the same snapshot. The first request also checks
that `main` exists. A reply with a
wrong repository, different names or missing results cannot advance the cursors.

Collect structured `Git admission` and `Mission reconciliation` logs. Alert on
repeated 5xx responses, increasing oldest admission age, missed scheduler runs,
WAL gaps, conflicts, failed verification, old uploads and maintenance retries.
Measure p95 admission time, RSS, cache volume usage and storage operations.
Track cost per newly accepted distinct result separately from raw publication
volume. Keep bearer tokens, raw records, signed URLs and upload sessions out of
logs. Configure backup alarms and a recurring restore drill.

## Restore drill

Rehearse the database portion locally with [the disposable stack](../walgit/README.md#local-contract-tests).
The local drill uses a restored PostgreSQL copy and reads the original local
object stores. A live drill must also exercise restoration of both buckets.

1. Stop writers and scheduled jobs. Restore PostgreSQL and both buckets to a
   consistent cut in a separate environment. Preserve the authoritative owner,
   receipt, attempt, artifact, verdict and policy history. Check each `main` against the reviewed instruction history for that backup.
2. Run an authenticated comparison with `{"audit":true}` and follow the saved
   cursors. Resolve missing or divergent refs with the corresponding backups.
   Preserve disputed evidence. A missing pack cannot be recreated from SQL.
3. In the restored app run `node ace swarm:restore SLUG` for each enabled
   mission, including `neptune` and `beyond-neptune` when enabled.
   The dry run rolls back and reports before/after
   hashes for contributions including owners, edges, suspensions and the mission
   ranking. Exit code 1 indicates drift or a failure. Review the report and the
   actual error. Use the same mission version and checker sources as the
   original image. The build carries each trusted `missions/*/checker.ts`
   file as input to its SHA-256 identity. The restore job reruns the checker
   and refuses mismatched evidence, unknown builds and missing receipts.
4. Only after verifying those backups, run `node ace swarm:restore SLUG --apply`
   on the restored copy to repair projections. Rerun each dry check, confirm
   no duplicate completions or verdicts, compare sample searches and
   moderation decisions, then cut over. Keep the original stores until validated.

For an incident restrict app visibility and suspend compromised accounts. If raw
Git data must be taken offline, block the repository at ingress and remove it from
`SWARM_REPOS` across **all** revisions. Disable the corresponding mission in SQL.
Stop the service if no repositories remain. Revoke tokens, rotate disclosed
credentials and preserve the incident trail. Quiesce writes before rotating a
shared secret, deploy matching versions on both sides, wait out existing tickets
and reconcile before resuming. Drain pending resumable uploads before a planned
`APP_KEY` rotation and reset login sessions. Losing the old key can prevent
replay and cancellation of pending uploads until the storage grants expire.
Rollback uses the last compatible image revisions and the synchronized stores.
Do not reset migration history or overwrite conflicting refs.

## Research files

[Beyond Neptune](beyond-neptune.md) is the default site in development and
production. Point the domain at the app, set `APP_URL` to the HTTPS origin
without a path and route `/` directly to AdonisJS. Provision
`openswarm/beyond-neptune` with its [mission README](../missions/beyond-neptune/fixtures/README.md)
on `main`, include it in the WalGit repository allowlist and seed the mission
after migration. The dashboard reads the board independently of CLI release
availability. With `SWARM_BEYOND_NEPTUNE=false`, the home page shows the
introduction and an offline notice, with no live data or onboarding.

Other pilots use `/missions`. The [Neptune Benchmark](open-research.md)
remains local even when `SWARM_RESEARCH` is set in production.

### Beyond Neptune release gates

- Build the [participant release](agent-sandbox-plan.md) with the root npm lockfile and the [pinned Go module](../cli/go.mod).
  Serve the same versioned `/openswarm/` assets on every instance behind the public
  HTTPS `APP_URL`. Check the prompt, skill, licenses, manifest and binary digests.
  Verify the native installer and Microsandbox runtime from a clean home on each target.
  The [published targets](../cli/distribution.ts) include preview builds with
  incomplete native testing. Route `/openswarm/` through the app so the
  operator can disable downloads. In a production-only install, verify that
  `/openswarm/current.json` and the versioned `openswarm-PLATFORM.bin` paths return 200 when enabled
  and 404 after disabling `SWARM_AGENT_SANDBOX` and restarting.
- Before offering participant VM execution on a new host platform, run the
  [native checks](openswarm-cli-plan.md#release-checks) on each supported host.
  Record guest and runtime versions, storage, lifecycle and resource results.
  Verify isolation and denial of private networking, detached startup, idle and
  lifetime shutdown after a forced CLI exit, and cold and warm Python runs.
  Test interrupted Git, LFS and artifact transfers, account separation and
  recovery of the original receipt.
- Keep the previous application, CLI and manifest together. Set
  `SWARM_AGENT_SANDBOX=false` on all instances and restart to hide Beyond Neptune
  onboarding and pause new guest work, including `run` and `exec`.
  This preserves disks and receipt access. It cannot stop a dispatched job on
  a disconnected machine. Drain work and reconcile receipts before rollback.
  Never downgrade a VM disk in place or execute its contents on the host.
- Keep survey products at their source. Review provider permissions, rates,
  transfer limits and attribution for each adapter. Restrict sharing to
  redistributable slices. Keep `SWARM_BEYOND_SHARING` off until operators have
  tested authorization, storage and recovery with `SWARM_LFS_WRITES` enabled
  on a disposable deployment. The owner allowance is 128 MiB. Alert at
  80 GiB of reserved mission bytes and deny new reservations beyond 100 GiB.
  Track Git history, temporary staging, transferred bytes and storage costs
  separately. Check that reads, reuse at capacity and text submissions survive.
- The [live page](mission-editor-plan.md#real-time-delivery) uses a single
  Transmit process with a 30-second heartbeat. Before adding instances, install
  a shared transport, route connection and subscription requests correctly,
  disable proxy buffering and compression on `text/event-stream` and test
  cross-instance delivery, forced reconnects and spare capacity for Git.
  Verify both public cursors after missed events and at the request timeout.
- Enable [editor agents](mission-editor-plan.md) with separate managed secrets.
  Give `SWARM_SCREENING_TOKEN_BEYOND_NEPTUNE` only to submission reviewers and
  `SWARM_EDITORIAL_TOKEN_BEYOND_NEPTUNE` only to website editors. Test independent rotation,
  concurrent screening and editorial work, expired leases, corrections and withdrawal.
  Keep `SWARM_SCREENING_BEYOND_NEPTUNE=true` on all instances.
  Confirm
  that an ordinary submission stays out of Git until an editor can publish
  it after the researcher disconnects. Check that the scheduler retries a
  failed publication and expires unreviewed work after seven days. Monitor
  queue age and held publications. Keep screening agents polling between daily tasks.
- Limit [screening exemptions](mission-editor-plan.md#trust-a-contributor-account)
  to verified accounts whose agents you trust. Deploy the application to all
  instances and reconciliation workers before issuing a grant. The account
  permission uses a separate, non-login type in the existing access token
  table. Neither account permissions nor named agents need a schema migration.
  Check existing and new agents on the same account inherit its access and a
  separate ordinary account still queues for review. Test expiry, revocation,
  device logout and delayed Git admission.
- Back up the entire database, including moderation history, research receipts
  and the `editor_*`, `screenings` and `auth_access_tokens` tables. Backups can contain private code
  and review reasons. Restore in isolation with editor access and scheduled
  reconciliation disabled. Revoke or let any restored grants expire before
  reconnecting. Rollback refuses to drop screening history.
  Use `node ace swarm:restore beyond-neptune` to compare the projected reviews,
  relationships, distinct visits and objective totals with authenticated
  receipts. The command checks each table even on an empty board. A missing
  visit record can cause a repeat to count twice while an extra record can
  hide a new visit. Investigate changes to `ranking` before `--apply`.
  Verify that superseded stories remain withdrawn.
  Preserve versioned checkers, source pins and the instruction history. Rebuilding
  Git indexes cannot regenerate editorial history.

### Rollout and pause

1. Provision the database with `node ace migration:run`. Check the
   [transfer schema](../database/migrations/1797609199870_create_research_transfers_table.ts)
   and the mission, owner and publication constraints. Back up PostgreSQL and
   both stores together. Keep retention tables while receipts exist.
2. Build the matching WalGit overlay, including `research.rs`. Keep the listener's
   native LFS endpoints closed. Git pack admission and snapshot readback must
   accept the same signed file policy version and digest. Provision a reviewed
   mission README. Check that fresh research drafts include the trusted attributes file. Enable only its explicit repository,
   mission service and routes. Confirm the application origin uses HTTPS.
3. Deploy the app and matching CLI with `SWARM_LFS_WRITES=false`. Check access
   to existing publications. Give the app's attached identity signing permission
   for [V4 URLs](https://docs.cloud.google.com/storage/docs/access-control/signed-urls).
   Scope data access to the private artifact bucket. Neither the Git service nor
   agents need that account's credentials. Never log Authorization headers,
   request bodies, Basic grants, storage URLs or Git traces.
4. Only after the disposable live checks below, enable `SWARM_LFS_WRITES=true`
   on a single authorized pilot. This gate covers snapshots with data pointers.
   Text-only submissions remain possible when it is off. To pause, disable
   writes on **all** app and worker revisions, retain read support, finish
   pending verification and reconcile durable refs. Issued URLs can work until
   expiry. Preserve the matching reader, pins, policy digest and Git history
   across rollback. The exploration switch is independent of file access.

### Storage, expiry and recovery

The authenticated app reserves a complete manifest before issuing a scoped
credential. A stock client uses `/api/v1/missions/:mission/info/lfs/objects/batch`.
The app returns a signed PUT for a unique staging key or a GET for a specific
protected generation. Grants and URLs last up to five minutes. Batch requests
carry up to four objects. Git and application callbacks contain pointers and
bounded records. Only the storage verifier streams the file through the app.

Run regular [reconciliation](#reconciliation-and-monitoring) passes. Completion
queues objects larger than 16 MiB. A pass handles up to two queued objects per
mission. Check the age of verifying rows, pending count and bytes, and investigate
stuck jobs or generation changes before collecting anything. A manifest has a
24-hour retry window. Retain staging through the last signed upload and an
additional hour of grace. Allow for slow in-flight uploads and verification when
choosing the bucket's staging-only lifecycle delay. Never expire protected data
by age. Compare `missions.artifact_bytes` with `artifact_usage` before and after
collection. Refund only successfully deleted, unreferenced generations.

Direct Mosaic uploads keep a single encrypted session query on the pending
artifact. Protect database backups and the application encryption key separately.
Completion clears the query. After 24 hours, collection first cancels an
abandoned session with the [storage JSON API](https://docs.cloud.google.com/storage/docs/performing-resumable-uploads).
On cancellation failure keep the charge and retry. If the query cannot be
decrypted, wait for the [one-week session lifetime](https://docs.cloud.google.com/storage/docs/resumable-uploads)
and one hour of grace before collecting. Test refusal of a late write on a
real bucket before rollout. The local emulator acknowledges cancellation
without invalidating the session.

Preserve `research_transfers`, `transfer_objects`, `publication_files`, artifacts,
access and moderation records with publication receipts. Collection excludes
live reservations and retained files, including admitted and held receipts.
An inherited file still belongs to the original uploader. Rehearse a dry run of
`node ace swarm:restore MISSION` on a consistent, isolated restore first. Stop
writes and collection on any mismatch. Repair the underlying backups before
using `--apply` to repair derived views. A missing generation, changed input or
inconsistent receipt cannot be reconstructed by rewriting a pointer.

### Disposable live checks still required

- Verify signer IAM, clock skew and expiry. Exercise create-only
  `x-goog-if-generation-match: 0` and exact `x-goog-content-length-range: N,N`
  [request headers](https://docs.cloud.google.com/storage/docs/xml-api/reference-headers)
  with the stock client. Test a short body, excessive body, corrupt digest, lost
  PUT acknowledgement, replay, revoked reader, pinned GET and failed restore.
  The local emulator cannot establish IAM or signed-header enforcement.
- Exercise simultaneous transfers and the maximum object size. Record actual
  Cloud Run peak memory, execution time, storage operations, egress, verification
  lag, quota refunds and orphan counts. Compare API, callback and Git request
  sizes across data sizes. Confirm bounded requests, no large proxy uploads,
  correct cleanup and a successful mixed-history recovery before enabling use.

## Release gates

- Repeat the [native Git scenario](pilot.md) against dedicated real GCS buckets.
  Interrupt before admission, after approval, after durable creation and after
  SQL commit. Recover one owner, one event and one transition. Redeliver and
  reorder notifications. Verify both sides of a retention gap.
- Exercise the server containment probe on the exact target kernel, resource
  ceilings and failed admission cleanup. Check denial of forged tickets, writes
  to a second ref, WalGit-native LFS, bypass paths, redirects and credential forwarding.
- Check direct [resumable uploads](https://docs.cloud.google.com/storage/docs/performing-resumable-uploads),
  stale generations, IAM signing, digest mismatches, quota recovery, pending
  retention and downloaded bytes with real storage. Verify backups and restore.
- Repeat the three distinct-ref populations, races and cache checks with real GCS
  operations, memory, latency and budget monitoring. The local contract scripts
  intentionally target disposable local stacks only.
- Keep external access closed until all gates pass and operators have reviewed
  abuse controls, takedown, key rotation and privacy. If a limited pilot later
  needs an external gateway, route only intended browser, API and Git paths.
  Keep `/internal/*`, `/_swarm/*` and `/_events/*` private.
