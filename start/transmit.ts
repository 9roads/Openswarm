import transmit from '@adonisjs/transmit/services/main'
import Mission from '#models/mission'
import MissionPolicy from '#policies/mission_policy'
import { progressChannels } from '../app/values/progress_channels.js'

for (const [slug, channel] of Object.entries(progressChannels)) {
  transmit.authorize(channel, async ({ bouncer }) => {
    const mission = await Mission.resolve({ slug })
    return bouncer.with(MissionPolicy).allows('view', mission)
  })
}
