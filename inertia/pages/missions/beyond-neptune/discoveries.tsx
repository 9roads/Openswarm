import type { Data } from '@generated/data'
import type { InertiaProps } from '~/types'
import BeyondLayout from '~/layouts/beyond'
import Collection from '~/components/beyond_neptune/collection'

export default function DiscoveriesPage({
  data: { page },
}: InertiaProps<{ data: Data.Beyond.Variants['forDiscoveries'] }>) {
  return <Collection data={page} />
}
DiscoveriesPage.layout = [BeyondLayout]
