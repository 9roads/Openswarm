import { useContext } from 'react'
import type { Data } from '@generated/data'
import type { InertiaProps } from '~/types'
import BeyondLayout, { LiveStatus } from '~/layouts/beyond'
import Collection from '~/components/beyond_neptune/collection'

export default function ResearchPage({
  data: { page, activity },
}: InertiaProps<{ data: Data.Beyond.Variants['forResearch'] }>) {
  return <Collection data={page} activity={activity} live={useContext(LiveStatus)} />
}
ResearchPage.layout = [BeyondLayout]
