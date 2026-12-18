// Canonical wire format shared by the standalone signer and the reviewed checker.
// This module has no imports from the application or the submission.
export default class PackReceipt {
  static readonly dataset = '059eb5e91c3664ad199d372fd9b212c37d6876c20b34e3817102ac6cc26ca34b'
  static readonly runner =
    'python@sha256:2d97f6910b16bd338d3060f261f53f144965f755599aab1acda1e13cf1731b1b'
  static readonly version = 'pack-v1'

  static bytes(input: Record<string, unknown>, proof: Record<string, unknown>) {
    return Buffer.from(
      JSON.stringify([
        this.version,
        this.dataset,
        this.runner,
        proof.run,
        proof.nonce,
        proof.issued,
        proof.attempt,
        proof.base,
        proof.target,
        input.source,
        input.code,
        input.packet,
        input.bytes,
        input.decoded,
      ])
    )
  }
}
