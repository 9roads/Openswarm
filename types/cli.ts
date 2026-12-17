export type Attempt = {
  id: string
  base: string
  generation: number
  scope: string
  rule?: string
  task?: string
  expiresAt: string
  replayed?: boolean
  outcome: string
}
export type AttemptState = Attempt & {
  pending?: { key: string; tip: string; complete: boolean; id?: string }
}
export type Connection = { api: string; slug: string; url: string; seed: string }

export type Session = { id: string; url: string; offset?: number; uploaded?: boolean }
