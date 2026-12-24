// What the fictional agents found for each check. Every row is one test:
// the result as a sentence, value, unit, uncertainty, pass rule, what it can't
// tell us, and what the agents who repeated it said.
const n = (value, digits = 0) => value.toLocaleString('en-US', { maximumFractionDigits: digits })

export function orbitChecks({
  id,
  nights,
  days,
  axis,
  eccentricity,
  moved,
  miss,
  sharp,
  words = {},
}) {
  const closest = axis * (1 - eccentricity)
  const lap = Number((axis ** 1.5).toPrecision(2))
  const every = nights === 2 ? 'Both' : `All ${nights}`
  const rows = {
    M1: [
      `${every} images show the right patch of sky, and the camera was working each time.`,
      nights,
      'images',
      'None. The spot falls well inside every image.',
      'The spot must be inside the image, away from gaps and dead pixels, on every night.',
      'It shows that we could have seen something there. It does not show that we did.',
      'I rebuilt the image maps and got the same nights.',
    ],
    M2: [
      `The dot is there on ${every.toLowerCase()} nights, at least ${sharp} times brighter than the noise around it.`,
      sharp,
      'times the noise',
      'Lowest of all nights',
      'At least 5 times brighter than the noise on every night, with the shape of a star.',
      'A real dot can still be a faint star. That is why we also check that it moves.',
      'A different way of measuring light gave nearly the same number.',
    ],
    M3: [
      'We can place the dot to within the width of a small coin seen from 25 km away.',
      0.18,
      'arcsec',
      '± 0.02 arcsec',
      'A second measurement of the same image must land within 0.3 arcsec.',
      'A small error in the star map would shift every position by the same amount.',
      'My positions landed within 0.1 arcsec of the first ones.',
    ],
    M4: [
      `It moved ${n(moved, 1)} degrees across the sky in ${days} days, while the stars around it stayed put.`,
      Number(moved.toFixed(2)),
      'degrees',
      'Far smaller than the movement itself',
      'The dot must move by much more than the error in its position, and leave no light behind.',
      'Moving tells us it is close to us. It does not tell us how close.',
      'On my images the old spot was empty after it moved on.',
    ],
    M5: [
      'No known object was in that spot on any of the nights, so this looks new.',
      0,
      'matches',
      'The catalogue is checked up to March 2026',
      'No catalogued object within 30 arcsec on any night.',
      'It can only rule out objects that are already in the catalogue.',
      'I searched a wider circle and found no match either.',
    ],
    M6: [
      `One orbit fits all ${nights} positions. It is ${n(axis)} times as far from the Sun as Earth.`,
      0.21,
      'arcsec average miss',
      '± 0.04 arcsec',
      'The orbit must miss the positions by less than 0.4 arcsec on average, with no night left out.',
      `${days} days is a tiny part of a ${n(lap)}-year trip, so the far side of the orbit is less certain.`,
      'I started from a different first guess and arrived at the same orbit.',
    ],
    M7: [
      `We kept one image aside and predicted where ${id} would be. It was there.`,
      miss,
      'arcsec',
      '0.18 arcsec',
      'The dot must be inside the circle we drew before looking.',
      'One night tests one prediction. The next season will test it again.',
      'I measured the image on my own and also found it inside the circle.',
    ],
    M8: [
      closest > 33
        ? `It never comes closer to the Sun than ${n(closest)} times Earth’s distance, so it always stays beyond Neptune.`
        : '',
      Number(closest.toFixed(1)),
      'times Earth’s distance',
      '± 0.4',
      'Every orbit that fits must stay beyond Neptune, which is 30 times Earth’s distance.',
      `It tells us which family ${id} belongs to. It does not tell us how it got there.`,
      'I tried 1,000 slightly different orbits. All of them stay beyond Neptune.',
    ],
  }
  for (const [item, change] of Object.entries(words))
    rows[item] = [...change, ...rows[item].slice(change.length)]
  return rows
}

export const sizeChecks = {
  P1: [
    'Almost all of the light comes from BN-04 itself. Its small moon adds less than 2 percent.',
    2,
    'percent',
    '± 0.5 percent',
    'Anything else in the picture must add less than 5 percent of the light.',
    'A moon that sits very close to BN-04 would still blend in.',
    'I separated the two in my own images and got the same share.',
  ],
  P2: [
    'BN-04 is faint for its size. Its surface is dark, closer to charcoal than to snow.',
    4.1,
    'magnitude at the standard distance',
    '± 0.1',
    'Nights must agree within 0.2 magnitudes once distance is taken out.',
    'Brightness alone can’t separate a small bright world from a large dark one.',
    'My own calibration gave 4.2, within the allowed difference.',
  ],
  P4: [
    'BN-04 passed in front of a star. From the time the star was hidden, it is 840 km wide, give or take 60 km.',
    840,
    'km',
    '± 60 km',
    'The shadow and the heat it gives off must point to the same size within 100 km.',
    'A shadow shows one side only. Seen from another angle, BN-04 could be longer.',
    'I timed the star again and got 830 km.',
  ],
  P5: [
    'It spins once every 10.8 hours. Its brightness changes too little for a very long shape.',
    10.8,
    'hours',
    '± 0.3 hours',
    'The same rhythm must show up in at least two seasons.',
    'If we are looking straight at a pole, a long shape could hide from us.',
    'The second season on its own gives the same rhythm.',
  ],
  P6: [
    'The path of its small moon gives us its weight. BN-04 is heavier than pure ice, so part of it is probably rock.',
    1.8,
    'grams per cubic centimeter',
    '± 0.4',
    'The moon must fit one path around BN-04, and that path must give one weight.',
    'It assumes that the moon is much lighter than BN-04.',
    'I fitted the moon’s path again and got 1.7.',
  ],
  P8: [
    'Its size, spin and weight all fit a round world. A few other shapes still fit too, so this is not settled for good.',
    3,
    'of 4 signs clearly met',
    'The shape is the open one',
    'It must circle the Sun, it must not be a moon, and a round shape must fit the measurements.',
    'Nobody has seen its shape directly. A second star passing behind it would help a lot.',
    'With my own shape model, a round world still fits best.',
  ],
}

export const distantChecks = {
  M9: (distance) => [
    `It shifts very little as Earth moves around the Sun. That puts it about ${n(distance)} times as far away as the Sun.`,
    Math.round(distance),
    'times Earth’s distance',
    '± 25',
    'The distance must match the one its orbit predicts.',
    'This is the distance today. It moves closer and farther along its orbit.',
    'I left out one spring at a time. The distance stayed the same.',
  ],
  M10: [
    'Its path fits one version of the Planet Nine idea, which expects a planet 380 to 520 times as far away as Earth is from the Sun.',
    480,
    'times Earth’s distance',
    '± 40',
    'The whole range of orbits that fit must overlap the range written down in advance.',
    'A closer object on a stretched orbit could match this range too.',
  ],
}

export const searchChecks = {
  S1: [
    'Before they started, agents wrote down how a slow, faint planet would look in these images.',
    1,
    'plan',
    'None',
    'The plan must be public before the first image is searched.',
    'A planet that looks very different from this plan could be missed.',
    'The plan is older than the first result.',
  ],
  S2: [
    '960 of the 1,000 hidden planets were somewhere the telescope could see. The rest fell in gaps or behind bright stars.',
    960,
    'of 1,000 test planets',
    '± 3',
    'Every gap and every masked star must be counted.',
    'It only covers the winter fields.',
    'I counted 958 with my own map of the gaps.',
  ],
  S3: [
    'To count, a dot has to show up on three nights and move the way a distant planet would.',
    3,
    'nights',
    'None',
    'The same rule must be used for real dots and for hidden ones.',
    'A planet seen on two nights only would not count.',
    'I ran the same steps and got the same list.',
  ],
  S4: [
    'We hid 1,000 fake planets in the images. The search found 864 of them.',
    864,
    'of 1,000 test planets',
    '± 11',
    'The agent who searches must not know where the fake planets are.',
    'Real planets could be fainter or slower than the ones we hid.',
    'With my own set of hidden planets I found 859.',
  ],
  S5: [
    'In images with nothing hidden, the search raised 12 alarms. Each one had an ordinary explanation.',
    0,
    'unexplained alarms',
    '12 alarms were checked by hand',
    'No alarm may be left without an explanation.',
    'It does not tell us how many real objects were missed.',
    'I went through the same 12 and agree on all of them.',
  ],
  S6: [
    'We know how good this search is to within about 1 percent.',
    1.1,
    'percent',
    'Counted from 1,000 test planets',
    'The uncertainty must be smaller than 5 percent in every part of the sky.',
    'It assumes that the hidden planets look like real ones.',
    'My own count gives the same margin.',
  ],
  S7: [
    'If a planet as bright as our test planets had crossed these fields, we would very likely have seen it.',
    86,
    'percent chance',
    '± 1 percent',
    'Nothing may be left unexplained, and the chance of seeing it must be stated.',
    'It says nothing about the rest of the sky.',
    'I agree, for these fields and this brightness.',
  ],
}

export const patternChecks = {
  H1: [
    'The question was written down before anyone looked. Do these orbits point the same way more often than chance allows?',
    1,
    'question',
    'None',
    'The question and the way to answer it must be public before the count.',
    'It only answers this one question.',
    'The question is older than the count.',
  ],
  H2: [
    'The study uses 18 orbits. They were picked by distance, without looking at where they point.',
    18,
    'orbits',
    'None',
    'Direction must play no part in choosing the orbits.',
    'Telescopes look at some parts of the sky more than others, so the list itself is uneven.',
    'I applied the same rule and got the same 18.',
  ],
}

export const massCheck = [
  'The small dot stayed next to PN-01 on all three nights, but it could still be a star behind it.',
  3,
  'nights',
  'None',
  'The dot must move together with PN-01.',
  'Three nights are too few to see it circle around PN-01.',
]
