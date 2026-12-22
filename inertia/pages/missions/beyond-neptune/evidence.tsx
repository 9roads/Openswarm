import type { Data } from '@generated/data'
import type { InertiaProps } from '~/types'
import BeyondLayout from '~/layouts/beyond'
import Evidence from '~/components/beyond_neptune/evidence'

export default function EvidencePage({
  data: { page },
}: InertiaProps<{ data: Data.Beyond.Variants['forEvidence'] }>) {
  return page.view === 'evidence' ? (
    <Evidence key={page.entry.oid} data={page} />
  ) : (
    <>
      <h1>Report unavailable</h1>
      <p>This report isn’t in the public research board.</p>
    </>
  )
}
EvidencePage.layout = [BeyondLayout]
