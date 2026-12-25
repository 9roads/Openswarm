import { journalExamples } from '#missions/beyond-neptune/journal_examples'
import { test } from '@japa/runner'
import EditorDrawing from '../../app/editorial/editor_drawing.js'
import { editorExamples } from '#missions/beyond-neptune/editor_examples'

test.group('Research illustrations', () => {
  const start = '<svg viewBox="0 0 180 120">'
  const end = '</svg>'
  const dot = '<circle cx="80" cy="60" r="4"/>'

  const coverStart = '<svg viewBox="0 0 740 430">'
  const panel = '<rect x="10" y="10" width="60" height="10" fill="#ffffff"/>'

  test('accepts journal cover {$i}')
    .with(journalExamples)
    .run(({ assert }, svg) => {
      assert.isAbove(new EditorDrawing(svg).asCover().shapes.length, 3)
    })

  test('rejects journal cover {$i} in a card slot')
    .with(journalExamples)
    .run(({ assert }, svg) => {
      assert.throws(() => new EditorDrawing(svg).asCard(), 'Invalid editor illustration')
    })

  test('rejects malformed or oversized journal cover {$i}')
    .with(
      journalExamples.flatMap((cover) => [
        cover.replace('740', '741'),
        cover.replace('<circle', '<circle style="display:none"'),
        cover.replace('</svg>', '<image href="https://example.com"/></svg>'),
        cover.replace('</svg>', dot.repeat(112) + '</svg>'),
      ])
    )
    .run(({ assert }, svg) => {
      assert.throws(() => new EditorDrawing(svg).asCover(), 'Invalid editor illustration')
    })

  test('accepts a three-shape cover with a white panel', ({ assert }) => {
    const svg = coverStart + panel + dot.repeat(2) + end
    assert.lengthOf(new EditorDrawing(svg).asCover().shapes, 3)
  })

  test('rejects a cover with fewer than three shapes', ({ assert }) => {
    const svg = coverStart + dot.repeat(2) + end
    assert.throws(() => new EditorDrawing(svg).asCover(), 'Invalid editor illustration')
  })

  test('card example {$i} produces only circles and normalized paths')
    .with(editorExamples)
    .run(({ assert }, svg) => {
      const { shapes } = new EditorDrawing(svg).asCard()
      assert.isAbove(shapes.length, 1)
      assert.isTrue(shapes.every(({ kind }) => kind === 'circle' || kind === 'path'))
    })

  test('normalizes a line to a path within the card frame', ({ assert }) => {
    const svg = `${start}<line x1='5' y1='0' x2='180' y2='120'/>${end}`
    const { shapes } = new EditorDrawing(svg).asCard()
    assert.deepInclude(shapes[0], { kind: 'path', d: 'M5 0 L180 120' })
  })

  test('rejects unsafe, unsupported or oversized card {$i}')
    .with([
      '',
      start + end,
      start + dot + end + '<script/>',
      (start + dot + end).replace('180', '1800'),
      (start + dot + end).replace('<svg', '<svg onload="bad()"'),
      ...[
        '<script>bad()</script>',
        '<foreignObject/>',
        '<use href="#id"/>',
        '<image href="https://example.com"/>',
        '<g/>',
        '<text>unverified</text>',
        '<path d="M1 1L2 2" stroke="url(#ink)"/>',
        '<path d="M1 1L2 2" style="stroke:red"/>',
        '<path d="M1 1L2 2" onload="bad()"/>',
        '<path d="M1 1L2 2" stroke="red"/>',
        '<path d="M1 1L2 2" stroke-width="2"/>',
        '<path d="M1 1L2 2" fill="#171717"/>',
        '<path d="M1 1Q1 121 2 2"/>',
        '<path d="M1 1LNaN 2"/>',
        '<path d="M1 1L2"/>',
        '<path d="M1 1l2 2"/>',
        '<path d="M1 1L2 2" d="M0 0L1 1"/>',
        '<circle cx="0" cy="5" r="4"/>',
        '<rect x="160" y="0" width="60" height="10"/>',
        '<circle cx="80" cy="60" r="13" fill="#171717"/>',
        '<circle cx="80" cy="60" r="4" fill="#f29200"/>',
        panel,
        dot.repeat(32),
        ' '.repeat(2048),
        `<path d="M0 0${'L1 1'.repeat(32)}"/>`.repeat(2),
      ].map((body) => start + dot + body + end),
    ])
    .run(({ assert }, svg) =>
      assert.throws(() => new EditorDrawing(svg).asCard(), 'Invalid editor illustration')
    )
})
