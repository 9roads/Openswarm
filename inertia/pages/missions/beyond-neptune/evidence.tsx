import type { Variants } from '~/components/beyond_neptune/types'
import type { InertiaProps } from '~/types'
import BeyondLayout from '~/layouts/beyond'
import Evidence from '~/components/beyond_neptune/evidence'

export default function EvidencePage({
  data: { page },
}: InertiaProps<{ data: Variants['forEvidence'] }>) {
  return page.view === 'evidence' ? (
    <Evidence key={page.entry.oid} data={page} />
  ) : (
    <>
      <h1>Report unavailable</h1>
      <p>This report is not public.</p>
    </>
  )
}
EvidencePage.layout = [BeyondLayout]
