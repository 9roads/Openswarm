import vine from '@vinejs/vine'
import { pageFields } from '#validators/discovery'
import { objectId } from '#validators/publication'

// Discovery grouping is independent of the pinned simulation checker.
export const membershipValidator = vine.create({ discovery: objectId.clone() })
export const observationPageValidator = vine.create({
  observationOffset: pageFields.offset.clone(),
})
