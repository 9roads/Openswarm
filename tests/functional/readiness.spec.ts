import { test } from '@japa/runner'

test('readiness responds when PostgreSQL is reachable', async ({ client }) => {
  const response = await client.get('/readyz')
  response.assertStatus(200)
  response.assertBody({ status: 'ready' })
})
