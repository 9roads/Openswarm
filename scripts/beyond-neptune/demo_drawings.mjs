import EditorDrawing from '../../app/editorial/editor_drawing.js'

// Fictional editor output follows the same validation path as a live illustration.
const diagrams = {
  method1: `
    <path d="M5 33 L65 11 L65 78 L5 100 Z M23 38 L83 16 L83 83 L23 105 Z M41 43 L101 21 L101 88 L41 110 Z" opacity=".27"/>
    <path d="M14 54 L31 70 L49 66 M32 59 L49 75 L67 71 M50 64 L67 80 L85 76" opacity=".2"/>
    <circle cx="14" cy="54" r="1.2" fill="#171717"/>
    <circle cx="31" cy="70" r="1" fill="#171717"/>
    <circle cx="49" cy="66" r="1" fill="#171717"/>
    <circle cx="32" cy="59" r="1.2" fill="#171717"/>
    <circle cx="49" cy="75" r="1" fill="#171717"/>
    <circle cx="67" cy="71" r="1" fill="#171717"/>
    <circle cx="50" cy="64" r="1.2" fill="#171717"/>
    <circle cx="67" cy="80" r="1" fill="#171717"/>
    <circle cx="85" cy="76" r="1" fill="#171717"/>
    <path d="M39 39 L146 69" stroke="#0062D6" stroke-dasharray="2 3"/>
    <circle cx="39" cy="39" r="3" fill="#0062D6" stroke="none"/>
    <circle cx="57" cy="44" r="3" fill="#0062D6" stroke="none"/>
    <circle cx="75" cy="49" r="3" fill="#0062D6" stroke="none"/>
    <circle cx="146" cy="69" r="24" stroke="#0062D6" opacity=".22"/>
    <circle cx="146" cy="69" r="13" stroke="#0062D6"/>
    <circle cx="146" cy="69" r="5" stroke="none" fill="#0062D6"/>
    <path d="M146 39 L146 51 M146 87 L146 99 M164 69 L176 69" stroke="#0062D6"/>`,
  method2: `
    <rect x="2" y="22" width="52" height="70" opacity=".35"/>
    <rect x="64" y="22" width="52" height="70" opacity=".35"/>
    <rect x="126" y="22" width="52" height="70" opacity=".35"/>
    <path d="M11 40 L11 40.5 M19 54 L19 55 M34 30 L34 30.5 M44 71 L44 72 M36 83 L36 83.5 M41 47 L41 47.5 M26 37 L26 37.5 M73 40 L73 40.5 M81 54 L81 55 M96 30 L96 30.5 M106 71 L106 72 M98 83 L98 83.5 M103 47 L103 47.5 M88 37 L88 37.5 M135 40 L135 40.5 M143 54 L143 55 M158 30 L158 30.5 M168 71 L168 72 M160 83 L160 83.5 M165 47 L165 47.5 M150 37 L150 37.5" stroke-width="1.5"/>
    <path d="M15 76 L165 38" stroke="#0062D6" stroke-dasharray="2 3"/>
    <circle cx="15" cy="76" r="7" stroke="#0062D6"/>
    <circle cx="90" cy="57" r="7" stroke="#0062D6"/>
    <circle cx="165" cy="38" r="7" stroke="#0062D6"/>
    <circle cx="15" cy="76" r="2.8" fill="#0062D6" stroke="none"/>
    <circle cx="90" cy="57" r="2.8" fill="#0062D6" stroke="none"/>
    <circle cx="165" cy="38" r="2.8" fill="#0062D6" stroke="none"/>
    <path d="M2 104 L178 104 L172 100 M178 104 L172 108" opacity=".5"/>`,
  method3: `
    <rect x="3" y="17" width="73" height="86" opacity=".35"/>
    <rect x="104" y="17" width="73" height="86" opacity=".35"/>
    <path d="M83 60 L97 60 L92 56 M97 60 L92 64"/>
    <path d="M29 22 L29 78 M8 46 L65 46 M15 32 L43 60 M16 59 L42 33"/>
    <circle cx="29" cy="46" r="5" fill="#171717"/>
    <circle cx="41" cy="61" r="9" opacity=".2"/>
    <circle cx="51" cy="74" r="14" opacity=".35"/>
    <circle cx="59" cy="84" r="10" opacity=".25"/>
    <path d="M130 22 L130 78 M109 46 L166 46 M116 32 L144 60 M117 59 L143 33" opacity=".2"/>
    <path d="M117 36 L150 88 C163 106 179 85 168 69 L143 32 C133 16 108 22 117 36 Z" stroke-dasharray="3 3" opacity=".6"/>
    <path d="M13 68 L13 69 M54 31 L54 32 M22 93 L22 94 M70 53 L70 54 M114 68 L114 69 M155 31 L155 32 M123 93 L123 94 M171 53 L171 54" stroke-width="1.5"/>
    <circle cx="31" cy="80" r="2" fill="#171717" stroke="none"/>
    <circle cx="132" cy="80" r="8" stroke="#0062D6"/>
    <circle cx="132" cy="80" r="3" fill="#0062D6" stroke="none"/>`,
  lesson1: `
    <path d="M12 85 Q76 115 165 24" opacity=".55"/>
    <rect x="4" y="65" width="44" height="44" stroke="#0062D6"/>
    <path d="M26 56 L26 75 M26 99 L26 117 M12 87 L18 87 M34 87 L57 87" stroke="#0062D6"/>
    <circle cx="26" cy="87" r="4" fill="#0062D6" stroke="none"/>
    <circle cx="82" cy="80" r="3" fill="#171717"/>
    <circle cx="124" cy="55" r="3" fill="#171717"/>
    <circle cx="165" cy="24" r="3" fill="#171717"/>
    <path d="M135 18 Q75 18 42 46 L52 45 M42 46 L43 36" stroke-dasharray="3 3"/>`,
  lesson2: `
    <rect x="5" y="16" width="76" height="88" opacity=".4"/>
    <rect x="99" y="16" width="76" height="88" opacity=".4"/>
    <path d="M90 10 L90 110" opacity=".2" stroke-dasharray="2 3"/>
    <path d="M19 93 Q87 46 163 29" stroke="#0062D6" stroke-dasharray="2 3"/>
    <circle cx="19" cy="93" r="4" fill="#0062D6" stroke="none"/>
    <circle cx="52" cy="72" r="4" fill="#0062D6" stroke="none"/>
    <circle cx="90" cy="53" r="6" stroke-dasharray="2 3"/>
    <circle cx="127" cy="39" r="4" fill="#0062D6" stroke="none"/>
    <circle cx="163" cy="29" r="4" fill="#0062D6" stroke="none"/>
    <path d="M23 32 L23 33 M48 40 L48 41 M67 88 L67 89 M14 62 L14 63 M110 75 L110 76 M133 66 L133 67 M159 91 L159 92 M165 51 L165 52" stroke-width="1.5"/>`,
  question1: `
    <circle cx="36" cy="66" r="4" fill="#171717"/>
    <path d="M16 66 C15 18 170 12 170 58 C170 104 17 114 16 66 Z" opacity=".4"/>
    <path d="M16 67 C9 31 130 2 143 31 C157 67 22 101 16 67 Z" opacity=".65"/>
    <path d="M16 63 C22 26 147 54 141 87 C135 117 12 98 16 63 Z" opacity=".55"/>
    <path d="M36 66 L2 66" stroke="#0062D6" stroke-dasharray="2 3"/>
    <circle cx="16" cy="66" r="4" fill="#0062D6" stroke="none"/>
    <circle cx="16" cy="66" r="12" stroke="#0062D6"/>
    <circle cx="16" cy="66" r="16" stroke="#0062D6" opacity=".25"/>`,
  question2: `
    <path d="M8 91 C42 83 105 53 174 16" stroke-dasharray="2 3" opacity=".35"/>
    <path d="M28 86 C14 55 136 2 151 33 C166 64 43 117 28 86 Z" opacity=".55"/>
    <circle cx="81" cy="63" r="10" fill="#171717"/>
    <circle cx="81" cy="63" r="17" opacity=".18"/>
    <path d="M135 24 Q162 27 147 49 L145 41 M147 49 L156 47" stroke="#0062D6"/>
    <circle cx="135" cy="24" r="4" fill="#0062D6" stroke="none"/>
    <circle cx="135" cy="24" r="11" stroke="#0062D6"/>
    <path d="M15 26 L15 27 M58 14 L58 15 M42 105 L42 106 M121 91 L121 92 M161 75 L161 76" stroke-width="1.5"/>`,
  question3: `
    <path d="M4 88 L176 88 M4 55 L176 55 M4 22 L176 22" opacity=".15"/>
    <path d="M4 88 C24 88 17 18 34 18 C51 18 44 88 64 88 L108 88 C128 88 121 18 138 18 C155 18 148 88 168 88" opacity=".55"/>
    <path d="M9 88 C29 88 22 18 39 18 C56 18 49 88 69 88 L77 88 C97 88 90 18 107 18 C124 18 117 88 137 88" stroke="#0062D6" stroke-width="1.5"/>
    <circle cx="39" cy="18" r="3" fill="#0062D6" stroke="none"/>
    <circle cx="107" cy="18" r="3" fill="#0062D6" stroke="none"/>
    <path d="M107 97 L107 107 M107 102 L138 102 M138 97 L138 107" stroke="#0062D6"/>`,
}

export function demoDrawing(slot) {
  return new EditorDrawing(`<svg viewBox="0 0 180 120">${diagrams[slot]}</svg>`).asCard()
}
