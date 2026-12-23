// Fictional observations that still behave like the sky. Positions follow each
// demo orbit as seen from a moving Earth, so the picture and the text agree.
const rad = Math.PI / 180
const dayMs = 86400000
const wrap = (degrees) => ((degrees % 360) + 360) % 360
const turn = (from, to) => wrap(to - from + 180) - 180

function heliocentric({ axisAU: a, eccentricity: e, inclination, node, argument }, anomaly) {
  const M = wrap(anomaly) * rad
  let E = M
  for (let i = 0; i < 12; i++) E -= (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E))
  const [x, y] = [a * (Math.cos(E) - e), a * Math.sqrt(1 - e * e) * Math.sin(E)]
  const [w, o, i] = [argument * rad, node * rad, inclination * rad]
  const u = x * Math.cos(w) - y * Math.sin(w)
  const v = x * Math.sin(w) + y * Math.cos(w)
  return [
    u * Math.cos(o) - v * Math.cos(i) * Math.sin(o),
    u * Math.sin(o) + v * Math.cos(i) * Math.cos(o),
    v * Math.sin(i),
  ]
}

function position(elements, anomaly, time) {
  const days = (time - Date.UTC(2000, 0, 1, 12)) / dayMs
  const body = heliocentric(elements, anomaly + (days * 360) / (365.25 * elements.axisAU ** 1.5))
  const g = (357.53 + 0.9856 * days) * rad
  const sun = (280.46 + 0.98565 * days + 1.915 * Math.sin(g)) * rad
  const away = 1.00014 - 0.01671 * Math.cos(g)
  const [x, y, z] = [body[0] + away * Math.cos(sun), body[1] + away * Math.sin(sun), body[2]]
  const tilt = 23.439 * rad
  const north = y * Math.sin(tilt) + z * Math.cos(tilt)
  const distance = Math.hypot(x, y, z)
  return {
    ra: wrap(Math.atan2(y * Math.cos(tilt) - z * Math.sin(tilt), x) / rad),
    dec: Math.asin(north / distance) / rad,
    distance,
  }
}

// Place the body near one right ascension, then follow it to each night.
export function track(elements, ra, dates) {
  const times = dates.map((date) => Date.parse(date + 'T03:12:00Z'))
  let start = 0
  for (const step of [1, 0.01, 0.0001]) {
    const from = start
    let best = Infinity
    for (let i = step === 1 ? 0 : -100; i < (step === 1 ? 360 : 100); i++) {
      const anomaly = from + i * step
      const miss = Math.abs(turn(position(elements, anomaly, times[0]).ra, ra))
      if (miss < best) [best, start] = [miss, anomaly]
    }
  }
  return times.map((time) => position(elements, start, time))
}

export function shift(a, b) {
  const east = turn(a.ra, b.ra) * Math.cos(((a.dec + b.dec) / 2) * rad)
  return Math.hypot(east, b.dec - a.dec)
}

// Step away from a predicted position by a known number of arcseconds.
export function near({ ra, dec }, arcsec, bearing) {
  const step = arcsec / 3600
  return {
    ra: wrap(ra + (step * Math.sin(bearing * rad)) / Math.cos(dec * rad)),
    dec: dec + step * Math.cos(bearing * rad),
  }
}

// A 48 by 48 negative with noise, a few stars and one faint dot near the middle.
export function cutout(seed, brightness = 105) {
  let state = seed
  const random = () => {
    state = (state * 48271) % 2147483647
    return state / 2147483647
  }
  for (let i = 0; i < 5; i++) random()
  const x = 21 + random() * 6
  const y = 21 + random() * 6
  const sources = [
    [x, y, brightness, 1.5],
    ...Array.from({ length: 6 }, () => {
      const [angle, r] = [random() * 2 * Math.PI, 11 + random() * 16]
      return [24 + r * Math.cos(angle), 24 + r * Math.sin(angle), 40 + random() * 210, 1.5]
    }),
  ]
  const pixels = new Uint8Array(2304)
  for (let i = 0; i < 2304; i++) {
    let light = (random() + random() + random() - 1.5) * 15
    for (const [cx, cy, peak, width] of sources)
      light +=
        peak * Math.exp(-(((i % 48) - cx) ** 2 + (Math.floor(i / 48) - cy) ** 2) / 2 / width ** 2)
    pixels[i] = Math.max(12, Math.min(255, 236 - light))
  }
  return { pixels: Buffer.from(pixels).toString('base64'), x, y, arcsecPerPixel: 0.26 }
}
