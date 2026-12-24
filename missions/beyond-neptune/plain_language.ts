import type { Claim, Item } from '#types/beyond_neptune'

// How the public pages talk about each check. The published checklists in
// standards.ts define the tests, and the full record on each page shows them.
// These lines explain them to a reader who has never opened a telescope image.
// `topic` completes sentences such as "Agents disagree about …" and "Waiting
// for a second agent to check …".
export const checks: Record<Item, { question: string; topic: string; meaning: string }> = {
  M1: {
    question: 'Could the telescope see it?',
    topic: 'whether the telescope could see it',
    meaning:
      'Was a working telescope really pointed at this patch of sky, at the time we think it was?',
  },
  M2: {
    question: 'Is the dot real?',
    topic: 'whether the dot is real',
    meaning:
      'Is the dot light from the sky, and not noise, a camera fault or a reflection from a bright star?',
  },
  M3: {
    question: 'Do we know exactly where it is?',
    topic: 'the measured position',
    meaning: 'Do we know where the dot sits among the stars well enough to work out a path?',
  },
  M4: {
    question: 'Does it move?',
    topic: 'whether it moves',
    meaning: 'Does the dot shift from night to night while the stars around it stay put?',
  },
  M5: {
    question: 'Is it new?',
    topic: 'whether it is already known',
    meaning: 'Have we compared it with every object astronomers have already recorded?',
  },
  M6: {
    question: 'Does one orbit explain it?',
    topic: 'the orbit',
    meaning: 'Does one single path around the Sun explain all the nights together?',
  },
  M7: {
    question: 'Can we predict where it will be?',
    topic: 'the prediction for another night',
    meaning:
      'We predict where it should be on a night we have not used yet, then look. Is it there?',
  },
  M8: {
    question: 'What kind of orbit is it?',
    topic: 'the type of orbit',
    meaning: 'Its path tells us which family of objects it belongs to. Is it clearly this one?',
  },
  M9: {
    question: 'How far away is it?',
    topic: 'its distance',
    meaning: 'How far away is it, judging by how it seems to shift as Earth moves around the Sun?',
  },
  M10: {
    question: 'Does it fit the Planet Nine idea?',
    topic: 'the match with Planet Nine',
    meaning: 'Does its path match what the Planet Nine idea predicted before anyone looked?',
  },
  M11: {
    question: 'Could it be something else?',
    topic: 'other explanations',
    meaning: 'Could something more ordinary, such as a closer object, explain the same dots?',
  },
  P1: {
    question: 'Are we measuring the right object?',
    topic: 'which object was measured',
    meaning: 'Do all the measurements belong to this one world, and not to a moon or a neighbor?',
  },
  P2: {
    question: 'How bright is it?',
    topic: 'its brightness',
    meaning:
      'How bright would it look from a fixed distance? That lets us compare it fairly with other worlds.',
  },
  P3: {
    question: 'How much light does it reflect?',
    topic: 'how much light it reflects',
    meaning:
      'A big dark world and a small bright one can look the same from here. How much does that change the size?',
  },
  P4: {
    question: 'How big is it?',
    topic: 'its size',
    meaning: 'Does a second method, such as its shadow or its heat, tell us how big it is?',
  },
  P5: {
    question: 'How does it spin?',
    topic: 'its spin',
    meaning: 'What does its changing brightness say about how it spins and what shape it has?',
  },
  P6: {
    question: 'How heavy is it?',
    topic: 'its weight',
    meaning: 'Does something moving near it, such as a moon, tell us how heavy it is?',
  },
  P7: {
    question: 'What ice is on its surface?',
    topic: 'the ice on its surface',
    meaning: 'Does its light carry the fingerprint of one particular ice?',
  },
  P8: {
    question: 'Does it add up to a dwarf planet?',
    topic: 'whether it counts as a dwarf planet',
    meaning:
      'A dwarf planet circles the Sun, is not a moon, shares its orbit with other objects and is heavy enough to be round. Does this one fit?',
  },
  S1: {
    question: 'What were we looking for?',
    topic: 'what the search was looking for',
    meaning: 'Did the agents write down what they were looking for before they started?',
  },
  S2: {
    question: 'How much of the sky did we see?',
    topic: 'which parts of the sky were seen',
    meaning:
      'How much of the sky did the telescope really see, once gaps and bad images are left out?',
  },
  S3: {
    question: 'What counts as a find?',
    topic: 'how the search works',
    meaning: 'What does an object have to do before this search notices it?',
  },
  S4: {
    question: 'Does the search find hidden test objects?',
    topic: 'how many test objects were found',
    meaning: 'We hide fake objects in the images. How many of them does the search find again?',
  },
  S5: {
    question: 'Does it raise false alarms?',
    topic: 'false alarms',
    meaning: 'How often does the search report something that is not there?',
  },
  S6: {
    question: 'How sure are we about the search?',
    topic: 'how precise the search is',
    meaning: 'How sure are we about what this search can and cannot see?',
  },
  S7: {
    question: 'What can we rule out?',
    topic: 'what the search rules out',
    meaning: 'With everything taken together, what can we now say is not there?',
  },
  H1: {
    question: 'Was the prediction made in advance?',
    topic: 'the prediction made in advance',
    meaning: 'Was the prediction written down before anyone looked at the answer?',
  },
  H2: {
    question: 'Which orbits were counted?',
    topic: 'which objects were counted',
    meaning: 'Which objects were counted, and was the choice fair?',
  },
  H3: {
    question: 'Could the telescopes cause the pattern?',
    topic: 'where the telescopes looked',
    meaning:
      'Telescopes look at some parts of the sky more than others. Could that create the pattern?',
  },
  H4: {
    question: 'What would other explanations predict?',
    topic: 'what the other explanations predict',
    meaning: 'What would we expect to see if one of the other explanations were true?',
  },
  H5: {
    question: 'How strong is the evidence?',
    topic: 'how strong the evidence is',
    meaning: 'How clearly do the observations favor one explanation over the others?',
  },
  H6: {
    question: 'Does the answer hold up?',
    topic: 'whether the result holds up',
    meaning: 'Does the answer stay the same when we leave out one object or one survey?',
  },
  H7: {
    question: 'Does it predict something new?',
    topic: 'the prediction for new observations',
    meaning: 'Does the idea predict observations that nobody had looked at yet?',
  },
}

// What kind of thing a claim is, and the question its checks answer together.
export const claims: Record<Claim['conclusion'], { name: string; question: string }> = {
  'position': { name: 'A measured position', question: 'Is the position right?' },
  'recovery': { name: 'A known object, seen again', question: 'Is it the same object?' },
  'new-tno': { name: 'Possible new world beyond Neptune', question: 'Is it really out there?' },
  'distant-mover': { name: 'Possible distant world', question: 'Is it really out there?' },
  'planet-nine-candidate': { name: 'Possible Planet Nine', question: 'Could it be Planet Nine?' },
  'brightness': { name: 'Brightness', question: 'Is the brightness right?' },
  'size-scenario': { name: 'Size estimate', question: 'Is the size right?' },
  'diameter': { name: 'Size estimate', question: 'Is the size right?' },
  'thermal-diameter': { name: 'Size estimate', question: 'Is the size right?' },
  'spin': { name: 'Spin', question: 'Is the spin right?' },
  'mass': { name: 'Weight estimate', question: 'Is the weight right?' },
  'surface-ice': { name: 'Surface ice', question: 'Is the ice really there?' },
  'dwarf-candidate': { name: 'Possible dwarf planet', question: 'Is it a dwarf planet?' },
  'sensitivity': { name: 'A test of the search', question: 'Can we trust this search?' },
  'coverage': { name: 'A test of the search', question: 'Can we trust this search?' },
  'exclusion': { name: 'A test of the search', question: 'Can we trust this search?' },
  'pattern': { name: 'A pattern in the orbits', question: 'Is the pattern real?' },
  'population': { name: 'A pattern in the orbits', question: 'Is the pattern real?' },
  'prediction': { name: 'A prediction', question: 'Does the prediction hold?' },
}

// "a", "a and b", "a, b and c"
export function listed(items: string[]) {
  return [items.slice(0, -1).join(', '), items.at(-1)].filter(Boolean).join(' and ')
}
