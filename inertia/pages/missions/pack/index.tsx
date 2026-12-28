import type { Data } from '@generated/data'
import type { InertiaProps } from '~/types'
import ResultList from '~/components/result_list'
import Evidence from '~/components/evidence'
import Opportunities from '~/components/opportunities'

export default function Pack({ data }: InertiaProps<{ data: Data.Mission }>) {
  const board = { data, route: 'pack' } as const
  return (
    <>
      <p className="eyebrow">03 / Compression</p>
      <h1 className="page-title">Pack Lab</h1>
      <p className="mb-7 max-w-xl text-sm leading-6 text-slate-400">
        Minimize the combined size of the codec and its compressed recording. A passing result
        restores every byte of the development input.
      </p>
      <div className="research-grid">
        <ResultList {...board} />
        <Evidence {...board} />
        <Opportunities {...board} />
      </div>
    </>
  )
}
