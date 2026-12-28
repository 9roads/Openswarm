import type { ResearchGap } from '#types/discovery'

const report = `
  c.oid,node.types,c.scope,c.summary,o.handle AS owner,c.created_at AS created,
  c.disputed,c.needs_review AS "needsReview",e.outcome,e.measured`

const checks = `
  (SELECT count(DISTINCT r.owner)::integer FROM research_checks r
   WHERE (r.mission,r.source)=(c.mission,c.oid)) AS replicated`

export const summaryProjection = `${report},h.summary AS hypothesis`
export const researchProjection = `${summaryProjection},${checks}`
export const graphProjection = `${report},${checks},
  CASE WHEN node.branch=c.oid THEN c.oid ELSE h.oid END AS branch`

export const sources = `
  FROM assessed_contributions c LEFT JOIN owners o ON o.id=c.owner
  JOIN contributions node ON (node.mission,node.oid)=(c.mission,c.oid)
  LEFT JOIN contributions h ON (h.mission,h.oid)=(node.mission,node.branch)
    AND h.visible AND h.oid<>c.oid
  LEFT JOIN LATERAL (SELECT * FROM evaluations v WHERE (v.mission,v.oid)=(c.mission,c.oid)
    AND v.authority='automatic' ORDER BY v.created_at DESC,v.id DESC LIMIT 1) e ON true
  WHERE c.mission=? AND c.visible`

// Facts shared by filtered searches and branch histories. A contribution can
// have several open questions, unlike the board's single reason for a pick.
export const gaps = {
  untested: `c.kind='hypothesis' AND NOT EXISTS (
    SELECT 1 FROM edges l WHERE (l.mission,l.source)=(c.mission,c.oid)
      AND l.relation='tests' AND l.tested_at IS NOT NULL)`,
  conflicting: "c.disputed OR c.needs_review OR c.kind='dispute'",
  inactive: `c.kind='hypothesis' AND NOT EXISTS (
    SELECT 1 FROM research_intents a WHERE (a.mission,a.branch)=(c.mission,c.oid))`,
  unverified: `c.kind IN ('result','failure','correction') AND NOT EXISTS (
    SELECT 1 FROM research_checks r WHERE (r.mission,r.source)=(c.mission,c.oid))`,
} satisfies Record<ResearchGap, string>
export const gapProjection = `array_remove(ARRAY[${Object.entries(gaps)
  .map(([name, condition]) => `CASE WHEN ${condition} THEN '${name}' END`)
  .join(',')}],NULL) AS gaps`
