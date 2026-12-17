import { existsSync, readdirSync } from 'node:fs'
import env from '#start/env'
import { defineConfig } from '@adonisjs/lucid'

const testing = env.get('NODE_ENV') === 'test'
const database = testing ? env.get('DB_TEST_DATABASE') : env.get('DB_DATABASE')

if (testing && (!database?.endsWith('_test') || database === env.get('DB_DATABASE'))) {
  throw new Error('Tests require a separate DB_TEST_DATABASE ending in _test')
}

const root = new URL('../missions/', import.meta.url)
const missionPaths = readdirSync(root, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(new URL(entry.name + '/migrations/', root)))
  .map((entry) => 'missions/' + entry.name + '/migrations')
  .sort()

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
      pool: { min: 0, max: env.get('NODE_ENV') === 'production' ? 5 : 10 },
      migrations: { naturalSort: true, paths: ['database/migrations', ...missionPaths] },
      schemaGeneration: { enabled: !testing, rulesPaths: ['./database/schema_rules.js'] },
    },
  },
})
