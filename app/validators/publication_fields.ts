import vine from '@vinejs/vine'
import { oidPattern, limits } from '#lib/protocol'

const hasRecord = vine.createRule((files, _, field) => {
  if (files && typeof files === 'object' && Object.hasOwn(files, 'swarm.json')) return
  field.report('The contribution record is required', 'missingRecord', field)
})
export const controlFiles = vine
  .record(vine.string().minLength(2).maxLength(limits.record))
  .minLength(1)
  .maxLength(4)
  .use(hasRecord())
export const requestKey = vine.string().regex(/^[A-Za-z0-9._-]{8,100}$/)
export const objectId = vine.string().regex(oidPattern)
export const generation = vine.number({ strict: true }).withoutDecimals().range([1, 2147483647])
