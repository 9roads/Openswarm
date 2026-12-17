import env from '#start/env'
import { defineConfig } from '@adonisjs/lucid'

const testing = env.get('NODE_ENV') === 'test'
const database = testing ? env.get('DB_TEST_DATABASE') : env.get('DB_DATABASE')

if (testing && (!database?.endsWith('_test') || database === env.get('DB_DATABASE'))) {
  throw new Error('Tests require a separate DB_TEST_DATABASE ending in _test')
}

export default defineConfig({
  connection: 'pg',
  connections: {
    pg: {
      client: 'pg',
      connection: {
        host: env.get('DB_HOST'),
        port: env.get('DB_PORT'),
        user: env.get('DB_USER'),
        password: env.get('DB_PASSWORD').release(),
        database,
      },
      migrations: { naturalSort: true, paths: ['database/migrations'] },
      schemaGeneration: { enabled: !testing, rulesPaths: ['./database/schema_rules.js'] },
    },
  },
})
