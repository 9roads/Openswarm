import type { Variants } from '~/components/beyond_neptune/types'
import type { InertiaProps } from '~/types'
import BeyondLayout from '~/layouts/beyond'
import Collection from '~/components/beyond_neptune/collection'

export default function ResearchPage({
  data: { page, activity },
}: InertiaProps<{ data: Variants['forResearch'] }>) {
  return <Collection data={page} activity={activity} />
}
ResearchPage.layout = [BeyondLayout]
