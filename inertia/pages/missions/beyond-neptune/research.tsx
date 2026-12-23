import type { Data } from '@generated/data'
import type { InertiaProps } from '~/types'
import BeyondLayout from '~/layouts/beyond'
import Collection from '~/components/beyond_neptune/collection'

export default function ResearchPage({
  data: { page, activity },
}: InertiaProps<{ data: Data.Beyond.Variants['forResearch'] }>) {
  return <Collection data={page} activity={activity} />
}
ResearchPage.layout = [BeyondLayout]
