import ResearchTree, { attributes } from '#lib/research_tree'
import { digest } from '#lib/protocol'
const files = { '.gitattributes': attributes, 'swarm.json': '{}' }
export const snapshot = (other: Record<string, string>) => {
  const all: Record<string, string> = { ...files, ...other }
  return new ResearchTree(
    Object.keys(all)
      .sort()
      .map((path) => ResearchTree.describe(path, Buffer.from(all[path])))
  )
}
export const pointer = (size: number) =>
  'version https://git-lfs.github.com/spec/v1\noid sha256:' + digest('x') + '\nsize ' + size + '\n'
