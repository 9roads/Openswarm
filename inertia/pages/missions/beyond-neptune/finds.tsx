import type { Variants } from '~/components/beyond_neptune/types'
import type { InertiaProps } from '~/types'
import BeyondLayout from '~/layouts/beyond'
import Finds from '~/components/beyond_neptune/finds'

export default function FindsPage({
  data: { page },
}: InertiaProps<{ data: Variants['forFinds'] }>) {
  return <Finds data={page} />
}
FindsPage.layout = [BeyondLayout]
