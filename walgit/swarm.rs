//! Opt-in mission listener. Without SWARM_REPOS upstream routes are unchanged.
//! A mission listener has no generic write, admin, LFS or forwarding surface.
use super::*;
use anyhow::{Context, Result as Checked, ensure};
use axum::{
    Json,
    extract::{Request, State},
    middleware::Next,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use hmac::{Hmac, Mac};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    env, fs,
    io::Write,
    net::IpAddr,
    path::Path,
    process::{Command, Stdio},
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use walgit_wal::RepoHandle;

#[path = "research.rs"]
mod research;

const MIB: usize = 1 << 20;
const COMMAND: usize = 2048;
static INGEST: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

// Bound retries even when the same ticket is replayed with invalid packs.
// Charge a receive for its full 5 MiB allowance before reading the body.
#[derive(Hash, PartialEq, Eq)]
enum Principal {
    Peer(Option<IpAddr>),
    Owner(i64),
}

#[derive(Default)]
struct Budgets(HashMap<Principal, (Instant, u32)>);

impl Budgets {
    fn charge(&mut self, principal: Principal, cost: u32, now: Instant) -> bool {
        let minute = Duration::from_secs(60);
        if self.0.len() >= 4096 && !self.0.contains_key(&principal) {
            self.0
                .retain(|_, (start, _)| now.duration_since(*start) < minute);
            if self.0.len() >= 4096 {
                return false;
            }
        }
        let limit = match principal {
            Principal::Peer(_) => 600,
            Principal::Owner(_) => 300,
        };
        let slot = self.0.entry(principal).or_insert((now, 0));
        if now.duration_since(slot.0) >= minute {
            *slot = (now, 0);
        }
        if slot.1 + cost > limit {
            return false;
        }
        slot.1 += cost;
        true
    }
}

fn charge(principal: Principal, receive: bool) -> Result<(), ApiError> {
    static BUDGETS: LazyLock<Mutex<Budgets>> = LazyLock::new(Mutex::default);
    if BUDGETS.lock().is_ok_and(|mut budgets| {
        budgets.charge(principal, if receive { 10 } else { 1 }, Instant::now())
    }) {
        return Ok(());
    }
    Err(ApiError::ServiceUnavailable(
        "request budget exhausted".into(),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Ticket {
    aud: String,
    repo: String,
    push: String,
    actor: i64,
    // A root publication is explicit. Never treat missing fields as authorization.
    #[serde(deserialize_with = "Deserialize::deserialize")]
    base: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    base_ref: Option<String>,
    tip: String,
    destination: String,
    exp: i64,
    pack: usize,
    blob: usize,
    expanded: usize,
    objects: usize,
    record: usize,
    files: Vec<String>,
    file_policy: Option<Value>,
    agent: String,
    attempt: String,
    generation: i32,
    action: String,
}

impl Ticket {
    fn valid_parent(&self) -> bool {
        match (&self.base, &self.base_ref) {
            (None, None) => true,
            (Some(base), Some(name)) => {
                oid(base) && base != &self.tip && name == &format!("refs/swarm/c/{base}")
            }
            _ => false,
        }
    }

    fn parent_exists(&self, view: &walgit_git::RefView) -> bool {
        self.base_ref.as_ref().and_then(|name| view.get(name)) == self.base
    }
}

fn mac(key: &str, data: &[u8]) -> Result<Hmac<Sha256>, ApiError> {
    let secret = env::var(key).map_err(|_| ApiError::Forbidden)?;
    if secret.len() < 32 {
        return Err(ApiError::Forbidden);
    }
    let mut m =
        Hmac::<Sha256>::new_from_slice(secret.as_bytes()).map_err(|_| ApiError::Forbidden)?;
    m.update(data);
    Ok(m)
}

fn oid(s: &str) -> bool {
    s.len() == 40
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn valid_name(s: &str) -> bool {
    s.len() <= 64
        && s.strip_suffix(".json")
            .is_some_and(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_lowercase()))
}

fn ticket(req: &Request, repo: &str) -> Result<Ticket, ApiError> {
    let (data, sig) = req
        .headers()
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .and_then(|v| v.split_once('.'))
        .ok_or(ApiError::Unauthorized)?;
    mac("SWARM_TICKET_KEY", data.as_bytes())?
        .verify_slice(&B64.decode(sig).map_err(|_| ApiError::Forbidden)?)
        .map_err(|_| ApiError::Forbidden)?;
    let t: Ticket = serde_json::from_slice(&B64.decode(data).map_err(|_| ApiError::Forbidden)?)
        .map_err(|_| ApiError::Forbidden)?;
    if t.aud != "walgit:create"
        || t.repo != repo
        || t.exp <= chrono::Utc::now().timestamp()
        || !oid(&t.tip)
        || !t.valid_parent()
        || t.destination != format!("refs/swarm/c/{}", t.tip)
        || t.record != 16 * 1024
        || t.actor <= 0
        || t.generation < 1
        || ![&t.agent, &t.attempt, &t.push]
            .iter()
            .all(|v| uuid::Uuid::parse_str(v).is_ok())
        || !matches!(t.action.as_str(), "publish" | "complete")
        || t.file_policy
            .as_ref()
            .is_some_and(|v| !research::supported(v))
        || t.files.len() > 4
        || t.files.iter().any(|f| !valid_name(f))
        || t.pack > 5 * MIB
        || t.blob > 2 * MIB
        || t.objects > 64
        || t.expanded > 20 * MIB
    {
        return Err(ApiError::Forbidden);
    }
    Ok(t)
}

pub async fn gate(State(st): State<Arc<AppState>>, req: Request, next: Next) -> Response {
    let Some(repos) = env::var_os("SWARM_REPOS") else {
        return next.run(req).await;
    };
    route(&st, req, &repos.to_string_lossy(), next)
        .await
        .unwrap_or_else(IntoResponse::into_response)
}

async fn route(
    st: &Arc<AppState>,
    req: Request,
    repos: &str,
    next: Next,
) -> Result<Response, ApiError> {
    let path = req.uri().path();
    if matches!(path, "/healthz" | "/readyz") {
        return Ok(next.run(req).await);
    }
    if req
        .headers()
        .iter()
        .map(|(k, v)| k.as_str().len() + v.len())
        .sum::<usize>()
        > 8192
    {
        return Err(ApiError::PayloadTooLarge);
    }
    if req.method() == "POST"
        && matches!(
            path,
            "/_events/notify"
                | "/_swarm/ref"
                | "/_swarm/snapshot"
                | "/_swarm/audit"
                | "/_swarm/maintain"
        )
    {
        return internal(st, req, repos).await;
    }
    let repo = crate::repo::parse_repo_route(path).ok_or(ApiError::Forbidden)?;
    let name = repo.id.to_string();
    if !repos.split(',').any(|r| r == name) || !repo.had_git_suffix {
        return Err(ApiError::Forbidden);
    }
    let query = req.uri().query().unwrap_or("");
    let discovery = req.method() == "GET" && repo.subpath == "info/refs";
    let receive = req.method() == "POST" && repo.subpath == "git-receive-pack";
    // Ignore untrusted forwarding headers. Rate limit real clients at the
    // ingress as well when the service runs behind a shared proxy.
    charge(
        Principal::Peer(crate::request_peer(&req).map(|p| p.ip())),
        receive,
    )?;
    if (discovery && query == "service=git-upload-pack")
        || (req.method() == "POST" && repo.subpath == "git-upload-pack")
    {
        return Ok(next.run(req).await);
    }
    if !(discovery && query == "service=git-receive-pack" || receive) {
        return Err(ApiError::Forbidden);
    }
    let t = ticket(&req, &name)?;
    charge(Principal::Owner(t.actor), receive)?;
    let handle = open_repo(st, &repo.id, false).await?;
    protection(st, &handle).await?;
    if discovery {
        let _guard = handle.sync_refs().await.map_err(wal_err)?;
        let view = handle.local().ref_view().map_err(git_err)?;
        return advertise(&view, &t);
    }
    if req.headers().contains_key("content-encoding") || walgit_wal::tasks::shutting_down() {
        return Err(ApiError::Forbidden);
    }
    let permit = INGEST
        .try_acquire()
        .map_err(|_| ApiError::ServiceUnavailable("ingest busy".into()))?;
    let body = tokio::time::timeout(
        Duration::from_secs(30),
        to_bytes(req.into_body(), t.pack + COMMAND),
    )
    .await
    .map_err(|_| ApiError::BadRequest("upload timeout".into()))?
    .map_err(|_| ApiError::PayloadTooLarge)?;
    // Exactly one command packet and one flush. Never feed unbounded commands to the parser.
    let len = body
        .get(..4)
        .and_then(|b| std::str::from_utf8(b).ok())
        .and_then(|s| usize::from_str_radix(s, 16).ok())
        .ok_or(ApiError::Forbidden)?;
    if len < 5 || len + 4 > COMMAND || body.get(len..len + 4) != Some(b"0000") {
        return Err(ApiError::Forbidden);
    }
    let (mut txn, caps, _) = walgit_git::receive::parse(&body[..len + 4])
        .await
        .map_err(git_err)?;
    let [u] = txn.updates.as_mut_slice() else {
        return Err(ApiError::Forbidden);
    };
    if u.old_oid != "0".repeat(40)
        || u.new_oid != t.tip
        || u.name != t.destination
        || !caps.shallow.is_empty()
        || caps.push_options
    {
        return Err(ApiError::Forbidden);
    }
    u.old_oid.clear();
    let principal = format!("owner-{}", t.actor);
    let pack = body.slice(len + 4..);
    let result = async {
        if pack.len() > t.pack {
            return Err(ApiError::PayloadTooLarge);
        }
        let guard = handle.sync().await.map_err(wal_err)?;
        check_refs(&handle, &t)?;
        let base = handle.local().path().to_path_buf();
        let (t, stage, _permit) = tokio::task::spawn_blocking(move || {
            stage_pack(&base, &pack, &t).map(|s| (t, s, permit))
        })
        .await
        .map_err(|_| ApiError::Internal("quarantine".into()))?
        .map_err(|e| {
            tracing::warn!(error=%e,"quarantine refused");
            ApiError::BadRequest("invalid pack, parent or snapshot".into())
        })?;
        drop(guard);
        admit(&t, &stage.payload).await?;
        let policy = protection(st, &handle).await?;
        if !crate::policy::evaluate(&policy, &principal, &txn, |_| false).any_allowed() {
            return Err(ApiError::Forbidden);
        }
        let guard = handle.sync_refs().await.map_err(wal_err)?;
        check_refs(&handle, &t)?;
        if t.exp <= chrono::Utc::now().timestamp() {
            return Err(ApiError::Forbidden);
        }
        let mut pack = stage.pack;
        handle
            .local()
            .install_pack(
                &pack.pack_path,
                &pack.idx_path,
                &[pack.pack_path.with_extension("rev")],
            )
            .await
            .map_err(git_err)?;
        pack.pack_path = handle.local().pack_path(&pack.checksum);
        pack.idx_path = pack.pack_path.with_extension("idx");
        drop(guard);
        let meta = HashMap::from([
            ("request_id".into(), t.push),
            ("principal".into(), principal),
        ]);
        let result = handle
            .publish_push_synced(Some(pack), txn.clone(), meta)
            .await
            .map_err(wal_err)?;
        if !matches!(result.per_ref.as_slice(), [(_, Ok(_))]) {
            return Err(ApiError::Conflict("ref creation failed".into()));
        }
        Ok(t.destination)
    }
    .await;
    let report = match result {
        Ok(dest) => build_report(&caps, Ok(()), &[(dest, Ok(()))]).await,
        Err(e) => {
            tracing::warn!(status=?e.status(), "mission push rejected");
            let reason = if e.status().is_server_error() {
                "publication uncertain; confirm and retry"
            } else {
                &e.message()
            };
            refusal_report(&caps, &txn, reason).await
        }
    };
    Ok(receive_response(report))
}

async fn protection(
    st: &AppState,
    handle: &RepoHandle,
) -> Result<crate::policy::RepoPolicy, ApiError> {
    let p = crate::policy::load(&st.store, handle.id())
        .await
        .map_err(|_| ApiError::Forbidden)?;
    if p != crate::policy::parse_document(include_bytes!("policy.json"))
        .map_err(|_| ApiError::Forbidden)?
    {
        return Err(ApiError::Forbidden);
    }
    Ok(p)
}

fn check_refs(handle: &RepoHandle, t: &Ticket) -> Result<(), ApiError> {
    let view = handle.local().ref_view().map_err(git_err)?;
    if !t.parent_exists(&view) || view.get(&t.destination).is_some() {
        return Err(ApiError::Conflict(
            "base changed or destination exists".into(),
        ));
    }
    Ok(())
}

fn advertise(view: &walgit_git::RefView, t: &Ticket) -> Result<Response, ApiError> {
    if !t.parent_exists(view) {
        return Err(ApiError::Forbidden);
    }
    let mut buf = Vec::new();
    pktline::encode_text(&mut buf, "# service=git-receive-pack\n");
    pktline::encode_flush(&mut buf);
    // Stock receive-pack advertises capabilities on a zero ID for an empty
    // namespace. Only the authorized parent and an existing destination may
    // be disclosed. In particular, never advertise main to a research push.
    let destination = view.get(&t.destination);
    let mut refs = t
        .base
        .as_ref()
        .zip(t.base_ref.as_ref())
        .into_iter()
        .chain(destination.as_ref().map(|tip| (tip, &t.destination)));
    let first = refs.next().map_or_else(
        || format!("{} capabilities^{{}}", "0".repeat(40)),
        |(id, name)| format!("{id} {name}"),
    );
    pktline::encode_text(
        &mut buf,
        &format!("{first}\0report-status ofs-delta object-format=sha1 agent=openswarm/1\n"),
    );
    for (id, name) in refs {
        pktline::encode_text(&mut buf, &format!("{id} {name}\n"));
    }
    pktline::encode_flush(&mut buf);
    let mut res = text_response(
        "application/x-git-receive-pack-advertisement",
        no_cache_headers(),
        buf,
    );
    res.headers_mut().insert(
        "cache-control",
        HeaderValue::from_static("private, no-store"),
    );
    Ok(res)
}

async fn admit(t: &Ticket, payload: &Value) -> Result<(), ApiError> {
    let unavailable = || ApiError::ServiceUnavailable("admission unavailable".into());
    let origin = env::var("SWARM_APP_URL").map_err(|_| unavailable())?;
    let path = "/internal/git/admit";
    let now = chrono::Utc::now().timestamp();
    let body = payload.to_string();
    if body.len() > 128 * 1024 {
        return Err(ApiError::PayloadTooLarge);
    }
    let sig = mac(
        "SWARM_ADMISSION_KEY",
        format!("{now}\n{path}\n{body}").as_bytes(),
    )?;
    let started = std::time::Instant::now();
    let res = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|_| unavailable())?
        .post(format!("{origin}{path}"))
        .header("Content-Type", "application/json")
        .header("X-Swarm-Time", now)
        .header(
            "X-Swarm-Signature",
            hex::encode(sig.finalize().into_bytes()),
        )
        .body(body)
        .send()
        .await
        .map_err(|_| unavailable())?;
    tracing::info!(push=%t.push,status=%res.status(),elapsed_ms=started.elapsed().as_millis(),"mission admission");
    if res.status().is_client_error() {
        let body: Value = res.json().await.unwrap_or_default();
        let reason = body["error"]
            .as_str()
            .filter(|s| s.len() <= 64 && s.bytes().all(|b| b.is_ascii_lowercase() || b == b'_'))
            .unwrap_or("admission_rejected");
        return Err(ApiError::BadRequest(reason.to_owned()));
    }
    if !res.status().is_success() {
        return Err(unavailable());
    }
    let approval: Value = res.json().await.map_err(|_| unavailable())?;
    if approval != json!({"approved":t.push,"tip":t.tip,"tree":payload["tree"]}) {
        return Err(ApiError::Forbidden);
    }
    Ok(())
}

// Read the reverse audit page from the same synchronized view as the forward
// scan. A missing ref has an explicit null oid. Never infer absence from a gap
// in the forward page, which has an independent cursor.
fn audit_checks(view: &walgit_git::RefView, names: &Value) -> Result<Vec<Value>, ApiError> {
    let names = names
        .as_array()
        .filter(|names| names.len() <= 17)
        .ok_or(ApiError::Forbidden)?;
    let mut checked = Vec::with_capacity(names.len());
    for value in names {
        let name = value.as_str().ok_or(ApiError::Forbidden)?;
        if name != "refs/heads/main" && !name.strip_prefix("refs/swarm/c/").is_some_and(oid) {
            return Err(ApiError::Forbidden);
        }
        checked.push(json!({"name":name,"oid":view.get(name)}));
    }
    Ok(checked)
}

async fn internal(st: &AppState, req: Request, repos: &str) -> Result<Response, ApiError> {
    let (parts, body) = req.into_parts();
    let path = parts.uri.path();
    let bytes = to_bytes(body, 2048)
        .await
        .map_err(|_| ApiError::PayloadTooLarge)?;
    let body = std::str::from_utf8(&bytes).map_err(|_| ApiError::Forbidden)?;
    let ts = parts
        .headers
        .get("x-swarm-time")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<i64>().ok())
        .ok_or(ApiError::Forbidden)?;
    let sig = parts
        .headers
        .get("x-swarm-signature")
        .and_then(|v| hex::decode(v.as_bytes()).ok())
        .ok_or(ApiError::Forbidden)?;
    if chrono::Utc::now().timestamp().abs_diff(ts) > 60 {
        return Err(ApiError::Forbidden);
    }
    mac("SWARM_RPC_KEY", format!("{ts}\n{path}\n{body}").as_bytes())?
        .verify_slice(&sig)
        .map_err(|_| ApiError::Forbidden)?;
    let data: Value = serde_json::from_str(body).map_err(|_| ApiError::Forbidden)?;
    if path == "/_events/notify" {
        if !repos.split(',').any(|r|data==json!({"key":format!("{}repos/{r}/manifest.pb",env::var("SWARM_PREFIX").unwrap_or_default())})) {
            return Err(ApiError::Forbidden)
        }
        return crate::bridge::http_notify(st, &HeaderMap::new(), Body::from(bytes)).await;
    }
    let repo = data["repo"].as_str().ok_or(ApiError::Forbidden)?;
    if !repos.split(',').any(|r| repo == r) {
        return Err(ApiError::Forbidden);
    }
    let h = open_repo(st, &repo.parse().map_err(|_| ApiError::Forbidden)?, false).await?;
    if path == "/_swarm/snapshot" {
        let tip = data["tip"]
            .as_str()
            .filter(|v| oid(v))
            .ok_or(ApiError::Forbidden)?
            .to_owned();
        let base = match data.get("base") {
            Some(Value::Null) => None,
            Some(Value::String(id)) if oid(id) && id != &tip => Some(id.clone()),
            _ => return Err(ApiError::Forbidden),
        };
        let guard = h.sync().await.map_err(wal_err)?;
        let view = h.local().ref_view().map_err(git_err)?;
        let published = |id: &str| view.get(&format!("refs/swarm/c/{id}")).as_deref() == Some(id);
        if !published(&tip) || !base.as_deref().is_none_or(published) {
            return Err(ApiError::Forbidden);
        }
        let policy = data.get("filePolicy").cloned();
        let allowed: Option<Vec<String>> =
            serde_json::from_value(data["files"].clone()).map_err(|_| ApiError::Forbidden)?;
        let root = h.local().path().to_path_buf();
        let result = tokio::task::spawn_blocking(move || {
            let q = Quarantine::new(&root)?;
            snapshot(
                &q,
                &tip,
                base.as_deref(),
                allowed.as_deref(),
                policy.as_ref(),
                &mut HashSet::new(),
            )
        })
        .await
        .map_err(|_| ApiError::Internal("snapshot".into()))?
        .map_err(|_| ApiError::BadRequest("invalid snapshot".into()))?;
        drop(guard);
        return Ok(Json(result).into_response());
    }
    let guard = h.sync_refs().await.map_err(wal_err)?;
    if path == "/_swarm/ref" {
        let name = data["ref"].as_str().ok_or(ApiError::Forbidden)?;
        let value = h.local().ref_view().map_err(git_err)?.get(name);
        return Ok(Json(json!({"repo":repo,"ref":name,"oid":value})).into_response());
    }
    if path == "/_swarm/audit" {
        let after = data["after"].as_str().unwrap_or("");
        let view = h.local().ref_view().map_err(git_err)?;
        let checked = audit_checks(&view, &data["check"])?;
        let refs = h.local().refs_arc().map_err(git_err)?;
        let offset = refs.refs.partition_point(|r| r.name.as_str() <= after);
        let page: Vec<_> = refs
            .refs
            .iter()
            .skip(offset)
            .take(100)
            .map(|r| json!({"name":r.name,"oid":r.oid}))
            .collect();
        let manifest = h.manifest();
        drop(guard);
        let from = data["from"].as_u64().unwrap_or(1).max(manifest.min_seq);
        let end = (from.saturating_add(99)).min(manifest.head_seq);
        let mut events = Vec::new();
        if end >= from {
            let entries = h.read_log(from, Some(end)).await.map_err(wal_err)?;
            crate::events::refs_from_entries(h.id(), &entries, &mut events);
        }
        return Ok(Json(
            json!({"repo":repo,"checked":checked,"refs":page,"events":events,"through":end,"head":manifest.head_seq}),
        )
        .into_response());
    }
    drop(guard);
    let compact = crate::ops::compact_repo(
        &h,
        crate::ops::CompactRequest {
            force: false,
            rebuild_base: false,
        },
        &crate::ops::noop_log,
    )
    .await
    .map_err(|_| ApiError::Internal("compaction failed".into()))?;
    let checkpoint = if h.checkpoint_due().is_some() {
        Some(h.write_checkpoint().await.map_err(wal_err)?.seq)
    } else {
        None
    };
    Ok(Json(json!({"compact":compact,"checkpoint":checkpoint})).into_response())
}

struct Stage {
    _scratch: tempfile::TempDir,
    pack: walgit_git::IngestedPack,
    payload: Value,
}

struct Quarantine {
    dir: tempfile::TempDir,
    started: Instant,
}

impl Quarantine {
    fn new(repo: &Path) -> Checked<Self> {
        // Same filesystem as the ODB so that promotion is a rename. Nothing
        // inside this directory is visible to an upload-pack reader.
        let dir = tempfile::Builder::new()
            .prefix("swarm-stage-")
            .tempdir_in(repo)?;
        let root = dir.path();
        fs::create_dir_all(root.join("objects/pack"))?;
        fs::create_dir_all(root.join("objects/info"))?;
        fs::create_dir(root.join("refs"))?;
        fs::write(root.join("HEAD"), "ref: refs/heads/main\n")?;
        fs::write(
            root.join("objects/info/alternates"),
            format!("{}\n", repo.join("objects").canonicalize()?.display()),
        )?;
        Ok(Self {
            dir,
            started: Instant::now(),
        })
    }

    fn git(&self, args: &[&str], input: &[u8]) -> Checked<Vec<u8>> {
        ensure!(
            self.started.elapsed() < Duration::from_secs(20),
            "quarantine deadline"
        );
        let path = self.dir.path();
        let mut cmd = Command::new("/usr/local/bin/swarm-git");
        cmd.env_clear()
            .env("PATH", "/usr/bin")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_NO_REPLACE_OBJECTS", "1")
            .env("GIT_DIR", path)
            .env("GIT_ALLOW_PROTOCOL", "")
            .current_dir(path)
            .args([
                "-c",
                "core.hooksPath=/dev/null",
                "-c",
                "core.deltaBaseCacheLimit=8m",
            ])
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = cmd.spawn()?;
        let sent = child
            .stdin
            .take()
            .context("missing stdin")?
            .write_all(input);
        let output = child.wait_with_output()?;
        sent?;
        ensure!(output.status.success(), "git refused {}", args[0]);
        Ok(output.stdout)
    }

    fn size(&self, id: &str) -> Checked<usize> {
        ensure!(oid(id));
        Ok(
            std::str::from_utf8(&self.git(&["cat-file", "-s", id], &[])?)?
                .trim()
                .parse()?,
        )
    }

    fn read(&self, kind: &str, id: &str, max: usize) -> Checked<Vec<u8>> {
        ensure!(self.size(id)? <= max);
        ensure!(self.git(&["cat-file", "-t", id], &[])? == format!("{kind}\n").as_bytes());
        let bytes = self.git(&["cat-file", kind, id], &[])?;
        let mut hasher = sha1::Sha1::new();
        hasher.update(format!("{kind} {}\0", bytes.len()));
        hasher.update(&bytes);
        ensure!(hex::encode(hasher.finalize()) == id);
        Ok(bytes)
    }
}

fn stage_pack(repo: &Path, bytes: &[u8], t: &Ticket) -> Checked<Stage> {
    ensure!(bytes.len() >= 32 && bytes.starts_with(b"PACK"));
    let count = u32::from_be_bytes(bytes[8..12].try_into()?) as usize;
    ensure!(count > 0 && count <= t.objects);
    let trailer = bytes.len() - 20;
    ensure!(sha1::Sha1::digest(&bytes[..trailer])[..] == bytes[trailer..]);
    let q = Quarantine::new(repo)?;
    let result = q.git(
        &[
            "index-pack",
            "--stdin",
            "--fix-thin",
            "--strict",
            "--rev-index",
            "--threads=1",
            "--max-input-size=5242880",
        ],
        bytes,
    )?;
    let hash = std::str::from_utf8(&result)?
        .split_whitespace()
        .last()
        .context("index-pack")?;
    ensure!(oid(hash));
    let checksum = gix_hash::ObjectId::from_hex(hash.as_bytes())?;
    let pack_path = q.dir.path().join(format!("objects/pack/pack-{hash}.pack"));
    let idx_path = pack_path.with_extension("idx");
    let idx = fs::read(&idx_path)?;
    let index = String::from_utf8(q.git(&["show-index"], &idx)?)?;
    let mut submitted = HashSet::new();
    let mut expanded = 0;
    let mut fixed = 0;
    for line in index.lines() {
        let mut fields = line.split_whitespace();
        let offset: usize = fields.next().context("offset")?.parse()?;
        let id = fields.next().context("object")?;
        // --fix-thin appends trusted delta bases where the original trailer
        // was. They still count towards scratch/expansion limits.
        if offset < trailer {
            ensure!(submitted.insert(id.to_owned()));
        } else {
            fixed += 1;
            ensure!(fixed <= count);
        }
        let size = q.size(id)?;
        ensure!(size <= t.blob);
        expanded += size;
        ensure!(expanded <= t.expanded);
    }
    ensure!(submitted.len() == count && submitted.remove(&t.tip));
    let mut payload = snapshot(
        &q,
        &t.tip,
        t.base.as_deref(),
        Some(&t.files),
        t.file_policy.as_ref(),
        &mut submitted,
    )?;
    ensure!(submitted.is_empty());
    payload["repo"] = json!(t.repo);
    payload["push"] = json!(t.push);
    payload["bytes"] = json!(bytes.len());
    let pack = walgit_git::IngestedPack {
        checksum,
        pack_size: pack_path.metadata()?.len(),
        idx_size: idx.len() as u64,
        pack_path,
        idx_path,
        object_count: (count + fixed) as u64,
    };
    Ok(Stage {
        _scratch: q.dir,
        pack,
        payload,
    })
}

fn commit_tree<'a>(commit: &'a str, base: Option<&str>) -> Checked<&'a str> {
    let headers = commit.split_once("\n\n").context("headers")?.0;
    let mut lines = headers.lines();
    let tree = lines
        .next()
        .and_then(|s| s.strip_prefix("tree "))
        .context("tree")?;
    ensure!(oid(tree));
    if let Some(parent) = base {
        ensure!(lines.next() == Some(format!("parent {parent}").as_str()));
    }
    ensure!(lines.next().is_some_and(|s| s.starts_with("author ")));
    ensure!(lines.next().is_some_and(|s| s.starts_with("committer ")));
    ensure!(lines.next().is_none() && !commit.contains('\0'));
    Ok(tree)
}

// The signed restore endpoint uses exactly the same non-checkout reader as
// admission. Its response is bound to the permanent ref, parent, tree and tip.
fn snapshot(
    q: &Quarantine,
    tip: &str,
    base: Option<&str>,
    allowed: Option<&[String]>,
    policy: Option<&Value>,
    submitted: &mut HashSet<String>,
) -> Checked<Value> {
    let commit = String::from_utf8(q.read("commit", tip, 16 * 1024)?)?;
    let tree = commit_tree(&commit, base)?;
    let raw = q.read("tree", tree, 4096)?;
    submitted.remove(tree);
    if let Some(policy) = policy {
        let payload =
            json!({"tip":tip,"base":base,"tree":hex::encode(Sha256::digest(&raw)),"commit":commit});
        return research::snapshot(
            q,
            &raw,
            allowed.context("control files")?,
            submitted,
            payload,
            policy,
        );
    }
    let mut entries = raw.as_slice();
    let mut files = BTreeMap::new();
    let mut total = 0;
    while !entries.is_empty() {
        let nul = entries.iter().position(|b| *b == 0).context("entry")?;
        let name = std::str::from_utf8(&entries[..nul])?
            .strip_prefix("100644 ")
            .context("mode")?;
        ensure!(
            valid_name(name)
                && allowed.is_none_or(|names| names.iter().any(|f| f == name))
                && !files.contains_key(name)
        );
        let id = hex::encode(entries.get(nul + 1..nul + 21).context("blob")?);
        entries = &entries[nul + 21..];
        submitted.remove(&id);
        let text = String::from_utf8(q.read("blob", &id, 16 * 1024)?)?;
        total += text.len();
        ensure!(total <= 32 * 1024);
        files.insert(name, text);
    }
    ensure!(files.contains_key("swarm.json"));
    Ok(
        json!({"tip":tip,"base":base,"tree":hex::encode(Sha256::digest(&raw)),"files":files,"commit":commit}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use walgit_git::{Ref, RefSnapshotData, RefView};

    #[test]
    fn commits_have_the_authorized_parent_count_and_identity() {
        let tree = "a".repeat(40);
        let parent = "b".repeat(40);
        let make = |parents: &str| {
            format!("tree {tree}\n{parents}author Author\ncommitter Committer\n\nMessage")
        };
        let root = make("");
        let child = make(&format!("parent {parent}\n"));
        let merge = make(&format!("parent {parent}\nparent {tree}\n"));
        assert_eq!(commit_tree(&root, None).unwrap(), tree);
        assert!(commit_tree(&root, Some(&parent)).is_err());
        assert_eq!(commit_tree(&child, Some(&parent)).unwrap(), tree);
        assert!(commit_tree(&child, None).is_err());
        assert!(commit_tree(&child, Some(&tree)).is_err());
        assert!(commit_tree(&merge, Some(&parent)).is_err());
        assert!(commit_tree(&merge, None).is_err());
    }

    #[tokio::test]
    async fn fresh_push_exposes_no_parent_or_main() {
        let tip = "b".repeat(40);
        let grant = json!({
            "aud":"walgit:create", "repo":"test/tracklets", "push":"push", "actor":1,
            "base":null, "baseRef":null, "tip":tip, "destination":format!("refs/swarm/c/{tip}"),
            "exp":123, "pack":100, "blob":100, "expanded":100, "objects":5, "record":16384,
            "files":["swarm.json"], "agent":"agent", "attempt":"attempt",
            "generation":1, "action":"publish"
        });
        let mut t: Ticket = serde_json::from_value(grant.clone()).unwrap();
        assert!(t.valid_parent());
        for key in ["base", "baseRef"] {
            let mut incomplete = grant.clone();
            incomplete.as_object_mut().unwrap().remove(key);
            assert!(serde_json::from_value::<Ticket>(incomplete).is_err());
        }
        let mut view = RefView::new(Arc::new(RefSnapshotData {
            refs: vec![Ref {
                name: "refs/heads/main".into(),
                oid: "a".repeat(40),
                peeled: String::new(),
            }],
            head_target: "refs/heads/main".into(),
        }));
        let bytes = to_bytes(advertise(&view, &t).unwrap().into_body(), 1024)
            .await
            .unwrap();
        let data = String::from_utf8_lossy(&bytes);
        assert!(data.contains(&format!("{} capabilities^{{}}\0report-status", "0".repeat(40))));
        assert!(!data.contains("refs/"));
        view.set(&t.destination, tip.clone());
        let bytes = to_bytes(advertise(&view, &t).unwrap().into_body(), 1024)
            .await
            .unwrap();
        assert!(String::from_utf8_lossy(&bytes).contains(&t.destination));
        t.base = Some("a".repeat(40));
        assert!(!t.valid_parent());
        t.base_ref = Some("refs/heads/main".into());
        assert!(!t.valid_parent());
        t.base_ref = Some(format!("refs/swarm/c/{}", "a".repeat(40)));
        assert!(t.valid_parent());
        assert!(advertise(&view, &t).is_err());
    }

    #[test]
    fn only_a_maintainer_can_advance_instructions_and_only_participants_can_publish() {
        use walgit_proto::v1::{RefTransaction, RefUpdate};
        let policy = crate::policy::parse_document(include_bytes!("policy.json")).unwrap();
        let allows = |actor: &str, name: &str, old: &str, new: &str, force: bool| {
            let txn = RefTransaction {
                updates: vec![RefUpdate {
                    name: name.into(),
                    old_oid: old.into(),
                    new_oid: new.into(),
                    ..Default::default()
                }],
                ..Default::default()
            };
            crate::policy::evaluate(&policy, actor, &txn, |_| force).any_allowed()
        };
        let editor = "instruction-maintainer";
        let owner = "owner-1";
        let main = "refs/heads/main";
        let old = "a".repeat(40);
        let new = "b".repeat(40);
        let research = format!("refs/swarm/c/{new}");
        assert!(allows(editor, main, &old, &new, false));
        assert!(!allows(editor, main, &old, &new, true));
        assert!(!allows(editor, main, &old, "", false));
        assert!(!allows(editor, &research, "", &new, false));
        assert!(!allows(editor, &research, &old, &new, false));
        assert!(!allows(owner, main, &old, &new, false));
        assert!(!allows(owner, main, "", &new, false));
        assert!(allows(owner, &research, "", &new, false));
        assert!(!allows(owner, &research, &old, &new, false));
    }

    #[test]
    fn audit_reads_exact_names_and_distinguishes_absence() {
        let main = "a".repeat(40);
        let missing = format!("refs/swarm/c/{}", "b".repeat(40));
        let view = RefView::new(Arc::new(RefSnapshotData {
            refs: vec![Ref {
                name: "refs/heads/main".into(),
                oid: main.clone(),
                peeled: String::new(),
            }],
            head_target: "refs/heads/main".into(),
        }));
        let names = json!(["refs/heads/main", missing]);
        let checked = audit_checks(&view, &names).unwrap();
        assert_eq!(checked[0], json!({"name":"refs/heads/main","oid":main}));
        assert_eq!(checked[1], json!({"name":missing,"oid":null}));
        assert!(audit_checks(&view, &json!([])).unwrap().is_empty());
        assert!(audit_checks(&view, &json!(["HEAD"])).is_err());
        assert!(audit_checks(&view, &json!(["refs/swarm/c/short"])).is_err());
        assert!(audit_checks(&view, &json!(vec!["refs/heads/main"; 18])).is_err());
    }

    #[test]
    fn replay_budget_is_bounded_and_expires() {
        let mut budgets = Budgets::default();
        let now = Instant::now();
        for _ in 0..30 {
            assert!(budgets.charge(Principal::Owner(1), 10, now));
        }
        assert!(!budgets.charge(Principal::Owner(1), 1, now));
        assert!(budgets.charge(Principal::Owner(2), 1, now));
        assert!(budgets.charge(Principal::Owner(1), 10, now + Duration::from_secs(60)));
    }

    #[tokio::test]
    async fn scoped_discovery_is_independent_of_unrelated_refs() {
        let base = "a".repeat(40);
        let tip = "b".repeat(40);
        let t = Ticket {
            aud: "walgit:create".into(),
            repo: "test/tracklets".into(),
            push: String::new(),
            actor: 1,
            base_ref: Some(format!("refs/swarm/c/{base}")),
            base: Some(base.clone()),
            destination: format!("refs/swarm/c/{tip}"),
            tip: tip.clone(),
            exp: i64::MAX,
            pack: 5 * MIB,
            blob: 2 * MIB,
            expanded: 20 * MIB,
            objects: 64,
            record: 16384,
            files: vec![],
            file_policy: None,
            agent: String::new(),
            attempt: String::new(),
            generation: 1,
            action: "publish".into(),
        };
        let mut baseline = None;
        for count in [1_002, 10_002, 100_002] {
            let start = Instant::now();
            let mut refs: Vec<_> = (1..count - 1)
                .map(|n| Ref {
                    name: format!("refs/swarm/c/{n:040x}"),
                    oid: format!("{n:040x}"),
                    peeled: String::new(),
                })
                .collect();
            refs.push(Ref {
                name: "refs/heads/main".into(),
                oid: "f".repeat(40),
                peeled: String::new(),
            });
            refs.push(Ref {
                name: t.base_ref.clone().unwrap(),
                oid: base.clone(),
                peeled: String::new(),
            });
            refs.sort_by(|x, y| x.name.cmp(&y.name));
            let mut view = RefView::new(Arc::new(RefSnapshotData {
                refs,
                head_target: "refs/heads/main".into(),
            }));
            let setup = start.elapsed();
            let mut timings = Vec::new();
            for _ in 0..200 {
                let start = Instant::now();
                let res = advertise(&view, &t).unwrap();
                timings.push(start.elapsed());
                assert_eq!(res.headers()["cache-control"], "private, no-store");
                let bytes = to_bytes(res.into_body(), 1024).await.unwrap();
                assert_eq!(baseline.get_or_insert(bytes.clone()), &bytes);
            }
            let cold = timings[0];
            timings.sort();
            println!(
                "refs={count} setup={setup:?} first={cold:?} p95={:?} bytes={}",
                timings[189],
                baseline.as_ref().unwrap().len()
            );
            view.set(&t.destination, tip.clone());
            let bytes = to_bytes(advertise(&view, &t).unwrap().into_body(), 1024)
                .await
                .unwrap();
            assert!(String::from_utf8_lossy(&bytes).contains(&t.destination));
            view.remove(t.base_ref.as_ref().unwrap());
            assert!(advertise(&view, &t).is_err());
        }
    }
}
