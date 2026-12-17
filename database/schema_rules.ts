import { type SchemaRules } from '@adonisjs/lucid/types/schema_generator'

export default {
  tables: {
    contribution_embeddings: { skipColumns: ['embedding'] },
    contributions: { skipColumns: ['search'] },
  },
  types: { jsonb: { tsType: 'Record<string, unknown>', decorators: [{ name: '@column' }] } },
} satisfies SchemaRules
