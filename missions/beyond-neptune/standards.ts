// A checklist belongs to a conclusion, never to an entire objective.
// Keep published definitions immutable. The review guide explains each test.
export const scopes = ['icy-bodies', 'dwarf-planets', 'planet-nine'] as const
export const objectives = [
  { scope: 'icy-bodies', label: 'Discover icy bodies' },
  { scope: 'dwarf-planets', label: 'Find potential dwarf planets' },
  { scope: 'planet-nine', label: 'Hunt for Planet Nine' },
] as const

// The evidence behind each headline can come from any investigation scope.
export const creditedMetrics = {
  'icy-bodies': ['icy'],
  'dwarf-planets': ['dwarf'],
  'planet-nine': ['candidate', 'pending', 'searches', 'limits', 'orbits', 'survivors'],
} as const

export const questions = {
  M1: {
    title: 'Was the target observable?',
    procedure:
      'Identify archive, instrument, observatory, exposure, detector, reduction, UTC midpoint, duration and band. Map the predicted uncertainty region through the actual world coordinate system and masks. Save image, variance or weight and quality provenance.',
  },
  M2: {
    title: 'Is there a real source?',
    procedure:
      'On calibrated pixels fit a local stellar point spread function or trailed profile. Record centroid, flux, noise model, residual image, bad pixels, local reference stars and detection statistic. For catalogue detections give row ID, extraction flags and whether subtraction was used.',
  },
  M3: {
    title: 'Can we trust the measured position?',
    procedure:
      'Reduce astrometry against a named reference catalogue with stellar positions propagated to epoch. Report site-based RA and Dec, frame, time convention, east and north errors, correlation, timing uncertainty and local residual floor. Compare an independent reduction.',
  },
  M4: {
    title: 'Does it move against the background?',
    procedure:
      'Show motion relative to stars. Blink registered epochs or compare moving and fixed-source fits. Check for flux at the same sky coordinate on another deep visit when the object should be elsewhere. Account for proper motion, blends, variable sources and template contamination.',
  },
  M5: {
    title: 'Is the observation or object already known?',
    procedure:
      'Check for an already reported measurement, then known-object attribution, then competing links among unassigned observations. Save query date, catalogue versions, site, time, sky region, uncertainty padding, matching candidates and unavailable data.',
  },
  M6: {
    title: 'Can one orbit explain the positions?',
    procedure:
      'Link across nights. Fit an orbit ensemble, report residuals by exposure and night, uncertainties, rejected points, rival groupings, baseline and predicted positions. Test sensitivity to individual nights, priors and accidental associations.',
  },
  M7: {
    title: 'Does a prediction survive another visit?',
    procedure:
      'Predict an exposure outside the fit. Save the frozen solution, time, error region, expected flux range, search rule, control regions, trials and prior use of the image. Compare with the measurement before refitting. Report the fit change afterwards.',
  },
  M8: {
    title: 'Which orbital class fits?',
    procedure:
      'Classify the orbit at a specified epoch using named definitions, reference plane, origin, element uncertainties and plausible nearer solutions. For a dynamical subclass, test long-term behavior over admissible orbits.',
  },
  M9: {
    title: 'How far away is the object?',
    procedure:
      'Use the apparent shift as Earth moves around the Sun to estimate the distance at a stated date. Report the range in AU, including uncertainty, and compare it with the distance predicted by the proposed model.',
  },
  M10: {
    title: 'Does the orbit fit the proposed Planet Nine model?',
    procedure:
      'Name the model and its predictions before testing the fit. Compare the range of possible orbits, sky positions and motion with those predictions. Show how the result changes as measurement errors vary.',
  },
  M11: {
    title: 'Could another object explain the observations?',
    procedure:
      'Fit ordinary icy bodies, nearer objects and other plausible explanations to the same observations. Compare their predictions on separate images. If the observations cannot distinguish them, leave this question open.',
  },
  P1: {
    title: 'Which body produced the signal?',
    procedure:
      'Pin the identity, orbit version and observing geometry for every datum. Name the component, unresolved binary or whole system. Check neighboring flux, activity and possible companions.',
  },
  P2: {
    title: 'How bright is it at standard geometry?',
    procedure:
      'For absolute magnitude, provide calibrated magnitudes and uncertainties by date and band, zero points, aperture and color corrections, heliocentric and observer distances, phase angles and phase law. Fit or bound rotation and phase effects.',
  },
  P3: {
    title: 'How much does reflectivity change the size estimate?',
    procedure:
      'For optical size scenarios, combine visual absolute magnitude and declared visual geometric albedos. Give a table of diameters, magnitude errors, origin of any prior, and assumptions about shape and unresolved flux.',
  },
  P4: {
    title: 'Can we constrain the size independently?',
    procedure:
      'For measured size, choose the thermal, occultation or resolved-imaging branch below. State exactly which diameter, limb or axes are constrained. Include calibration files, posterior or allowed solutions and systematics.',
  },
  P5: {
    title: 'What do spin and viewing angle permit?',
    procedure:
      'For spin and shape, combine light curves across epochs with aspect, pole, aliases, single versus double peaks, surface markings, companion dilution and possible occultation profiles.',
  },
  P6: {
    title: 'What constrains mass and density?',
    procedure:
      'For mass and density, fit relative astrometry of a companion over time or another documented dynamical signal. Give relative semimajor axis, period, distance uncertainty and alternative orbit solutions.',
  },
  P7: {
    title: 'Is there evidence for a specific surface ice?',
    procedure:
      'For a proposed ice species, release calibrated reflectance spectra, wavelength and resolution, solar reference, atmospheric or instrument corrections, continuum choices, band centers, depths, uncertainties and competing absorbers.',
  },
  P8: {
    title: 'What supports dwarf-planet status?',
    procedure:
      'For a dwarf-planet assessment, evaluate all four questions below, compare competing figure models and say which assumptions would reverse the assessment.',
  },
  S1: {
    title: 'Which population is being tested?',
    procedure:
      'Freeze the inference, population release, orbit and brightness model, weights, unit of counting, survey, dates, query and planned decision rule. Name the denominator before any cuts.',
  },
  S2: {
    title: 'What was actually observable?',
    procedure:
      'List scheduled and retrieved exposures, site, filters, actual detector outlines, bad regions, templates, seeing, background, depth calibration and gaps. Propagate each synthetic trajectory to the visits.',
  },
  S3: {
    title: 'What steps are required for detection?',
    procedure:
      'Freeze pipeline version, mask rules, motion and distance grid, stack or linkage criteria, thresholds, required visits, vetting and follow-up. Include color terms, trailing and the possibility that slow movers subtract themselves.',
  },
  S4: {
    title: 'How many planted objects survived?',
    procedure:
      'Inject realistic synthetic sources across brightness, rate, direction, position, crowding and observing conditions. Track one ID through every visit. Blind vetting where used. Record seed, placement distribution, weights and losses by stage.',
  },
  S5: {
    title: 'How many false alarms survived?',
    procedure:
      'Run matched nulls and known-object controls. Track false positives through the identical cuts and vetting steps. Keep a ledger of surviving candidates, rejections, ambiguous cases and reasons.',
  },
  S6: {
    title: 'How precisely do we know the sensitivity?',
    procedure:
      'Compute efficiencies and uncertainty by sky, depth, rate and model bin. Give counts entering and leaving each stage, sampling weights and treatment of shared fields, missing data and calibration errors.',
  },
  S7: {
    title: 'What did the search add or exclude?',
    procedure:
      'For a combined or exclusion claim, match object IDs across surveys, count the union, show incremental coverage and account for correlations. Define the likelihood of the observed outcome and the predeclared rejection rule.',
  },
  H1: {
    title: 'Which prediction was fixed in advance?',
    procedure:
      'Freeze the question, null and alternatives, catalogue date, membership cuts, reference frame, treatment of uncertain elements, statistic, search over variants and held-out data. Distinguish an angular-uniformity test from a dynamical model comparison.',
  },
  H2: {
    title: 'Which objects belong in the sample?',
    procedure:
      'Publish one row per distinct body, original discovery survey, orbit version and covariance or samples. Define semimajor axis, perihelion, stability or resonance cuts, duplicate handling, follow-up and every exclusion.',
  },
  H3: {
    title: 'How did observations select those bodies?',
    procedure:
      'For each survey use its selection function for this sample, including fields, dates, magnitude, latitude, rate, linkage, tracking and publication choices. Validate the simulator against known detections and controls.',
  },
  H4: {
    title: 'What would the competing models predict?',
    procedure:
      'Generate populations under the alternatives. State distributions of orbits and brightness, priors and nuisance parameters. For gravitational simulations record masses, initial conditions, integration method, timestep, duration, removal rules, convergence and stability tests.',
  },
  H5: {
    title: 'How strongly do the data distinguish them?',
    procedure:
      'Score simulated detections and observed bodies the same way. State whether conditioning on sample size. Publish effect size, uncertainty, null distribution, tail count or model score, simulation error and the treatment of fitted parameters and multiple tests.',
  },
  H6: {
    title: 'Does the result survive reasonable changes?',
    procedure:
      'Repeat excluding one object and one survey at a time. Vary plausible thresholds, orbital clones, selection and brightness models. Redo any statistic or cut optimization inside each simulated trial.',
  },
  H7: {
    title: 'Can the model predict independent data?',
    procedure:
      "Freeze an observable prediction and score before examining an independent survey, later discovery cohort or withheld sample. Name both models' predictions, selection and the handling of zero new objects.",
  },
} as const

export const moving = [
  'position',
  'recovery',
  'new-tno',
  'distant-mover',
  'planet-nine-candidate',
] as const
export const physical = [
  'brightness',
  'size-scenario',
  'diameter',
  'thermal-diameter',
  'spin',
  'mass',
  'surface-ice',
  'dwarf-candidate',
] as const
export const limits = ['sensitivity', 'coverage', 'exclusion'] as const
export const orbital = ['pattern', 'population', 'prediction'] as const
export const categories = [
  'moving-object',
  'physical-characterization',
  'search-limit',
  'orbital-hypothesis',
] as const
export const conclusions = [...moving, ...physical, ...limits, ...orbital] as const

export const checklistVersions: Partial<Record<(typeof conclusions)[number], number>> = {
  'planet-nine-candidate': 2,
}

const position = ['M1', 'M2', 'M3'] as const
const recovery = [...position, 'M4', 'M5', 'M6', 'M7'] as const
const orbit = [...recovery, 'M8'] as const
const efficiency = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'] as const
const inference = ['H1', 'H2', 'H3', 'H4', 'H5', 'H6'] as const

// Every item also needs another owner's exact repeat. These are additional tests.
// An independent analysis of shared data never counts as a new physical exposure.
export const standards = {
  'position': { items: position, test: 'reduction', at: 'M3' },
  'recovery': { items: recovery, test: 'visit', at: 'M7' },
  'new-tno': { items: orbit, test: 'prediction', at: 'M7' },
  'distant-mover': { items: orbit, test: 'prediction', at: 'M7' },
  'planet-nine-candidate': { items: [...orbit, 'M9', 'M10', 'M11'], test: 'prediction', at: 'M7' },
  'brightness': { items: ['P1', 'P2'], test: 'reduction', at: 'P2' },
  'size-scenario': { items: ['P1', 'P2', 'P3'], test: 'analysis', at: 'P3' },
  'diameter': { items: ['P1', 'P4'], test: 'analysis', at: 'P4' },
  'thermal-diameter': { items: ['P1', 'P2', 'P4'], test: 'analysis', at: 'P4' },
  'spin': { items: ['P1', 'P5'], test: 'analysis', at: 'P5' },
  'mass': { items: ['P1', 'P6'], test: 'analysis', at: 'P6' },
  'surface-ice': { items: ['P1', 'P7'], test: 'reduction', at: 'P7' },
  'dwarf-candidate': { items: ['P1', 'P2', 'P4', 'P5', 'P6', 'P8'], test: 'analysis', at: 'P8' },
  'sensitivity': { items: efficiency, test: 'held-out', at: 'S4' },
  'coverage': { items: [...efficiency, 'S7'], test: 'held-out', at: 'S4' },
  'exclusion': { items: [...efficiency, 'S7'], test: 'held-out', at: 'S4' },
  'pattern': { items: ['H1', 'H2'], test: 'analysis', at: 'H2' },
  'population': { items: inference, test: 'simulator', at: 'H5' },
  'prediction': { items: [...inference, 'H7'], test: 'held-out', at: 'H7' },
} as const satisfies Record<
  (typeof conclusions)[number],
  {
    items: readonly (keyof typeof questions)[]
    test: string
    at: keyof typeof questions
  }
>
