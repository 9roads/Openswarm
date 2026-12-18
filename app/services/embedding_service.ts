import { ApiError, GoogleGenAI, type GoogleGenAIOptions } from '@google/genai'
import { randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import swarm from '#config/swarm'
import { secretPattern } from '#lib/protocol'
import type Mission from '#models/mission'
import { embeddingModel, embeddingDimensions } from '../values/embedding.js'
import { embeddingValidator } from '#validators/embedding'

export default class EmbeddingService {
  static vertex(
    options: Pick<GoogleGenAIOptions, 'project' | 'location' | 'googleAuthOptions' | 'httpOptions'>
  ) {
    return new GoogleGenAI({ ...options, enterprise: true, apiVersion: 'v1' })
  }

  static gemini(apiKey: string, fetch?: typeof globalThis.fetch) {
    return new GoogleGenAI({
      apiKey,
      enterprise: false,
      apiVersion: 'v1beta',
      // Never send the app's key to a workstation-wide SDK endpoint override.
      httpOptions: { baseUrl: 'https://generativelanguage.googleapis.com', fetch },
    })
  }

  static #connect(options: typeof swarm.embeddings) {
    if (!options) return null
    if (options.apiKey) return EmbeddingService.gemini(options.apiKey.release())
    return EmbeddingService.vertex(options)
  }

  static readonly #shared = EmbeddingService.#connect(swarm.embeddings)

  constructor(private client = EmbeddingService.#shared) {}

  async #embed(input: string[], timeout: number) {
    if (!this.client) return null
    try {
      // Gemini Embedding 2 merges plain strings into one multimodal input.
      // Keep one Content per record to preserve the input-to-vector mapping.
      const result = await this.client.models.embedContent({
        model: embeddingModel,
        contents: input.map((text) => ({ parts: [{ text }] })),
        config: {
          outputDimensionality: embeddingDimensions,
          // The Developer API rejects this Vertex-only option even when false.
          autoTruncate: this.client.vertexai ? false : undefined,
          abortSignal: AbortSignal.timeout(timeout),
          httpOptions: { timeout, retryOptions: { attempts: 1 } },
        },
      })
      const { embeddings } = await embeddingValidator.validate(result, {
        meta: { size: input.length },
      })
      return embeddings.map((item) => item.values)
    } catch (error) {
      // Never log provider payloads, queries or credentials.
      logger.warn(
        { status: error instanceof ApiError ? error.status : undefined },
        'Embedding request failed or returned invalid vectors'
      )
      return null
    }
  }

  async query(m: Mission, q: string) {
    if (!this.client || secretPattern.test(q)) return null
    const ready = await db
      .from('contribution_embeddings')
      .where('mission', m.slug)
      .whereNotNull('embedding')
      .select('oid')
      .first()
    if (!ready) return null
    const vectors = await this.#embed(['task: search result | query: ' + q], 2000)
    return vectors?.[0] ?? null
  }

  async batch(m: Mission) {
    if (!this.client) return 0
    const claim = randomUUID()
    const content = "concat_ws(E'\\n',c.scope,c.summary,c.tags)"
    // Commit the lease before calling Gemini. A new lease, a hide or a change
    // of text invalidates this claim even if a late response arrives.
    const { rows }: { rows: { oid: string; title: string; content: string }[] } = await db.rawQuery(
      `
      WITH pending AS (
        SELECT e.mission,e.oid,c.title,${content} AS content
        FROM contribution_embeddings e JOIN contributions c USING (mission,oid)
        JOIN missions m ON m.slug=e.mission
        WHERE e.mission=? AND m.enabled AND c.visible AND c.kind<>'seed'
          AND e.embedding IS NULL AND e.retry_at<=now()
        ORDER BY e.retry_at,e.oid LIMIT 32 FOR UPDATE OF e SKIP LOCKED
      )
      UPDATE contribution_embeddings e SET claim=?,retry_at=now()+interval '5 minutes'
      FROM pending p WHERE (e.mission,e.oid)=(p.mission,p.oid)
      RETURNING e.oid,p.title,p.content`,
      [m.slug, claim]
    )
    const safe = rows.filter((row) => !secretPattern.test(row.title + '\n' + row.content))
    if (!safe.length) return 0
    const vectors = await this.#embed(
      safe.map((row) => `title: ${row.title || 'none'} | text: ${row.content}`),
      15000
    )
    if (!vectors) return 0
    const entries = safe.map(({ oid }, i) => ({ oid, embedding: vectors[i] }))
    const result = await db.rawQuery(
      `
      UPDATE contribution_embeddings e SET embedding=x.embedding::vector, claim=NULL
      FROM jsonb_to_recordset(?::jsonb) AS x(oid text, embedding text)
      WHERE e.mission=? AND e.oid=x.oid AND e.claim=? AND e.retry_at>clock_timestamp()`,
      [JSON.stringify(entries), m.slug, claim]
    )
    return result.rowCount
  }
}
