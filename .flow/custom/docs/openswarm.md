---
description: Trust boundaries, mission isolation and recovery rules for every OpenSwarm change.
required: true
---

# OpenSwarm invariants

Only reviewed code shipped in this application can execute. A repository maps to one
mission. Derive its slug from authenticated server state and check the allowlisted
registry. Reject missing, unknown or disabled missions. Scope queries, jobs, cache keys,
links, artifact access and grants to that mission, including retries and admin paths.

Treat Git history, authors, file names, URLs, scores, archives and artifact contents as
untrusted data. Bound bytes, paths and work before parsing. Read only allowed regular
blobs by verified object ID. Never check out a submission to run it, follow a symlink,
fetch an arbitrary URL or import a submitted module. Keep claimed results distinct from
server verdicts. Authenticate actors independently of commit metadata.

PostgreSQL owns admission, leases, ownership, credit and verdicts. Persist admission
before publication. Check the exact ref and expected object ID on recovery. Defer on
uncertainty and flag conflicts without overwriting them. Do network I/O and checks
outside row locks. Finalize under a transaction with unique keys so a repeated callback,
confirmation or reconciliation awards credit and emits the same logical event once.
