// Fixed examples for the editor brief and offline demo. Only submitted,
// validated shapes are stored with an edition.
const sky = [
  [16, 20, 1],
  [70, 30, 2],
  [104, 13, 1],
  [152, 50, 1],
  [50, 73, 1],
  [117, 81, 3],
  [26, 107, 2],
  [163, 128, 1],
  [55, 152, 1],
  [123, 170, 2],
  [18, 199, 1],
  [76, 222, 2],
  [152, 206, 1],
  [85, 193, 1],
  [146, 23, 1],
]
const visits = [74, 280, 486].map((left, i) => {
  const x = left + 52 + i * 36
  const y = 228 - i * 15
  return `<rect x="${left}" y="95" width="180" height="240" fill="#ffffff" stroke="none"/>
${sky.map(([dx, dy, r]) => `<circle cx="${left + dx}" cy="${95 + dy}" r="${r}" fill="#171717"/>`).join('')}
<circle cx="${x}" cy="${y}" r="18" stroke="#0062d6" stroke-width="1.5"/>
<circle cx="${x}" cy="${y}" r="5" fill="#0062d6" stroke="none"/>`
})
export const journalExamples = [
  `<svg viewBox="0 0 740 430">${visits.join('')}
<path d="M126 228 L368 213 L610 198" stroke="#0062d6" stroke-dasharray="3 3" opacity=".6"/></svg>`,
  `<svg viewBox="0 0 740 430">
<path d="M16 367 Q380 368 724 48 M16 344 Q380 345 724 25" stroke="#0062d6" opacity=".24"/>
<path d="M20 394 Q382 397 723 80" stroke="#0062d6" opacity=".35"/>
<circle cx="376" cy="254" r="151" stroke="#0062d6" opacity=".16"/>
<circle cx="376" cy="254" r="115" stroke="#0062d6" opacity=".4"/>
<circle cx="376" cy="254" r="82" stroke="#0b2a6b" stroke-width="9"/>
<circle cx="376" cy="254" r="74" stroke="#0062d6" stroke-width="9"/>
<circle cx="376" cy="254" r="66" stroke="#7cc0f5" stroke-width="9"/>
<circle cx="376" cy="254" r="62" fill="#ffffff" stroke="none"/>
<circle cx="477" cy="199" r="10" stroke="none" fill="#0b2a6b"/>
<circle cx="251" cy="339" r="6" stroke="none" fill="#0062d6"/>
<circle cx="617" cy="117" r="16" stroke="none" fill="#f29200"/>
<circle cx="617" cy="117" r="30" stroke="#f29200" opacity=".6"/>
<circle cx="113" cy="168" r="3" fill="#171717"/>
<circle cx="200" cy="82" r="1" fill="#171717"/>
<circle cx="550" cy="365" r="2" fill="#171717"/>
<circle cx="643" cy="239" r="1" fill="#171717"/>
</svg>`,
  `<svg viewBox="0 0 740 430">
<path d="M71 328 C32 192 630 8 669 108 C712 245 110 430 71 328 Z" stroke="#0062d6" opacity=".28"/>
<path d="M120 189 C140 26 631 164 614 295 C597 420 102 334 120 189 Z" stroke="#0062d6" opacity=".32"/>
<path d="M223 62 C352 0 598 317 496 377 C364 430 112 121 223 62 Z" stroke="#0062d6" opacity=".36"/>
<path d="M130 320 C67 215 525 21 596 101 C660 207 198 422 130 320 Z" stroke="#0b2a6b" stroke-width="8"/>
<path d="M137 316 C74 220 522 30 589 105 C653 203 201 413 137 316 Z" stroke="#0062d6" stroke-width="8"/>
<path d="M144 312 C81 225 519 39 582 109 C646 199 204 404 144 312 Z" stroke="#7cc0f5" stroke-width="8"/>
<circle cx="357" cy="215" r="20" fill="#f29200" stroke="none"/>
<circle cx="357" cy="215" r="52" stroke="#f29200" opacity=".4"/>
<circle cx="357" cy="215" r="79" stroke="#f29200" opacity=".2"/>
<circle cx="496" cy="377" r="8" fill="#0062d6" stroke="none"/>
<circle cx="120" cy="189" r="6" fill="#0b2a6b" stroke="none"/>
<circle cx="669" cy="108" r="9" fill="#0062d6" stroke="none"/>
<circle cx="669" cy="108" r="22" stroke="#0062d6"/>
</svg>`,
]
