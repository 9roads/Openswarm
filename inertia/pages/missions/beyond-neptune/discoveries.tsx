import type { Variants } from '~/components/beyond_neptune/types'
import type { InertiaProps } from '~/types'
import BeyondLayout from '~/layouts/beyond'
import Collection from '~/components/beyond_neptune/collection'

export default function DiscoveriesPage({
  data: { page },
}: InertiaProps<{ data: Variants['forDiscoveries'] }>) {
  return <Collection data={page} />
}
DiscoveriesPage.layout = [BeyondLayout]
