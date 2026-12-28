import type { HttpContext } from '@adonisjs/core/http'
import { schemaValidator } from '#validators/schema'
import { recordValidator } from '#validators/publication'
import { proposalValidator } from '#validators/proposal'
import SwarmException from '#exceptions/swarm_exception'

export default class SchemasController {
  async index({ mission, response }: HttpContext) {
    response.header('Cache-Control', 'no-store')
    const { schemas, files, scopes } = await mission.service()
    return {
      schemas: ['contribution', ...(schemas?.names ?? [])],
      files,
      scopes,
      usage: 'openswarm mission schema NAME [VARIANT] --json',
    }
  }

  async show({ mission, params, request, response }: HttpContext) {
    response.header('Cache-Control', 'no-store')
    const name = params.name
    const { variant } = await request.validateUsing(schemaValidator)
    const service = await mission.service()
    if (name !== 'contribution' || variant) {
      const description = service.schemas?.describe(name, variant)
      if (!description) throw new SwarmException('unknown_schema', 404)
      return { name, variant, ...description }
    }
    // Vine caches its schema. Keep each mission's restrictions local to this response.
    const schema = structuredClone(recordValidator.toJSONSchema())
    const properties = schema.properties!
    properties.scope = { enum: service.scopes }
    if (service.schemas?.omitScore) delete properties.score
    const proposal = structuredClone(proposalValidator.toJSONSchema())
    const metadata = proposal.properties!.metadata
    if (typeof metadata === 'object') metadata.additionalProperties = true
    schema.if = { properties: { types: { contains: { const: 'hypothesis' } } } }
    schema.then = { properties: proposal.properties, required: proposal.required }
    return {
      name,
      file: 'swarm.json',
      schema,
      rules: [
        'Use hypothesis, verification, dispute or other alone. Do not combine failure with correction.',
        'For a hypothesis, describe the difference and a test in metadata. On a base commit, link the closest work with builds_on.',
        'Use tests to link a result or failure to a hypothesis. Use corrects for corrections, refutes for disputes and exactly one verifies for an exact repeat.',
        'Use distinct target and relation pairs. Give full lowercase commit IDs and explain each link.',
        'Keep optional metadata to 3072 bytes and four levels. Put detailed evidence in research files where allowed.',
      ],
      example: {
        v: 1,
        types: ['analysis'],
        scope: service.scopes[0],
        summary: 'The result survived all three control runs.',
        links: [],
      },
    }
  }
}
