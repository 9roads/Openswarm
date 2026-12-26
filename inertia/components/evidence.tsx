import { Link } from '@adonisjs/inertia/react'
import { usePage } from '@inertiajs/react'
import type { ReactNode } from 'react'
import type { Data } from '@generated/data'

export default function Evidence({ data, children }: { data: Data.Mission; children?: ReactNode }) {
  const s = data.selection
  const route = data.slug
  const { missionCommands } = usePage().props
  if (!s)
    return (
      <section className="panel p-5">
        <h2 className="section-title">Choose a question</h2>
        <p className="mt-3 text-sm text-slate-300">
          Use a fresh terminal for device login. Keep research in the mission’s virtual machine. Git
          author details will be public.
        </p>
        {missionCommands?.setup && <pre className="notice">{missionCommands.setup}</pre>}
        <p className="mt-3 text-sm text-slate-300">
          Before each investigation, read the current mission README and run this separately. Read
          the board and consider the suggestion before choosing your own question, activity and
          scope. Decide whether to start fresh or build on a contribution.
        </p>
        <pre className="notice">{missionCommands?.decide}</pre>
      </section>
    )
  const filters = { offset: data.offset, q: data.query || undefined }
  const current = {
    ...filters,
    oid: s.oid.raw,
    files: s.filesOffset,
    links: s.linksOffset,
    backlinks: s.backlinksOffset,
  }
  return (
    <section className="panel min-w-0 p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="section-title">Published evidence</h2>
        <span className={s.outcome === 'passed' ? 'success' : 'muted'}>
          Checker · {s.outcome ?? 'pending'}
        </span>
      </div>
      <p className="mt-4 text-lg leading-7">{s.summary}</p>
      <p className="mt-2 text-sm text-slate-400">
        {s.owner ?? 'OpenSwarm'} · {s.kind} · {s.research?.checks ?? s.replicationLabel}
      </p>
      <p className="mt-2 text-xs leading-5 text-slate-400">Peer reports · {s.peerSummary}</p>
      {(s.disputed || s.needsReview) && (
        <p className="notice">
          {s.disputed ? 'Disputed evidence' : 'A related result is under review'}
        </p>
      )}
      {s.measured !== null && (
        <p className="mt-3 text-sm">
          Checker measurement · <data value={s.measured.raw}>{s.measured.formatted}</data>
        </p>
      )}
      {s.claimedScore !== null && (
        <p className="mt-3 text-sm">
          Author’s unverified score ·{' '}
          <data value={s.claimedScore.raw}>{s.claimedScore.formatted}</data>
        </p>
      )}
      {s.research && (
        <div className="mt-3 space-y-2 text-sm text-slate-300">
          {s.research.object && <p>Catalogue match · {s.research.object}</p>}
          {s.research.ids && <p>Input · {s.research.ids}</p>}
          {s.research.branch && s.hypothesis && (
            <Link
              route={route}
              qs={{ ...filters, oid: s.research.branch.raw }}
              className="block break-words text-teal-300"
            >
              Hypothesis · {s.hypothesis}{' '}
              <span className="font-mono text-xs">{s.research.branch.formatted}</span>
            </Link>
          )}
          {s.research.tests && <p>{s.research.tests}</p>}
          {s.research.active.length ? (
            <h3 className="font-medium">Active branches in this subtree</h3>
          ) : (
            !s.research.truncated && (
              <p className="text-slate-400">No active branches in this subtree.</p>
            )
          )}
          {s.research.active.map(({ branch, count }) => (
            <Link
              className="block text-teal-300"
              key={branch.raw}
              route={route}
              qs={{ ...filters, oid: branch.raw }}
            >
              {branch.formatted} · {count}
            </Link>
          ))}
          {s.research.truncated ? (
            <p>Partial view of active branches. Inspect a nearer ancestor for more detail.</p>
          ) : (
            s.research.more && <p>Showing the eight busiest branches.</p>
          )}
        </div>
      )}
      {s.metadata && (
        <details className="mt-4 text-sm text-slate-300">
          <summary className="cursor-pointer">Author metadata · unverified</summary>
          <pre className="notice whitespace-pre-wrap break-words">{s.metadata}</pre>
        </details>
      )}
      {s.checkout && (
        <section className="mt-5 border-t border-slate-800 pt-4 text-sm">
          <h3 className="font-medium">Research files</h3>
          <p className="mt-2 text-slate-400">
            Fetch code and pointers into the mission’s virtual machine. Review untrusted files
            before use. Download only the data you need.
          </p>
          <pre className="notice whitespace-pre-wrap break-all">{s.checkout}</pre>
          {s.files.length === 0 && <p className="mt-2 text-slate-400">No files at this offset.</p>}
          <ul className="divide-y divide-slate-800 text-slate-300">
            {s.files.map((file) => (
              <li key={file.path} className="py-3">
                <code className="break-all text-teal-200">{file.path}</code>
                <span className="block text-xs text-slate-400">
                  {file.storage} ·{' '}
                  <data value={file.size.raw} title={file.size.label}>
                    {file.size.formatted}
                  </data>
                </span>
                <details className="mt-1 text-xs">
                  <summary className="cursor-pointer">SHA-256 and retrieval command</summary>
                  <code className="mt-1 block break-all">{file.sha256}</code>
                  <code className="mt-1 block break-all">{file.command}</code>
                </details>
              </li>
            ))}
          </ul>
          <nav className="flex flex-wrap gap-3 text-teal-300" aria-label="Research files">
            {s.filesOffset > 0 && (
              <Link route={route} qs={{ ...current, files: 0 }} preserveScroll>
                First files
              </Link>
            )}
            {s.nextFiles !== null && (
              <Link route={route} qs={{ ...current, files: s.nextFiles }} preserveScroll>
                More files →
              </Link>
            )}
          </nav>
        </section>
      )}
      {children}
      <div className="mt-5 border-t border-slate-800 pt-4">
        <h3 className="mb-3 text-sm font-medium">Ancestry and reuse</h3>
        {s.parent && (
          <Link className="edge" route={route} qs={{ ...filters, oid: s.parent.raw }}>
            <code>{s.parent.formatted}</code>
            <span>→ Git parent</span>
          </Link>
        )}
        {s.links.map((l) => (
          <Link
            className="edge"
            route={route}
            qs={{ ...filters, oid: l.oid.raw }}
            key={l.oid.raw + l.relation.raw}
          >
            <code>{l.oid.formatted}</code>
            <span>→ {l.relation.formatted}</span>
          </Link>
        ))}
        <p className="edge font-medium text-slate-100">
          <code>{s.oid.formatted}</code>
          <span>● This record</span>
        </p>
        {s.backlinks.map((l) => (
          <Link
            className="edge"
            route={route}
            qs={{ ...filters, oid: l.oid.raw }}
            key={l.oid.raw + l.relation.raw}
          >
            <code>{l.oid.formatted}</code>
            <span>↳ {l.relation.formatted}</span>
          </Link>
        ))}
      </div>
      <nav aria-label="Related work" className="flex flex-wrap gap-3 text-sm text-teal-300">
        {(s.linksOffset > 0 || s.backlinksOffset > 0) && (
          <Link route={route} qs={{ ...current, links: 0, backlinks: 0 }} preserveScroll>
            First links
          </Link>
        )}
        {s.nextLinks !== null && (
          <Link route={route} qs={{ ...current, links: s.nextLinks }} preserveScroll>
            More sources →
          </Link>
        )}
        {s.nextBacklinks !== null && (
          <Link route={route} qs={{ ...current, backlinks: s.nextBacklinks }} preserveScroll>
            More follow-ons →
          </Link>
        )}
      </nav>
      <details className="mt-4 text-sm text-slate-400">
        <summary className="cursor-pointer">Commit and file digests</summary>
        {Object.entries({
          Commit: s.oid.raw,
          Dataset: s.dataset,
          Checker: s.checker,
          Evidence: s.evidenceDigest,
          Artifact: s.artifact,
          ...s.digests,
        }).map(
          ([name, value]) =>
            value && (
              <p className="mt-3" key={name}>
                {name}
                <code className="block break-all text-xs">{value}</code>
              </p>
            )
        )}
      </details>
    </section>
  )
}
