import { closeSync, constants, fstatSync, openSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

export function identifier(value) {
  if (!/^[a-z0-9-]{1,48}$/.test(value ?? ''))
    throw new Error('Use a short lowercase run or reader ID')
  return value
}

// Explicit field selection keeps notices, prompts, local paths and submitted bytes
// out of telemetry. A reader label can be correlated within this run only.
export function journal(directory, runId, reader) {
  const run = identifier(runId)
  const alias = createHash('sha256')
    .update(run + '/' + identifier(reader))
    .digest('hex')
    .slice(0, 16)
  const file = join(directory, 'research-' + alias + '.jsonl')
  const flags = constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | constants.O_NOFOLLOW
  return (action, data = {}) => {
    const graph = action === 'graph' ? data : undefined
    const row = {
      version: 1,
      run,
      reader: alias,
      time: new Date().toISOString(),
      action,
      bytes: Buffer.byteLength(JSON.stringify(data)),
      policy: data.policy,
      activity: data.activity,
      branch: data.branch,
      probability: data.decision?.probability,
      skySearchProbability: data.decision?.skySearchProbability,
      draw: data.decision?.draw,
      suggestion: data.suggestion,
      displayed: (graph?.nodes ?? data.items)?.map(({ oid, id, branch, depth }, i) => ({
        id: oid ?? id,
        rank: i + 1,
        branch,
        depth,
      })),
      root: graph?.root,
      truncated: graph?.truncated,
      edges: graph?.edges?.map(({ source, dependent, relation }) => ({
        source,
        dependent,
        relation,
      })),
      events: data.events?.map(({ seq, type, entity }) => ({ seq, type, entity })),
      active: data.active?.map(({ id }) => id),
      id: data.id,
      base: data.base,
      oid: data.oid,
      source: data.sha256,
      receipt: data.nonce,
      outcome: data.outcome,
      completion: data.completion,
      verdict: data.verdict,
      measured: data.measured,
      links: data.links?.map(({ target, oid, relation }) => ({ target: target ?? oid, relation })),
    }
    const fd = openSync(file, flags, 0o600)
    try {
      const stats = fstatSync(fd)
      if (!stats.isFile()) throw new Error('Expected a regular trace file')
      writeFileSync(fd, JSON.stringify(row) + '\n')
      if (stats.size >= 1024 * 1024) renameSync(file, file + '.previous')
    } finally {
      closeSync(fd)
    }
  }
}
