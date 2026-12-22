import { useContext } from 'react'
import type { Data } from '@generated/data'
import type { InertiaProps } from '~/types'
import BeyondLayout, { LiveStatus } from '~/layouts/beyond'
import Progress from '~/components/beyond_neptune/progress'

export default function ProgressPage({
  data: { page, activity },
}: InertiaProps<{ data: Data.Beyond }>) {
  return <Progress data={page} activity={activity} live={useContext(LiveStatus)} />
}
ProgressPage.layout = [BeyondLayout]
