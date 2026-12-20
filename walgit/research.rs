use super::*;

// SHA-256 of the canonical v1 descriptor in lib/research_tree.ts. Reject
// unknown versions even when the ticket itself has a valid signature.
const DIGEST: &str = "91ada7be3e22a0d4a3feb706d3df045ea836a58e4e9ecea031dbc4f9711bb066";
const ATTRIBUTES: &str = "data/** filter=lfs diff=lfs merge=lfs -text\n";

pub(super) fn supported(value: &Value) -> bool {
    *value == json!({"version":1,"digest":DIGEST})
}

static SECRET: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(
    r#"(?i)-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:AKIA[A-Z\d]{16}|AQ\.[\w-]{32,}|AIza[\w-]{35}|gh[pousr]_[\w]{24,}|github_pat_[\w]{20,}|sk-[\w-]{20,}|oat_[\w-]{10,})|(?:password|api[_-]?key|access[_-]?token)["']?\s*[:=]\s*["']?[^\s"']{8,}"#
).expect("secret pattern")
});

fn component(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("").to_ascii_lowercase();
    name.as_bytes()
        .first()
        .is_some_and(u8::is_ascii_alphanumeric)
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        && !name.ends_with('.')
        && !matches!(stem.as_str(), "con" | "prn" | "aux" | "nul")
        && !((stem.starts_with("com") || stem.starts_with("lpt"))
            && stem.len() == 4
            && (b'1'..=b'9').contains(&stem.as_bytes()[3]))
}

fn path_ok(path: &str, allowed: &[String]) -> bool {
    if path.len() > 240 || SECRET.is_match(path) {
        return false;
    }
    if path == ".gitattributes" {
        return true;
    }
    let parts: Vec<_> = path.split('/').collect();
    let Some((file, parents)) = parts.split_last() else {
        return false;
    };
    let package_file = path.starts_with("research/") && matches!(*file, "__init__.py" | "__main__.py");
    if parts.len() > 5 || !parents.iter().all(|s| component(s)) || !(component(file) || package_file) {
        return false;
    }
    if parts.len() == 1 {
        return valid_name(path) && allowed.iter().any(|name| name == path);
    }
    matches!(parts[0], "research" | "data")
}

fn content(path: &str, text: &str) -> Checked<Option<Value>> {
    if path.starts_with("data/") {
        let pointer = text
            .strip_prefix("version https://git-lfs.github.com/spec/v1\noid sha256:")
            .context("pointer")?;
        let (hash, size) = pointer
            .strip_suffix('\n')
            .context("newline")?
            .split_once("\nsize ")
            .context("fields")?;
        ensure!(
            hash.len() == 64
                && hash
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        );
        let bytes: usize = size.parse()?;
        ensure!(bytes > 0 && bytes <= 512 * MIB && bytes.to_string() == size);
        return Ok(Some(json!({"oid":hash,"size":bytes})));
    }
    if path == ".gitattributes" {
        ensure!(text == ATTRIBUTES);
    }
    ensure!(
        !text
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
    );
    ensure!(!SECRET.is_match(text));
    let trimmed = text.trim_start_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    ensure!(
        ![
            "https://git-lfs.github.com/",
            "http://git-lfs.github.com/",
            "https://hawser.github.com/",
            "http://hawser.github.com/"
        ]
        .iter()
        .any(|prefix| trimmed
            .strip_prefix("version ")
            .is_some_and(|s| s.starts_with(prefix)))
    );
    Ok(None)
}

pub(super) fn snapshot(
    q: &Quarantine,
    root: &[u8],
    allowed: &[String],
    submitted: &mut HashSet<String>,
    mut payload: Value,
    policy: &Value,
) -> Checked<Value> {
    ensure!(supported(policy));
    let mut files = BTreeMap::new();
    let mut entries = BTreeMap::new();
    let mut work = vec![(String::new(), root.to_vec())];
    let mut total = 0;
    let mut count = 2; // commit and root
    let mut pointers = 0;
    let mut identities = BTreeMap::new();
    while let Some((prefix, raw)) = work.pop() {
        let mut tree = raw.as_slice();
        ensure!(!tree.is_empty());
        let mut names = HashSet::new();
        while !tree.is_empty() {
            count += 1;
            ensure!(count <= 64);
            let nul = tree.iter().position(|b| *b == 0).context("entry")?;
            let (mode, name) = std::str::from_utf8(&tree[..nul])?
                .split_once(' ')
                .context("mode")?;
            let id = hex::encode(tree.get(nul + 1..nul + 21).context("object")?);
            tree = &tree[nul + 21..];
            ensure!(!name.contains('/') && names.insert(name.to_ascii_lowercase()));
            let path = format!("{prefix}{name}");
            submitted.remove(&id);
            if mode == "40000" {
                ensure!(path.len() < 240 && prefix.matches('/').count() < 4 && component(name));
                ensure!(!prefix.is_empty() || matches!(name, "research" | "data"));
                work.push((format!("{path}/"), q.read("tree", &id, 8192)?));
                continue;
            }
            ensure!(mode == "100644" && path_ok(&path, allowed) && entries.len() < 24);
            let control = allowed.contains(&path);
            let max = if control {
                16 * 1024
            } else if path.starts_with("data/") {
                160
            } else {
                128 * 1024
            };
            let text = String::from_utf8(q.read("blob", &id, max)?)?;
            total += text.len();
            ensure!(total <= MIB);
            let mut entry = json!({"path":path,"mode":mode,"blob":id,"bytes":text.len(),"sha256":hex::encode(Sha256::digest(text.as_bytes()))});
            if let Some(lfs) = content(&path, &text)? {
                pointers += 1;
                ensure!(pointers <= 4);
                let old = identities.insert(lfs["oid"].to_string(), lfs["size"].clone());
                ensure!(old.is_none_or(|size| size == lfs["size"]));
                entry["lfs"] = lfs;
            }
            if control {
                ensure!(text.len() >= 2);
                files.insert(path.clone(), text);
            }
            entries.insert(path, entry);
        }
    }
    ensure!(files.contains_key("swarm.json") && entries.contains_key(".gitattributes"));
    payload["filePolicy"] = policy.clone();
    payload["manifest"] = json!(entries.into_values().collect::<Vec<_>>());
    payload["files"] = json!(files);
    ensure!(serde_json::to_vec(&payload)?.len() <= 127 * 1024);
    Ok(payload)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shared_research_file_policy() {
        let allowed = vec!["swarm.json".to_string(), "observation.json".to_string()];
        let fixtures: Vec<(String, String, bool)> =
            serde_json::from_str(include_str!("research-tests.json")).unwrap();
        for (path, text, expected) in fixtures {
            assert_eq!(
                path_ok(&path, &allowed) && content(&path, &text).is_ok(),
                expected,
                "{path}"
            );
        }
    }
}
