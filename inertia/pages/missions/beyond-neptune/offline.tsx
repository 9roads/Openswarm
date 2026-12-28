import BeyondLayout from '~/layouts/beyond'
import Introduction from '~/components/beyond_neptune/introduction'

export default function Offline() {
  return <Introduction finds={[]} offline />
}
Offline.layout = [BeyondLayout]
