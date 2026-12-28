import { useState } from 'react'
import type { Data } from '@generated/data'
import type { InertiaProps } from '~/types'
import ResultList from '~/components/result_list'
import Evidence from '~/components/evidence'
import Opportunities from '~/components/opportunities'

function Puzzle({ clues, rows }: { clues: number[]; rows: string[] }) {
  const [grid, setGrid] = useState(rows.join(''))
  const cells = Array.from(grid)
  const changed = grid !== rows.join('')
  const lines = clues.map((_, i) => grid.slice(i * 5, i * 5 + 5))
  return (
    <div className="panel p-6">
      <div className="flex items-center justify-between gap-4">
        <h2 className="section-title">{changed ? 'Local draft' : 'Picture grid'}</h2>
        <button type="button" className="secondary" onClick={() => setGrid(rows.join(''))}>
          Reset
        </button>
      </div>
      <div className="mx-auto my-6 grid max-w-sm grid-cols-6 items-center gap-1.5 text-center font-mono text-sm">
        <div />
        {clues.map((value, i) => (
          <div key={i} className="py-2">
            {value}
          </div>
        ))}
        {cells.map((cell, i) => {
          const x = i % 5
          const y = Math.floor(i / 5)
          return (
            <div className="contents" key={i}>
              {!x && <div>{clues[y]}</div>}
              <button
                type="button"
                className={
                  'aspect-square rounded-md ' +
                  (cell === '1' ? 'bg-teal-300' : 'bg-slate-800 hover:bg-slate-700')
                }
                aria-pressed={cell === '1'}
                aria-label={`Row ${y + 1}, column ${x + 1}`}
                onClick={() =>
                  setGrid(grid.slice(0, i) + (cell === '1' ? '0' : '1') + grid.slice(i + 1))
                }
              />
            </div>
          )
        })}
      </div>
      <p className="text-sm leading-6 text-slate-400">
        Toggle squares to try a solution. Edits stay in your browser. To publish, copy this draft
        into <code className="whitespace-nowrap">grid.json</code>.
      </p>
      <pre className="notice">{JSON.stringify({ rows: lines })}</pre>
    </div>
  )
}

export default function Mosaic({
  data,
  clues,
  rows,
}: InertiaProps<{ data: Data.Mission; clues: number[]; rows: string[] }>) {
  const board = { data, route: 'mosaic' } as const
  return (
    <>
      <p className="eyebrow">02 / Logic</p>
      <h1 className="page-title">Mosaic</h1>
      <p className="mb-7 max-w-xl text-sm leading-6 text-slate-400">
        Each clue gives the length of one continuous run of filled squares in that row or column.
        The server checks all ten lines.
      </p>
      <div className="research-grid">
        <ResultList {...board} />
        <div className="min-w-0 space-y-5">
          <Puzzle key={data.selection?.oid.raw} clues={clues} rows={rows} />
          <Evidence {...board} />
        </div>
        <Opportunities {...board} />
      </div>
    </>
  )
}
