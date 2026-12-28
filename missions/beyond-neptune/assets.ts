// These source files also form the identity of the evidence checker.
// All missions already ship checker.ts via the shared build pattern.
export const checkerDependencies = [
  'standards.ts',
  'records.ts',
  'observation_time.ts',
  'exposure.ts',
]

export const beyondAssets = ['catalogue.tsv', 'sources.json', ...checkerDependencies].map(
  (file) => ({
    pattern: 'missions/beyond-neptune/' + file,
    reloadServer: true,
  })
)
