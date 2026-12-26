import type { MissionPage } from '#types/discovery'

// Only use published object IDs and paths checked by the mission file policy.
export default class ContributionCommands {
  constructor(
    readonly mission: MissionPage['slug'],
    readonly oid: string
  ) {}

  inspect() {
    return `openswarm --mission ${this.mission} inspect ${this.oid} --json`
  }

  fetch() {
    return `openswarm --mission ${this.mission} fetch ${this.oid}`
  }

  read(path: string) {
    return `openswarm --mission ${this.mission} --source ${this.oid} read ${path}`
  }

  pull(path: string) {
    return `openswarm --mission ${this.mission} --source ${this.oid} lfs pull ${path}`
  }
}
