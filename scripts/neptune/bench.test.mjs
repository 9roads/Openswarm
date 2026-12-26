import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Survey, survey, practice, blind, answers } from '../../missions/neptune/survey.ts'
import { digest, predictions, readProject } from './runner.mjs'
import { evaluate, replay, snapshots } from './replay.mjs'
import { audit, trial } from './journal.mjs'

const cli = join(import.meta.dirname, 'bench.mjs')
const invoke = (...args) =>
  JSON.parse(execFileSync(process.execPath, [cli, ...args], { stdio: ['ignore', 'pipe', 'pipe'] }))

test('export gives workers only the public sky, leads, training answers and commitment', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mini-sky-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const run = join(dir, 'run')
  const { bundle, dataset, commitment } = invoke('init', run)
  const guide = readFileSync(join(bundle, 'RUN.md'), 'utf8')
  assert.ok(guide.includes('](README.md#investigate-a-candidate)'))
  assert.ok(!guide.includes('../missions/'))
  assert.ok(readFileSync(join(bundle, 'README.md'), 'utf8').includes('## Investigate a candidate'))
  const index = JSON.parse(readFileSync(join(bundle, 'index.json')))
  assert.equal(index.commitment, commitment)
  assert.equal(index.dataset, dataset)
  assert.equal(index.fields.length, 64)
  assert.deepEqual(
    index.answers.map((a) => a.field),
    practice.catalogue.map((a) => a.field)
  )
  assert.ok(index.answers.every((a) => a.field.startsWith('T')))
  assert.deepEqual(index.leads, survey.leads)
  for (const id of ['A01', 'H08'])
    assert.deepEqual(JSON.parse(readFileSync(join(bundle, id + '.json'))), survey.field(id))
  const participant = (...args) =>
    execFileSync(process.execPath, [join(bundle, 'search.mjs'), ...args], { stdio: 'pipe' })
  assert.throws(() => participant('scan', 'project', 'B01', 'B01'), /distinct fields/)
  assert.throws(() => participant('scan', 'project', 'T01'), /distinct fields/)
  assert.throws(() => participant('scan', 'project', '../run.salt'), /distinct fields/)
  assert.deepEqual(index.answers, answers)
  assert.equal(index.leads.length, 6)
  assert.throws(() => readFileSync(join(bundle, 'I01.fits.gz')))
  assert.equal(digest(readFileSync(join(bundle, 'A01.fits.gz'))), survey.field('A01').sha256)
  writeFileSync(join(bundle, 'A01.fits.gz'), 'bad')
  assert.throws(() => participant('scan', 'project', 'A01'), /Changed FITS/)
  writeFileSync(join(bundle, 'A01.json'), '{}')
  assert.throws(() => participant('scan', 'project', 'A01'), /Changed field/)
  assert.throws(() => invoke('init', run))
  writeFileSync(join(run, 'run.salt'), '0'.repeat(64))
  assert.throws(() => invoke('blind', run, 'project'), /Run or dataset changed/)
})

test('participant scans use a local scratch folder and clean it up even on failure', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'local-sky-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { bundle } = invoke('init', join(dir, 'run'))
  const scratch = mkdtempSync(join(dir, 'scratch-'))
  const project = join(dir, 'research')
  mkdirSync(join(project, 'detector'), { recursive: true })
  const source = join(project, 'benchmark.py')
  const helper = join(project, 'detector', 'peaks.py')
  const scan = () =>
    JSON.parse(
      execFileSync(process.execPath, [join(bundle, 'search.mjs'), 'scan', project, 'G01'], {
        env: {
          PATH: process.env.PATH,
          TMPDIR: scratch,
          SWARM_TOKEN: 'test-token',
          CUDA_VISIBLE_DEVICES: '-1',
          HIP_VISIBLE_DEVICES: '',
          OMP_NUM_THREADS: '2',
        },
        stdio: 'pipe',
      })
    )
  const code = `import json, os, sys
from pathlib import Path
from detector import measure
assert os.path.samefile(os.getcwd(), os.environ["HOME"])
assert "SWARM_TOKEN" not in os.environ
assert os.environ["CUDA_VISIBLE_DEVICES"] == "-1"
assert os.environ["HIP_VISIBLE_DEVICES"] == ""
assert os.environ["OMP_NUM_THREADS"] == "2"
assert sys.argv[1:] == ["G01"]
assert json.loads(Path("sky/G01.json").read_text())["id"] == "G01"
assert Path("sky/G01.fits.gz").stat().st_size
open("scratch", "x").close()
print(json.dumps({sys.argv[1]: measure()}))
`
  const init = 'from .peaks import measure'
  writeFileSync(join(project, 'detector', '__init__.py'), init)
  writeFileSync(source, code)
  writeFileSync(helper, 'def measure(): return []')
  const result = scan()
  assert.deepEqual(result.observations, [])
  assert.equal(
    result.source,
    digest(
      JSON.stringify([
        ['research/benchmark.py', digest(code)],
        ['research/detector/__init__.py', digest(init)],
        ['research/detector/peaks.py', digest(readFileSync(helper))],
      ])
    )
  )
  assert.deepEqual(readdirSync(scratch), [])
  writeFileSync(helper, 'def measure(): return list()')
  const changed = scan()
  assert.notEqual(changed.source, result.source)
  writeFileSync(join(project, 'requirements.txt'), 'custom-package==1.0')
  assert.notEqual(scan().source, changed.source)
  writeFileSync(helper, 'raise ValueError("broken search")')
  assert.throws(scan, /broken search/)
  assert.deepEqual(readdirSync(scratch), [])
  writeFileSync(join(bundle, 'requirements.txt'), '')
  assert.throws(scan, /Runner changed/)
})

test('an omitted field invalidates the scan and replay, while an explicit empty result counts', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'partial-sky-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const run = join(dir, 'run')
  const { bundle } = invoke('init', run)
  const project = join(dir, 'research')
  mkdirSync(project)
  const adapter = join(project, 'benchmark.py')
  const log = join(dir, 'log')
  const scan = () =>
    JSON.parse(
      execFileSync(process.execPath, [join(bundle, 'search.mjs'), 'scan', project, 'A01', 'B02'], {
        env: { PATH: process.env.PATH, NEPTUNE_READER: 'test', NEPTUNE_LOG: log },
        stdio: 'pipe',
      })
    )
  writeFileSync(adapter, 'import sys,json; print(json.dumps({sys.argv[1]: []}))')
  assert.throws(scan, /every requested field/)
  const auditResult = invoke('audit', run, log)
  assert.equal(auditResult.errors, 1)
  assert.equal(auditResult.survey.fields, 0)
  const replayResult = invoke('blind', run, project)
  for (const result of [replayResult, replayResult.control]) {
    assert.equal(result.partial, true)
    assert.equal(result.methods[0].status, 'failed')
    assert.equal(result.team, null)
  }
  writeFileSync(adapter, 'import sys,json; print(json.dumps({f: [] for f in sys.argv[1:]}))')
  const result = scan()
  assert.deepEqual(result.observations, [])
  assert.deepEqual(result.metadata.fields, ['A01', 'B02'])
  assert.equal(invoke('audit', run, log).survey.fields, 2)
  assert.throws(
    () =>
      execFileSync(process.execPath, [cli, 'blind', run, project], {
        env: { PATH: dir },
        stdio: 'pipe',
      }),
    /Cannot start python3/
  )
})

test('all frozen injections are observable, meet the timing rule and belong to disjoint splits', () => {
  const owners = new Map()
  for (const sky of [practice, survey, blind]) {
    for (const id of sky.tiles) {
      const tile = sky.field(id)
      assert.equal(digest(sky.fits(id)), tile.sha256)
      for (const f of tile.frames) {
        assert.ok(!owners.has(f.exposure) || owners.get(f.exposure) === sky)
        owners.set(f.exposure, sky)
      }
    }
    for (const o of sky.catalogue) {
      assert.ok(sky.accepts(o), o.id)
      assert.equal(sky.match(o)?.id, o.id)
    }
  }
  assert.equal(survey.catalogue.length, 12)
  assert.equal(blind.catalogue.length, 4)
  assert.equal(blind.tiles.length, 16)
  assert.throws(() => survey.field('I01'))
  assert.throws(() => survey.fits('../index'))
})

test('distinct exposures, measured motion and one trajectory are necessary for credit', () => {
  const first = survey.catalogue.find((o) => o.field === 'A04' && o.family === 'bright')
  const short = first.measurements.slice(0, 3)
  assert.equal(survey.match({ ...first, measurements: short }), undefined)
  const two = first.measurements.filter(
    (p) => p.product.startsWith('385979') || p === first.measurements.at(-1)
  )
  assert.equal(two.length, 3)
  assert.equal(survey.match({ ...first, measurements: two }), undefined)
  const shifted = structuredClone(first)
  shifted.measurements[0].dec += 0.5 / 3600
  assert.equal(survey.match(shifted), undefined)
  const predicted = first.measurements.map((p) => ({ ...p, kind: 'prediction' }))
  assert.equal(survey.match({ ...first, measurements: predicted }), undefined)
  const overlap = survey.catalogue.find((o) => o.field === 'B02')
  const adjacent = { ...overlap, field: 'B03' }
  assert.ok(survey.accepts(adjacent))
  const result = evaluate(survey, [overlap, adjacent, first, shifted])
  assert.equal(result.duplicates, 1)
  assert.equal(result.recovered, 2)
  assert.equal(result.unmatched, 1)
})

test('two reductions of an endpoint give the same verdict in either order', () => {
  const slow = survey.catalogue.find((o) => o.field === 'A04' && o.family === 'slow')
  const measurements = structuredClone(slow.measurements.slice(3))
  // Both positions are within tolerance, but only the first reduction in
  // archive order shows enough displacement relative to the final detection.
  measurements[1].ra -= 0.3 / 3600
  measurements.at(-1).ra += 0.3 / 3600
  const track = { field: slow.field, measurements }
  assert.ok(survey.accepts(track))
  assert.equal(survey.match(track)?.id, slow.id)
  measurements.reverse()
  assert.equal(survey.match(track)?.id, slow.id)
  measurements.at(-2).dec += 1 / 3600
  assert.equal(survey.match(track), undefined)
})

test('runner accepts only observations for the requested fields with valid measurements', () => {
  const tiles = [practice.field('T01')]
  const measurements = answers[0].measurements
  const track = { field: 'T01', measurements }
  assert.deepEqual(predictions(JSON.stringify({ T01: [measurements] }), tiles), [track])
  assert.deepEqual(predictions('{"T01":[]}', tiles), [])
  for (const bad of [
    null,
    [],
    {},
    { T01: null },
    { T01: [null] },
    { T02: [] },
    { T01: [], T02: [] },
    { T01: Array(4).fill(measurements) },
    ...[
      measurements.slice(0, 2),
      [...measurements, measurements[0]],
      ...[
        { ra: '1' },
        { dec: 0 },
        { product: 'missing' },
        { kind: 'confirmed' },
        { sigma: 0 },
        { fluxError: -1 },
        { unexpected: true },
      ].map((change) => [{ ...measurements[0], ...change }, ...measurements.slice(1)]),
    ].map((points) => ({ T01: [points] })),
  ])
    assert.throws(() => predictions(JSON.stringify(bad), tiles))
  assert.throws(() => predictions('invalid', tiles), /Expected a JSON object/)
})

test('optional replay rejects links, missing adapters and oversized files', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'replay-project-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const entry = join(dir, 'benchmark.py')
  writeFileSync(join(dir, 'custom.py'), 'print([])')
  assert.throws(() => readProject(dir), /benchmark.py/)
  writeFileSync(entry, 'print([])')
  writeFileSync(join(dir, '__main__.py'), '')
  assert.ok(readProject(dir).files.has('research/__main__.py'))
  for (const name of ['__other__.py', 'aux.py', '__init__.py']) {
    mkdirSync(join(dir, name))
    assert.throws(() => readProject(dir), /Unexpected project path/)
    rmSync(join(dir, name), { recursive: true })
  }
  const helper = join(dir, 'helper.py')
  symlinkSync(entry, helper)
  assert.throws(() => readProject(dir), /regular project files/)
  rmSync(helper)
  writeFileSync(helper, Buffer.alloc(128 * 1024 + 1))
  assert.throws(() => readProject(dir), /size limit/)
})

test('trial history distinguishes new coverage, replication, retries, failures and changed code', (t) => {
  const run = mkdtempSync(join(tmpdir(), 'neptune-audit-'))
  t.after(() => rmSync(run, { recursive: true, force: true }))
  const out = join(run, 'log')
  const { commitment } = invoke('init', out)
  const log = join(run, 'trials.jsonl')
  const work = (reader, method, batch, callback = () => []) =>
    trial(log, reader, commitment, digest(method), batch, callback)
  work('alice', 'm1', ['T01'])
  work('alice', 'm1', ['A01', 'B02'])
  work('bob', 'm1', ['B02'])
  work('bob', 'm2', ['B02', 'C04'])
  assert.throws(() =>
    work('bob', 'm3', ['D08'], () => {
      throw new Error('test failure')
    })
  )
  const summary = invoke('audit', out, log)
  assert.equal(summary.started, 5)
  assert.equal(summary.completed, 4)
  assert.equal(summary.errors, 1)
  assert.deepEqual(summary.survey, {
    fields: 3,
    visits: 5,
    projectVersions: 2,
    sameProjectRevisits: 1,
    multipleReaders: 1,
    multipleProjects: 1,
  })
  assert.equal(summary.readers[0].visits, 2)
  assert.equal(summary.readers[1].visits, 3)
  const lines = readFileSync(log, 'utf8').trim().split('\n')
  assert.equal(audit(lines[0], commitment).incomplete, 1)
  assert.throws(() => audit(lines[0], 'another-run'), /another run/)
  assert.throws(() => audit(lines[1], commitment), /Mismatched trial/)
  assert.throws(() => invoke('audit', out, log, log), /Duplicate trial/)
  assert.throws(() => audit(lines[0].replace('T01', 'X00'), commitment), /Invalid trial/)
  assert.throws(() => audit('x'.repeat(1025), commitment), /Oversized trial/)
  const link = join(run, 'source.py')
  symlinkSync(cli, link)
  assert.throws(() => readProject(link))
  assert.throws(() => invoke('audit', out, link))
  assert.throws(() => trial(link, 'alice', commitment, digest('test'), ['T01'], () => []))
  writeFileSync(join(out, 'run.salt'), '0'.repeat(64))
  assert.throws(() => invoke('audit', out, log), /Run or dataset changed/)
})

test('blind replay discards incomplete searches and keeps other methods, even after a failure', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mini-replay-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const files = ['first', 'broken', 'last', 'missing'].map((name) => join(dir, name))
  for (const [i, file] of files.slice(0, 3).entries()) {
    mkdirSync(file)
    writeFileSync(join(file, 'benchmark.py'), String(i))
  }
  const sky = blind
  // Supply answers through a controlled stub. The broken method proposes an
  // otherwise unique discovery before failing on the second batch.
  const calls = [0, 0, 0]
  const execute = (project) => {
    const i = Number(project.files.get('research/benchmark.py').toString())
    calls[i]++
    if (calls[i] === 1) return [sky.catalogue[i]]
    if (i === 1) throw new Error('private payload')
    return []
  }
  const projects = snapshots(files)
  writeFileSync(join(files[0], 'benchmark.py'), 'changed')
  const result = replay(sky, projects, execute)
  assert.deepEqual(calls, [2, 2, 2])
  assert.equal(result.partial, true)
  assert.equal(result.team.recovered, 2)
  assert.deepEqual(
    result.methods.map((r) => r.status),
    ['complete', 'failed', 'complete', 'unreadable']
  )
  assert.deepEqual(result.methods[1], {
    index: 1,
    source: readProject(files[1]).source,
    status: 'failed',
  })
  assert.equal(JSON.stringify(result).includes('private payload'), false)
  assert.equal(replay(sky, snapshots([files[3]]), execute).team, null)
})

test('follow-up withholds late Rubin positions and scores abstentions separately', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'followup-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const run = join(dir, 'run')
  const { bundle } = invoke('init', run)
  const { followup } = JSON.parse(
    readFileSync(new URL('../../missions/neptune/archive/index.json', import.meta.url))
  )
  const prompt = JSON.parse(readFileSync(join(bundle, 'followup.json')))
  assert.equal(prompt.leads.length, 6)
  assert.ok(prompt.nearby.length)
  assert.ok(prompt.nearby.every((p) => p.mjd < prompt.cutoffMjd))
  const predictions = prompt.leads.map(({ id, observations, predictMjd }) => {
    const { measurement, source } = followup.withheld[id]
    assert.ok(observations.every((p) => p.mjd < prompt.cutoffMjd))
    assert.ok(predictMjd >= prompt.cutoffMjd)
    assert.equal(predictMjd, measurement.mjd)
    for (const secret of [source, measurement.ra, measurement.dec])
      assert.ok(!JSON.stringify(prompt).includes(String(secret)))
    return { id, ra: measurement.ra, dec: measurement.dec }
  })
  predictions[1].dec += 1 / 3600
  predictions[3] = { id: predictions[3].id, reason: 'Insufficient arc' }
  const file = join(dir, 'prediction.json')
  writeFileSync(file, JSON.stringify(predictions))
  const { errors } = invoke('followup', run, file)
  assert.equal(errors[0].errorArcsec, 0)
  assert.ok(Math.abs(errors[1].errorArcsec - 1) < 1e-8)
  assert.equal(errors[3].errorArcsec, null)
  predictions[1] = predictions[0]
  writeFileSync(file, JSON.stringify(predictions))
  assert.throws(() => invoke('followup', run, file), /Each lead must appear once/)
})

test('uninjected blind controls use the same exposure products, regions and mask pixels', () => {
  const controls = new Survey(/^control-/)
  assert.equal(controls.tiles.length, 16)
  assert.equal(controls.catalogue.length, 0)
  for (const id of blind.tiles) {
    const paired = controls.field('control-' + id)
    assert.deepEqual(paired.frames, blind.field(id).frames)
    assert.equal(digest(controls.fits(paired.id)), paired.sha256)
    assert.throws(() => survey.field(paired.id))
    if (blind.catalogue.some((b) => b.field === id))
      assert.notEqual(paired.sha256, blind.field(id).sha256)
  }
})
