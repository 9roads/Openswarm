import { type SchemaRules } from '@adonisjs/lucid/types/schema_generator'

export default {
  tables: {
    research_transfers: {
      columns: {
        policy: {
          tsType: 'FilePolicy',
          decorators: [{ name: '@column' }],
          imports: [{ source: '#types/protocol', typeImports: ['FilePolicy'] }],
        },
        manifest: {
          tsType: 'ResearchFile[]',
          decorators: [{ name: '@column' }],
          imports: [{ source: '#types/protocol', typeImports: ['ResearchFile'] }],
        },
      },
    },
    attempts: {
      columns: {
        decision: {
          tsType: 'ExplorationDecision',
          decorators: [{ name: '@column' }],
          imports: [{ source: '#types/protocol', typeImports: ['ExplorationDecision'] }],
        },
      },
    },
    contribution_embeddings: { skipColumns: ['embedding'] },
    contributions: {
      skipColumns: ['search'],
      columns: {
        types: {
          tsType: "ResearchRecord['types']",
          decorators: [{ name: '@column' }],
          imports: [{ source: '#types/protocol', typeImports: ['ResearchRecord'] }],
        },
      },
    },
  },
  types: { jsonb: { tsType: 'Record<string, unknown>', decorators: [{ name: '@column' }] } },
} satisfies SchemaRules
