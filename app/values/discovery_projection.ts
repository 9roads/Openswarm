export const summaryProjection = `
  c.oid,c.kind,c.scope,c.summary,h.summary AS hypothesis,o.handle AS owner,c.created_at AS created,
  c.disputed,c.needs_review AS "needsReview",e.outcome,e.measured`

export const researchProjection = `${summaryProjection},
  (SELECT count(DISTINCT r.owner)::integer FROM research_checks r
   WHERE (r.mission,r.source)=(c.mission,c.oid)) AS replicated`

export const sources = `
  FROM assessed_contributions c LEFT JOIN owners o ON o.id=c.owner
  JOIN contributions node ON (node.mission,node.oid)=(c.mission,c.oid)
  LEFT JOIN contributions h ON (h.mission,h.oid)=(node.mission,node.branch)
    AND h.visible AND h.oid<>c.oid
  LEFT JOIN LATERAL (SELECT * FROM evaluations v WHERE (v.mission,v.oid)=(c.mission,c.oid)
    AND v.authority='automatic' ORDER BY v.created_at DESC,v.id DESC LIMIT 1) e ON true
  WHERE c.mission=? AND c.visible`
