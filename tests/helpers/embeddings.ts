import type { GoogleGenAIOptions } from '@google/genai'
import { OAuth2Client } from 'google-auth-library'
import db from '@adonisjs/lucid/services/db'
import type Pilot from '#tests/helpers/pilot'
import app from '@adonisjs/core/services/app'
import EmbeddingService from '#services/embedding_service'

export const failures = [
  'unavailable',
  'short',
  'timeout',
  'missing',
  'extra',
  'zero',
  'range',
] as const

// Exercise the SDK, replacing only its HTTP transport. Velocity and speed are
// synonyms here. "Both" has a weaker semantic score but also matches by word.
export default class Embeddings {
  requests: string[][] = []
  failure?: (typeof failures)[number]
  during?: () => Promise<void>

  async seed(summaries: string[], mission = 'tracklets') {
    const rows = summaries.map((summary, i) => ({
      mission,
      oid: i.toString(16).padStart(40, '0'),
      summary,
      kind: 'result',
      types: ['analysis'],
      scope: mission === 'tracklets' ? 'toy-01' : 'diamond',
    }))
    await db.table('contributions').multiInsert(rows)
  }

  async reconcile(f: Pilot) {
    const pass = await f.internal('/internal/reconcile', {})
    pass.assertStatus(200)
    return pass.body().results.find((r: { mission: string }) => r.mission === 'tracklets')
      .embedded as number
  }

  install(provider: 'vertex' | 'gemini' = 'vertex') {
    const fetch: typeof globalThis.fetch = async (url, init) => {
      const request = new Request(url, init)
      const body = (await request.json()) as { requests?: unknown[] }
      const batch = !!body.requests
      const method = batch ? 'batchEmbedContents' : 'embedContent'
      if (provider === 'gemini') {
        if (
          request.url !==
            'https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2:batchEmbedContents' ||
          request.headers.get('x-goog-api-key') !== 'key-fixture' ||
          request.headers.has('authorization')
        )
          throw new Error('Invalid Gemini request')
      } else {
        const endpoint =
          'https://aiplatform.googleapis.com/v1/projects/test-project/locations/global/publishers/google/models/gemini-embedding-2:'
        if (
          request.url !== endpoint + method ||
          request.headers.get('authorization') !== 'Bearer local-fixture'
        )
          throw new Error('Invalid Vertex request')
      }
      const requests = (body.requests ?? [body]) as {
        content: { parts: { text: string }[] }
        embedContentConfig?: { outputDimensionality: number }
        outputDimensionality?: number
      }[]
      const input = requests.map((item) => {
        const config = provider === 'gemini' ? item : item.embedContentConfig
        if (item.content.parts.length !== 1 || config?.outputDimensionality !== 1536)
          throw new Error('Invalid embedding input')
        return item.content.parts[0].text
      })
      this.requests.push(input)
      await this.during?.()
      if (this.failure === 'unavailable') return new Response(null, { status: 429 })
      if (this.failure === 'timeout') throw new DOMException('Timed out', 'AbortError')
      const embeddings = input.map((text) => {
        const [x, y] = text.includes('Both')
          ? [0.8, 0.6]
          : /velocity|^task: search result \| query: speed$/i.test(text)
            ? [1, 0]
            : [0, 1]
        const values = this.failure === 'short' ? [x, y] : [x, y, ...Array(1534).fill(0)]
        return { values }
      })
      if (this.failure === 'missing') embeddings.pop()
      if (this.failure === 'extra') embeddings.push(embeddings[0])
      if (this.failure === 'zero') embeddings[0].values.fill(0)
      if (this.failure === 'range') embeddings[0].values[0] = 2
      return Response.json(batch ? { embeddings } : { embedding: embeddings[0] })
    }
    const authClient = new OAuth2Client()
    authClient.setCredentials({ access_token: 'local-fixture' })
    const client =
      provider === 'gemini'
        ? EmbeddingService.gemini('key-fixture', fetch)
        : EmbeddingService.vertex({
            project: 'test-project',
            location: 'global',
            // The SDK pins google-auth-library 10 while Storage uses 11.
            googleAuthOptions: { authClient } as unknown as GoogleGenAIOptions['googleAuthOptions'],
            httpOptions: { fetch },
          })
    const service = new EmbeddingService(client)
    app.container.swap(EmbeddingService, () => service)
    return () => app.container.restore(EmbeddingService)
  }
}

declare module '@japa/runner/core' {
  interface TestContext {
    embeddings: Embeddings
  }
}
