import transmit from '@adonisjs/transmit/services/main'
import Mission from '#models/mission'
import MissionPolicy from '#policies/mission_policy'
import { progressChannels } from '#start/mission_features'

for (const [slug, channel] of progressChannels) {
  transmit.authorize(channel, async ({ bouncer }) => {
    const mission = await Mission.resolve({ slug })
    return bouncer.with(MissionPolicy).allows('view', mission)
  })
}
