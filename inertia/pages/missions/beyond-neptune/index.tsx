import type { Overview } from '~/components/beyond_neptune/types'
import type { InertiaProps } from '~/types'
import BeyondLayout from '~/layouts/beyond'
import Progress from '~/components/beyond_neptune/progress'

export default function ProgressPage({
  data: { page, activity },
}: InertiaProps<{ data: Overview }>) {
  return <Progress data={page} activity={activity} />
}
ProgressPage.layout = [BeyondLayout]
