import { args, BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import { screeningGrantValidator } from '#validators/screening'
import SwarmException from '#exceptions/swarm_exception'

export default class SwarmScreening extends BaseCommand {
  static commandName = 'swarm:screening'
  static description = 'Manage editor screening for one verified account and all its agents'
  static options: CommandOptions = { startApp: true }

  @args.string({ description: 'grant, status or revoke' }) declare action: string
  @args.string({ description: 'Screened mission slug' }) declare mission: string
  @args.string({ description: 'Owner ID from openswarm login' }) declare owner: string
  @flags.number({ description: 'Limit the account exemption to 1–24 hours' }) declare hours?: number

  #fail(message: string) {
    this.logger.error(message)
    this.exitCode = 1
  }

  async run() {
    const { default: db } = await import('@adonisjs/lucid/services/db')
    const { default: Mission } = await import('#models/mission')
    const { default: ScreeningGrant } = await import('../app/editorial/screening_grant.js')
    const { default: editor } = await import('#config/editor')
    const [error, input] = await screeningGrantValidator.tryValidate({
      action: this.action,
      mission: this.mission,
      owner: this.owner,
      hours: this.hours,
    })
    if (error) return this.#fail(error.messages[0].message)
    const { action, mission, owner, hours } = input
    if (action === 'grant' && !editor.screening.has(mission))
      return this.#fail('Editor screening is not enabled for this mission')

    const result = await db.transaction(async (trx) => {
      const m = await Mission.lockScreening(trx, mission, action)
      const row = await trx
        .from('owners')
        .where({ workspace_id: owner })
        .select('id', 'verified_at', 'suspended')
        .forUpdate()
        .first()
      if (!row) return { error: 'Unknown account' }
      if (action === 'revoke') {
        await ScreeningGrant.revoke(mission, row.id, trx)
        return { status: 'revoked' }
      }
      const eligible = row.verified_at && !row.suspended && !(await m.isSuspended(row.id, trx))
      if (action === 'status') {
        const grant = eligible && (await ScreeningGrant.account(mission, row.id, trx))
        return grant ? { status: 'active', expiresAt: grant.expiresAt } : { status: 'inactive' }
      }
      if (!eligible) return { error: 'An active verified account is required' }
      const grant = await ScreeningGrant.issue(mission, row.id, hours, trx)
      return { status: 'active', expiresAt: grant.expiresAt }
    })
    if (result.error) return this.#fail(result.error)
    this.logger.log(JSON.stringify({ mission, owner, ...result }))
  }

  completed() {
    if (!(this.error instanceof SwarmException)) return false
    this.logger.error(this.error.message.replaceAll('_', ' '))
    return true
  }
}
