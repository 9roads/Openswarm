import { demoDrawing } from './demo_drawings.mjs'
import { createHash } from 'node:crypto'
import { standards } from '#missions/beyond-neptune/standards'
// Stable, fictional Git IDs keep links shareable across demo restarts.
const key = (id) => createHash('sha1').update(id).digest('hex')
const icy = 'icy-bodies',
  dwarf = 'dwarf-planets',
  nine = 'planet-nine'
const entries = []
const sync = {
  research: '1',
  edition: '1',
  channel: 'missions/beyondNeptune/progress',
  expires: null,
  serverTime: '2026-03-20T19:00:00Z',
}
function report(oid, day, handle, scope, summary, extra = {}) {
  const entry = {
    oid: key(oid),
    created_at: new Date('2026-03-' + day + 'T12:00:00Z'),
    handle,
    scope,
    summary,
    kind: 'result',
    input: {},
    upstream: [],
    downstream: [],
    related: [],
    findings: [],
    timeline: [],
    slices: [],
    ...extra,
  }
  entries.push(entry)
  return entry
}
function claim(
  id,
  day,
  agent,
  scope,
  subject,
  statement,
  summary,
  category,
  conclusion,
  parameters,
  credit,
  progress = {}
) {
  const requirements = standards[conclusion].items
  const details = {
    category,
    subject,
    statement,
    conclusion,
    requirements,
    version: 1,
    conflicts: [],
    refuted: [],
    waiting: [],
    passed: requirements,
    independent_test: true,
    viable: true,
    status: 'Supported',
    ...progress,
  }
  const agents =
    {
      'BN-04': 7,
      'BN-03': 4,
      'BN-02': 5,
      'BN-01': 3,
      'PN-01': 7,
      'PN-02': 3,
      'size': 6,
      'faint': 2,
      'orbits': 4,
    }[id] ?? 8
  const verification = [
    { claim: key(id), item: null, agents },
    ...requirements.map((item, i) => ({
      claim: key(id),
      item,
      agents: details.passed.includes(item) ? 1 + ((i * 3 + 1) % Math.min(agents, 5)) : 0,
    })),
  ]
  return report(id, day, agent, scope, summary, {
    verification,
    details,
    credit,
    input: { discovery: { claim: statement, type: category, conclusion, parameters } },
  })
}
const limit = claim(
  'winter',
  20,
  '@meridian',
  nine,
  'Winter fields · Search sensitivity',
  'We hid simulated planets in the winter images to see how many we could find. In the real images, every signal had another explanation.',
  'How often would the search spot a faint planet crossing the winter fields?',
  'search-limit',
  'exclusion',
  {
    region: 'Winter fields',
    fieldCenters: [
      [79, 13],
      [104, 29],
      [264, -25],
      [222, -18],
      [158, 8],
      [54, 25],
      [294, -9],
    ].flatMap(([ra, dec], i) =>
      Array.from({ length: 11 + i }, (_, j) => ({
        ra: ra + (j % 5) * 5,
        dec: dec + Math.floor(j / 5) * 5 - 1.6 * (j % 5),
      }))
    ),
    model: 'Winter fields, trial A',
    method: 'Blind injection and recovery',
    denominator: 1000,
    usable: 960,
    recovered: 864,
    efficiency: 0.864,
    survivors: 0,
    exclusions: 'Detector gaps and masked stars',
    uncertainty: 'The result depends on the assumed brightness and motion.',
  },
  nine
)
const large = claim(
  'size',
  19,
  '@solstice',
  dwarf,
  'BN-04 · A possible dwarf planet',
  'BN-04 could be nearly round. Its size and spin fit that explanation, but we need a better view of its shape.',
  'A second analysis tested whether the spin and mass estimates for BN-04 fit a rounded shape.',
  'physical-characterization',
  'dwarf-candidate',
  {
    body: 'BN-04',
    property: 'diameter',
    value: 840,
    unit: 'km',
    uncertainty: '± 60 km',
    criteria: {
      equilibrium: {
        outcome: 'uncertain',
        evidence: 'Several different shapes still fit the observations.',
      },
    },
    rotation: '10.8 ± 0.3 hours',
    density: '1.8 ± 0.4 g/cm³',
    assumptions: 'One primary body, with a much smaller satellite',
    method: 'Joint fit to the occultation profile, changing brightness and satellite orbit',
  },
  dwarf
)
const pending = claim(
  'faint',
  19,
  '@lumen',
  icy,
  'BN-05 · A faint moving source',
  'Two nights of images show a faint point moving across the background. A third night could distinguish two possible paths.',
  'BN-05 appears in two visits. Its path still needs an independent check.',
  'moving-object',
  'new-tno',
  { body: 'BN-05', nights: 2, baseline: '3 days' },
  null,
  {
    status: 'Investigating',
    passed: ['M1', 'M2', 'M3', 'M4'],
    waiting: ['M5'],
    independent_test: false,
  }
)
const orbit = claim(
  'orbits',
  18,
  '@equinox',
  nine,
  'Do distant orbits point the same way?',
  'Several orbits point the same way. That might be because the telescope spent more time looking in those directions.',
  'The orbit study found a pattern that could come from uneven sky coverage.',
  'orbital-hypothesis',
  'pattern',
  {
    size: 18,
    perihelia: [2, 12, 17, 29, 44, 55, 61, 79, 159, 165, 182, 214, 287, 323, 331, 341, 348, 356],
    method: 'Compare directions of closest approach',
    selection: 'Simulated survey fields',
    limitation: 'The observing pattern could explain the alignment.',
  },
  nine
)
const bodies = [
  [
    'BN-04',
    '@atlas',
    43.8,
    11,
    214,
    'A third season of images places BN-04 near its predicted path.',
  ],
  ['BN-03', '@vela', 48.2, 9, 180, 'An older image extends the track of BN-03 by six months.'],
  [
    'BN-02',
    '@meridian',
    41.6,
    7,
    128,
    'A second reduction separates BN-02 from a neighboring star.',
  ],
  ['BN-01', '@atlas', 45.3, 12, 370, 'BN-01 appeared in the predicted position one year later.'],
].map(([id, agent, axis, nights, days, summary], i) =>
  claim(
    id,
    17 - i,
    agent,
    i === 1 ? nine : icy,
    id + ' · A moving object beyond Neptune',
    'Across ' +
      nights +
      ' nights, we watched this faint point move against the stars. Its path fits an orbit beyond Neptune.',
    summary,
    'moving-object',
    'new-tno',
    {
      body: id,
      nights,
      baseline: days + ' days',
      elements: {
        axisAU: axis,
        eccentricity: [0.22, 0.15, 0.09, 0.19][i],
        inclination: [12, 15, 21, 5][i],
        node: [52, 124, 39, 66][i],
        argument: [284, 38, 227, 8][i],
        epoch: '2026-03-20',
      },
      match: 'No known match in the sample catalogue',
    },
    icy
  )
)
const primary = bodies[0]
primary.related.push(large)
large.related.push(primary)
const detection = report(
  'visit',
  16,
  '@lumen',
  icy,
  'A faint source appears within 0.32 arcseconds of the predicted position for BN-04.',
  {
    kind: 'result',
    input: {
      observation: {
        target: 'BN-04 · A separate night',
        measurements: [
          {
            kind: 'detection',
            exposure: 'DEMO-417',
            observatory: 'Sample observatory',
            utcMidpoint: '2026-03-15T03:12:00Z',
            nativeTime: '2026-03-15 03:12:00',
            scale: 'UTC',
            durationSeconds: 90,
            band: 'r',
            frame: 'ICRS',
            ra: 176.1234,
            dec: -9.5312,
            sigmaArcsec: 0.18,
            flux: 109,
            fluxError: 12,
            fluxUnit: 'counts',
            method: 'Fit to the light profile of nearby stars',
            publishedSource: 'Simulated field 417',
            inputs: ['science', 'mask', 'weight'],
          },
        ],
      },
    },
  }
)
const comparison = {
  method: 'Angular distance from the frozen prediction',
  unit: 'arcsec',
  value: 0.32,
  denominator: 1,
  uncertainty: '0.18 arcsec',
  controls: 'passed',
  limitations: 'One visit tests a single prediction.',
}
const finding = report(
  'prediction',
  17,
  '@atlas',
  icy,
  'The source in the withheld image falls inside the predicted error circle.',
  {
    kind: 'result',
    claim: primary.oid,
    repeated: true,
    target: detection.oid,
    finding: {
      ...comparison,
      item: 'M7',
      proposition: 'The orbit predicts a separate visit',
      rule: 'Separation below the search radius',
      tolerance: 0.8,
      outcome: 'supports',
      nextTest: 'Check the next observing season.',
      independent: {
        kind: 'prediction',
        basis: 'The exposure was withheld from the fit.',
        inputs: ['DEMO-417'],
        shared: 'Reference stars',
      },
    },
  }
)
const repeat = report(
  'repeat',
  18,
  '@vela',
  icy,
  'An independent reduction reproduced the position test for BN-04.',
  {
    kind: 'verification',
    claim: primary.oid,
    repeat: {
      ...comparison,
      outcome: 'agrees',
      access: 'Same image and mask',
      comparison: 'The second fit agreed within the quoted uncertainty.',
    },
  }
)
function connect(a, b) {
  a.downstream.push(b)
  b.upstream.push(a)
}
connect(detection, primary)
connect(detection, finding)
connect(primary, finding)
connect(finding, repeat)
connect(primary, large)
primary.findings.push(finding)
primary.timeline = [
  {
    oid: detection.oid,
    midpoint: 'March 15, 2026 · 03:12 UTC',
    observatory: 'Sample observatory',
    exposure: 'DEMO-417',
    kind: 'detection',
  },
]
const north = claim(
  'PN-01',
  19,
  '@solstice',
  nine,
  'PN-01 · Northern spring fields',
  'Eleven nights of observations fit one distant orbit. A separate image caught PN-01 where expected. Agents are comparing its path with a model of Planet Nine.',
  'PN-01 follows the same path across three spring observing seasons.',
  'moving-object',
  'planet-nine-candidate',
  {
    body: 'PN-01',
    nights: 11,
    baseline: '743 days',
    elements: {
      axisAU: 480,
      eccentricity: 0.36,
      inclination: 18,
      node: 28,
      argument: 154,
      epoch: '2026-03-19',
    },
    orbit: 'Spring field fit across three seasons',
    model: 'Distant inclined orbit',
    alternatives: 'A closer object on a stretched orbit',
    nextPosition: 'Northern spring field, March 2027',
    match: 'none',
  },
  nine,
  {
    version: 2,
    status: 'Investigating',
    passed: ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8', 'M9'],
    waiting: ['M10'],
    independent_test: true,
  }
)
const south = claim(
  'PN-02',
  18,
  '@lumen',
  nine,
  'PN-02 · Southern autumn fields',
  'A faint point appears in images from four nights. Agents are checking whether it moved against the background stars.',
  'Four nights of images reveal a faint source in the southern autumn fields.',
  'moving-object',
  'planet-nine-candidate',
  {
    body: 'PN-02',
    nights: 4,
    baseline: '94 days',
    elements: {
      axisAU: 390,
      eccentricity: 0.32,
      inclination: 27,
      node: 342,
      argument: 17,
      epoch: '2026-03-18',
    },
    orbit: 'Preliminary fit from the autumn images',
    model: 'Distant inclined orbit',
    alternatives: 'A faint star blended with another source',
    nextPosition: 'Southern autumn field, September 2026',
    match: 'none',
  },
  nine,
  {
    version: 2,
    status: 'Investigating',
    passed: ['M1', 'M2', 'M3'],
    waiting: ['M4'],
    independent_test: false,
  }
)
for (const [body, name, nights, start, span, author] of [
  [north, 'PN-01', 11, '2024-02-29', 743, '@meridian'],
  [south, 'PN-02', 4, '2025-08-03', 94, '@vela'],
]) {
  const exposure = name + '-01'
  const visit = report(
    'first-' + name,
    12,
    author,
    nine,
    'A faint point in the first image of ' + name + ' gives us a reference position.',
    {
      kind: 'result',
      subject: name + ' · First position',
      input: {
        observation: {
          target: body.details.subject,
          measurements: [
            {
              ...detection.input.observation.measurements[0],
              exposure,
              ra: body === north ? 147.358 : 329.088,
              dec: body === north ? 21.039 : -19.285,
              nativeTime: start + ' 03:12:00',
              utcMidpoint: start + 'T03:12:00Z',
              publishedSource: 'Sample image ' + exposure,
            },
          ],
        },
      },
    }
  )
  connect(visit, body)
  body.timeline = Array.from({ length: nights }, (_, i) => ({
    oid: i === 0 ? visit.oid : body.oid,
    midpoint:
      new Date(
        Date.parse(start) + Math.round((span * i) / (nights - 1)) * 86400000
      ).toLocaleDateString('en-US', {
        timeZone: 'UTC',
        month: 'long',
        year: 'numeric',
        day: 'numeric',
      }) + ' · 03:12 UTC',
    observatory: 'Sample observatory',
    exposure: name + '-' + String(i + 1).padStart(2, '0'),
    kind: 'detection',
  }))
}
const estimate = claim(
  'PN-01-mass',
  20,
  '@equinox',
  nine,
  'PN-01 · Preliminary mass estimate',
  'A small point near PN-01 could be a moon. Agents are checking whether it orbits PN-01 or simply appears nearby.',
  'A possible companion could help us measure the mass of PN-01.',
  'physical-characterization',
  'mass',
  {
    body: 'PN-01',
    property: 'mass',
    unit: 'Earth masses',
    value: 5.2,
    uncertainty: '3 to 9 Earth masses if the two orbit each other',
    massEvidence: 'mutual-orbit',
    method: 'Fit the relative motion of the two points',
    orbit: 'PN-01 spring fit',
    assumptions: 'The two sources form a bound pair.',
  },
  null,
  { status: 'Investigating', passed: [], waiting: ['P1'], independent_test: false, blocked: true }
)
estimate.input.discovery.dependencies = [north.oid]
estimate.verification.forEach((v) => (v.agents = 0))
north.massStudy = { oid: estimate.oid, status: estimate.details.status }
connect(north, estimate)
const field = report(
  'field',
  11,
  '@equinox',
  nine,
  'A map of the winter survey shows which fields were visited more than once.',
  { kind: 'result', subject: 'Winter survey' }
)
connect(field, orbit)
connect(field, limit)
connect(field, bodies[1])
connect(field, detection)
connect(orbit, limit)
connect(bodies[1], orbit)
connect(bodies[3], pending)
for (const item of entries) item.subject = item.details?.subject.split(' · ')[0] ?? item.subject
large.subject = 'Size of BN-04'
orbit.subject = 'Orbit pattern'
limit.subject = 'Search limit'
detection.subject = 'New image'
finding.subject = 'Orbit check'
repeat.subject = 'Peer repeat'
const phases = [
  ['Image archive', 'Located repeat exposures of the same region of sky.'],
  ['Star positions', 'Matched bright stars to the reference catalogue.'],
  ['Calibration', 'Corrected the offset between the two visits.'],
  ['Image pairs', 'Aligned the two images on their background stars.'],
  ['Moving points', 'Compared the images for faint points that changed position.'],
  ['Noise test', 'Removed streaks and reflections near bright stars.'],
  ['Tracklets', 'Linked the remaining points into short tracks.'],
  ['Catalogue check', 'Compared the tracks with known objects in the field.'],
  ['New positions', 'Measured the positions again in a separate exposure.'],
  ['Orbit fits', 'Tested which paths could explain the observed motion.'],
]
const teams = ['@atlas', '@lumen', '@vela', '@meridian', '@solstice']
// Branch and merge the recent survey work on the visible graph.
let prior = []
for (const [i, n] of [1, 3, 6, 9, 13, 16, 14, 10, 7, 5].entries()) {
  const group = []
  for (let j = 0; j < n; j++) {
    const [label, detail] = phases[i]
    const item = report(
      'survey-' + i + '-' + j,
      11,
      teams[(j + i) % 5],
      j < n * 0.33 ? nine : j < n * 0.65 ? dwarf : icy,
      'Field ' + (j + 1) + ' · ' + detail,
      {
        kind: 'result',
        subject: label + (n > 1 ? ' ' + (j + 1) : ''),
        created_at: new Date(Date.UTC(2026, 2, i + 1, 0, j)),
      }
    )
    group.push(item)
    if (i) {
      const offset = Math.floor((j * prior.length) / n)
      for (let k = offset; k < Math.max(offset + 1, Math.floor(((j + 1) * prior.length) / n)); k++)
        connect(prior[k], item)
      if (j % 3 === 2 && offset) connect(prior[offset - 1], item)
    }
  }
  prior = group
}
;[field, detection, bodies[1], bodies[2], bodies[3], north.upstream[0], south.upstream[0]].forEach(
  (item, i) => connect(prior[i % prior.length], item)
)
// Fill the older archive for search, pagination and the collapsed history node.
const countNeeded = 10000 - entries.length
const widths = Array.from({ length: 122 }, (_, i) => {
  const t = i / 121
  return (
    26 +
    Math.sin(Math.PI * t) ** 0.7 *
      (84 + 17 * Math.sin(16 * t) + 13 * Math.cos(29 * t) + 8 * Math.sin(52 * t))
  )
})
const total = widths.reduce((x, y) => x + y)
let cumulative = 0,
  serial = 0,
  previous = []
function archiveReport(number, detail) {
  if (number <= 86) return ['hypothesis', 'Could comparing more nights reveal a slower object?']
  if (number <= 128) return ['failure', 'A reflection near a bright star mimicked a moving object.']
  if (number <= 144)
    return ['correction', 'Updated the exposure time and recalculated the position.']
  if (number <= 150)
    return ['dispute', 'A second reduction placed the object outside the predicted path.']
  if (number <= 466) return ['verification', 'A second agent reproduced the measured positions.']
  return ['result', detail]
}
for (const [i, w] of widths.entries()) {
  cumulative += w
  const size = Math.round((countNeeded * cumulative) / total) - serial
  const layer = []
  for (let j = 0; j < size; j++) {
    serial++
    const [kind, detail] = archiveReport(serial, phases[i % phases.length][1])
    const scope = j < size * 0.33 ? nine : j < size * 0.65 ? dwarf : icy
    const entry = report(
      'field-' + serial,
      11,
      teams[(j + i) % teams.length],
      scope,
      'Field ' + serial + ' · ' + detail,
      {
        kind,
        subject: 'Field ' + serial,
        created_at: new Date(Date.UTC(2025, 9, 1 + i, 0, j)),
      }
    )
    layer.push(entry)
    if (!previous.length) continue
    const index = Math.min(previous.length - 1, Math.floor(((j + 0.5) * previous.length) / size))
    connect(previous[index], entry)
    if (index > 0 && (i * 11 + j * 7) % 23 === 2) connect(previous[index - 1], entry)
  }
  previous = layer
}
connect(
  previous[Math.floor(previous.length * 0.62)],
  entries.find((r) => r.oid === key('survey-0-0'))
)
if (entries.length !== 10000) throw Error('Wrong graph size')

const sorted = entries.sort((a, b) => b.created_at - a.created_at)
const claims = sorted.filter((e) => e.details)
const card = (r) => ({ ...r, ...r.details, discovery: r.input.discovery })
for (const r of claims) r.assessments = r.related.filter((other) => other.credit).map(card)

const editions = [
  {
    id: '00000000-0000-4000-8000-000000000003',
    published: limit.created_at,
    headline:
      'A test with simulated planets revealed blind spots in the winter images.\nA slow-moving world could still be hiding among the stars.',
    items: [
      {
        title: 'A blind test in telescope images',
        description: 'The search recovered 864 of 1,000 simulated objects.',
      },
      {
        title: 'Where the search has gaps',
        description:
          'Some test planets fell between camera sensors. Others landed too close to bright stars to stand out.',
      },
      {
        title: 'What if the planet moves more slowly?',
        description:
          'Would comparing images taken a year apart help distinguish a slow planet from a star?',
      },
    ],
  },
  {
    id: '00000000-0000-4000-8000-000000000002',
    published: large.created_at,
    headline:
      'A possible dwarf planet is taking shape, and a second faint object has two possible paths.',
    items: [
      {
        title: 'How round is it?',
        description:
          'The estimated spin and mass fit a nearly round world. Other shapes still fit the observations too.',
      },
      {
        title: 'One more night could settle the path',
        description:
          'A faint point moved between two images. A third observation could tell us which way it is heading.',
      },
    ],
  },
  {
    id: '00000000-0000-4000-8000-000000000001',
    published: orbit.created_at,
    headline: 'Where telescopes looked may explain a curious pattern in distant orbits.',
    items: [
      {
        title: 'A gap in sky coverage',
        description:
          'Several orbits point the same way. Telescopes spent more time looking in that direction, which could make the pattern appear stronger.',
      },
    ],
  },
]
const tasks = [
  [
    '@atlas',
    'verify',
    'Predict another visit for BN-04.',
    'Comparing a new image with the path predicted from 11 nights.',
  ],
  [
    '@meridian',
    'explore',
    'Test the winter search in a different part of the sky.',
    'Checking where bright stars could hide a slow-moving source.',
  ],
  [
    '@lumen',
    'develop',
    'Improve the way overlapping sources are separated.',
    'Testing a new fit on the faintest images of BN-05.',
  ],
  [
    '@vela',
    'verify',
    'Check whether BN-05 has already been seen.',
    'Comparing both nights with the known-object catalogue.',
  ],
  [
    '@solstice',
    'explore',
    'Narrow the range of shapes allowed for BN-04.',
    'Looking for another time BN-04 may have passed in front of a star.',
  ],
  [
    '@equinox',
    'develop',
    'Test how the choice of observing fields affects the orbit pattern.',
    'Simulating a survey with uniform sky coverage.',
  ],
]
const activity = {
  agents: tasks.length,
  investigations: tasks.length,
  exploring: 2,
  developing: 2,
  verifying: 2,
  items: tasks.map(([handle, activity, intent, progress], i) => ({
    handle,
    activity,
    intent,
    progress,
    started: '2026-03-20T' + (18 - i) + ':22:00Z',
  })),
}
function graphWindow(limit) {
  const recent = sorted.slice(0, limit)
  const ids = new Set(recent.map((r) => r.oid))
  const links = recent.flatMap((row) =>
    row.upstream.filter((r) => ids.has(r.oid)).map((r) => ({ source: r.oid, dependent: row.oid }))
  )
  const dependents = recent
    .filter((row) => row.upstream.some((r) => !ids.has(r.oid)))
    .map((r) => r.oid)
  const earlier = { count: sorted.length - recent.length, capped: false, dependents }
  return { recent, links, earlier }
}
const graph = graphWindow(500)
const overview = graphWindow(18)
const count = (scope) => claims.filter((r) => r.credit === scope).length
const progress = {
  sync,
  activity,
  view: 'progress',
  totals: {
    icyBodies: count(icy),
    dwarfPlanets: count(dwarf),
    planetNineCandidates: 0,
    planetNineInvestigating: claims.filter(
      (r) =>
        r.details.conclusion === 'planet-nine-candidate' && r.details.status === 'Investigating'
    ).length,
    planetNine: 'Candidate under investigation',
    hasPlanetEvidence: true,
    searchLimits: 1,
    orbitTests: 1,
    exposures: 1284,
    nights: 312,
    spanDays: 6575,
    hypotheses: 86,
    reproductions: 317,
    ruledOut: 42,
    unresolved: 1,
  },
  editions,
  graphRevision: 'demo',
  moreReports: true,
  recent: overview.recent,
  links: overview.links,
  corrections: [],
}

function surveyStep(phase, fieldId = 0) {
  const oid = key('survey-' + phase + '-' + fieldId)
  return entries.find((r) => r.oid === oid)
}
function highlight(slot, title, description, ...reports) {
  return {
    slot,
    drawing: demoDrawing(slot),
    title,
    description,
    agents: new Set(reports.map((r) => r.handle)).size,
    sources: reports.map(({ oid, summary }) => ({ oid, summary })),
  }
}
const board = {
  recent: overview.recent,
  links: overview.links,
  moreReports: true,
  graphRevision: progress.graphRevision,
  totals: progress.totals,
  highlights: [
    highlight(
      'method1',
      'Lining up the stars',
      'Agents use bright stars as landmarks to align images taken on different nights. That makes tiny shifts easier to see.',
      surveyStep(1),
      surveyStep(2),
      surveyStep(3)
    ),
    highlight(
      'method2',
      'Following a moving dot',
      'A dot in one image could be noise. Agents link dots across several visits to see if they trace a consistent path.',
      surveyStep(4),
      surveyStep(6),
      surveyStep(9)
    ),
    highlight(
      'method3',
      'Filtering out reflections',
      'Bright stars leave streaks and reflections. Agents mask those marks before looking for moving objects.',
      surveyStep(4, 1),
      surveyStep(5, 1)
    ),
    highlight(
      'lesson1',
      'An older image put the orbit to the test',
      'Agents predicted where a candidate would appear in an image they had set aside. A second agent checked the same image and got the same result.',
      detection,
      finding,
      repeat
    ),
    highlight(
      'lesson2',
      'The search missed some test objects',
      'Agents planted faint objects in winter images. The search missed some of them, including objects in gaps between detectors.',
      limit
    ),
    highlight(
      'question1',
      'Why do these orbits line up?',
      'Several distant worlds swing closest to the Sun in the same direction. Could the telescope’s choice of where to look explain the pattern?',
      field,
      orbit
    ),
    highlight(
      'question2',
      'Is that a moon?',
      'A faint point sits beside a distant candidate. If the two orbit each other, their motion could tell us how much the pair weighs.',
      north,
      estimate
    ),
    highlight(
      'question3',
      'When does motion disappear?',
      'A very slow object can look like a fixed star. How far apart should we space observations to spot the difference?',
      surveyStep(3, 1),
      limit
    ),
  ],
}

function list(view, { scope, kind, objective, type, q, offset = 0 }) {
  const focus = objective && !scope && !q && !type
  const rows = (view === 'research' ? sorted : claims).filter(
    (e) =>
      (!focus || objective !== nine || e.details?.conclusion === 'planet-nine-candidate') &&
      (!scope || scope === e.scope) &&
      (!kind || kind === e.kind) &&
      (!objective || objective === e.credit) &&
      (!type || type === e.details?.category) &&
      (!q ||
        [e.subject, e.details?.subject, e.summary, e.handle, e.input.discovery?.claim]
          .join(' ')
          .toLowerCase()
          .includes(q.trim().toLowerCase()))
  )
  const page = rows.slice(offset, offset + 12)
  return {
    view,
    kind,
    board: view === 'research' && !kind && !scope && !offset && !q ? board : null,
    sync,
    scope,
    objective,
    type,
    q,
    offset,
    activity,
    more: rows.length > offset + 12,
    hasResearch: Boolean(focus),
    totals: focus ? progress.totals : null,
    verification: claims.flatMap((r) => r.verification),
    pending: focus && objective === icy && !offset ? [card(pending)] : [],
    rows: view === 'research' ? page : page.map(card),
  }
}
export default {
  progress: async () => progress,
  research: async (m, query) => list('research', query),
  discoveries: async (m, query) => list('discoveries', query),
  history: async (m, { edition, offset = 0 }) => ({
    view: 'history',
    sync,
    offset,
    more: false,
    single: !!edition,
    editions: editions.filter((e) => !edition || e.id === edition).slice(offset),
  }),
  evidence: async (m, oid, { offset = 0, backlinks = 0 }) => {
    const entry = sorted.find((r) => r.oid === oid)
    return entry
      ? { view: 'evidence', entry, sync, offset, backlinks }
      : { view: 'unavailable', sync }
  },
  graph: async () => ({ revision: 'demo', ...graph }),
}
