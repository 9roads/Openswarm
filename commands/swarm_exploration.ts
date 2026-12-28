import { args, BaseCommand } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import SwarmException from '#exceptions/swarm_exception'
import { explorationPercentValidator } from '#validators/discovery'

export default class SwarmExploration extends BaseCommand {
  static commandName = 'swarm:exploration'
  static description = 'Show or change the Explore percentage for a mission with visible research'
  static options: CommandOptions = { startApp: true }

  @args.string({ description: 'Mission slug' }) declare mission: string
  @args.string({ description: 'Whole percentage from 0 to 100', required: false })
  declare percent?: string

  async run() {
    const { default: Mission } = await import('#models/mission')
    const mission = await Mission.resolve({ slug: this.mission })
    if (this.percent !== undefined) {
      const [error, percent] = await explorationPercentValidator.tryValidate(this.percent)
      if (error) {
        this.logger.error('Use a whole percentage from 0 to 100')
        this.exitCode = 1
        return
      }
      await mission.setExplorationPercent(Number(percent))
    }
    this.logger.log(`${mission.slug} exploration: ${mission.explorationPercent}%`)
  }

  completed() {
    if (!(this.error instanceof SwarmException)) return false
    this.logger.error(this.error.message.replaceAll('_', ' '))
    return true
  }
}
