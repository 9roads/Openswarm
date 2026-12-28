import type { Variants } from '~/components/beyond_neptune/types'
import type { InertiaProps } from '~/types'
import BeyondLayout from '~/layouts/beyond'
import History from '~/components/beyond_neptune/history'

export default function HistoryPage({
  data: { page },
}: InertiaProps<{ data: Variants['forHistory'] }>) {
  return <History data={page} />
}
HistoryPage.layout = [BeyondLayout]
