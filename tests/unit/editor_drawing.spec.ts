import { test } from '@japa/runner'
import { drawingValidator } from '#validators/editor_drawing'
import { editorExamples } from '#missions/beyond-neptune/editor_examples'

test.group('Research illustrations', () => {
  const start = '<svg viewBox="0 0 180 120">'
  const end = '</svg>'
  const dot = '<circle cx="80" cy="60" r="4"/>'

  test('all six references produce only circles and normalized paths', ({ assert }) => {
    assert.lengthOf(editorExamples, 6)
    for (const example of editorExamples) {
      const { shapes } = drawingValidator.validate(example)
      assert.isAbove(shapes.length, 1)
      for (const shape of shapes) assert.include(['circle', 'path'], shape.kind)
    }
    const { shapes } = drawingValidator.validate(
      `${start}<line x1='5' y1='0' x2='180' y2='120'/>${end}`
    )
    assert.deepInclude(shapes[0], { kind: 'path', d: 'M5 0 L180 120' })
  })

  test('rejects unsafe markup, unsupported styles and excessive work')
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
        dot.repeat(32),
        ' '.repeat(2048),
        `<path d="M0 0${'L1 1'.repeat(32)}"/>`.repeat(2),
      ].map((body) => start + dot + body + end),
    ])
    .run(({ assert }, svg) =>
      assert.throws(() => drawingValidator.validate(svg), 'Invalid editor illustration')
    )
})
