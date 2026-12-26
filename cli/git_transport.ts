import { limits, oidPattern, reference, type MissionInfo } from '../lib/protocol.js'
import type { Guest } from '../types/guest.js'
import { Client } from './client.js'

// Only an authenticated receive-pack reply can establish a refusal. A guest
// exit code or diagnostics alone cannot release a pending publication.
export class AdmissionRefused extends Error {}

// The guest never names a host endpoint, supplies HTTP headers or sees a
// credential. Each SDK stream is good for one Git exchange and one ref.
export default class GitTransport {
  constructor(
    private guest: Guest,
    private info: MissionInfo
  ) {
    GitTransport.validate(info)
  }

  static validate(info: MissionInfo) {
    const url = Client.trustedUrl(info.url)
    if (
      !/^[a-z0-9_-]+\/[a-z0-9_-]+$/.test(info.repo) ||
      info.url !== url.origin + '/' + info.repo + '.git' ||
      (url.protocol !== 'https:' && new URL(Client.origin).protocol !== 'http:') ||
      !oidPattern.test(info.instructions)
    )
      throw new Error('Unexpected repository mapping')
  }

  fetch(oid: string) {
    return this.#transfer(oid, oid === this.info.instructions ? 'refs/heads/main' : reference(oid))
  }

  push(oid: string, ref: string, ticket: string) {
    if (
      !oidPattern.test(oid) ||
      oid === this.info.instructions ||
      ref !== 'refs/swarm/c/' + oid ||
      !ticket ||
      ticket.length > 4096 ||
      !/^[a-zA-Z0-9_.-]+$/.test(ticket)
    )
      throw new Error('Invalid Git grant')
    return this.#transfer(oid, ref, ticket)
  }

  #packets(body: Buffer) {
    // v2 fetch and ls-refs only. Never accept a second command, a truncated
    // packet, or bytes following the flush.
    const packets: string[] = []
    let offset = 0
    while (offset + 4 <= body.length) {
      const prefix = body.toString('latin1', offset, offset + 4)
      if (!/^[\da-f]{4}$/.test(prefix)) break
      const length = Number.parseInt(prefix, 16)
      if (length === 0 && offset + 4 === body.length) return packets
      if (length === 1) {
        offset += 4
        continue
      }
      if (length < 5 || offset + length > body.length) break
      packets.push(body.toString('latin1', offset + 4, offset + length).replace(/\n$/, ''))
      offset += length
    }
    throw new Error('Invalid Git packet')
  }

  #fetchBody(body: Buffer, discovery: boolean, oid: string, ref: string) {
    const [command, ...args] = this.#packets(body)
    if (discovery) {
      const prefixes = args.filter((line) => line.startsWith('ref-prefix '))
      if (
        command !== 'command=ls-refs' ||
        (prefixes.length && !prefixes.includes('ref-prefix ' + ref))
      )
        throw new Error('Unexpected Git discovery request')
      // Git fetch requests abbreviated name variants, and ls-remote can omit
      // the prefix entirely. Send only the canonical ref in either case.
      const prefix = 'ref-prefix ' + ref + '\n'
      const size = (prefix.length + 4).toString(16).padStart(4, '0')
      return Buffer.from('0014command=ls-refs\n0001' + size + prefix + '0000')
    }
    if (
      command !== 'command=fetch' ||
      !args.includes('want ' + oid) ||
      !args.includes('deepen 1') ||
      !args.includes('done') ||
      args.some(
        (line) =>
          line !== 'want ' + oid &&
          !/^(?:agent=git\/[\w. ()-]+|object-format=sha1|thin-pack|no-progress|ofs-delta|wait-for-done|sideband-all|deepen 1|shallow [0-9a-f]{40}|done)$/.test(
            line
          )
      )
    )
      throw new Error('Unexpected Git fetch request')
    return body
  }

  #pushBody(body: Buffer, oid: string, ref: string) {
    const prefix = body.toString('latin1', 0, 4)
    const length = Number.parseInt(prefix, 16)
    const command = '0'.repeat(40) + ' ' + oid + ' ' + ref + '\0'
    const line = body.toString('latin1', 4, length)
    const capabilities = line.slice(command.length).replace(/^ /, '').split(' ')
    const pack = body.subarray(length + 4)
    if (
      !/^[0-9a-f]{4}$/.test(prefix) ||
      length + 4 > 2048 ||
      !line.startsWith(command) ||
      !capabilities.some((name) => /^report-status(-v2)?$/.test(name)) ||
      capabilities.some(
        (name) =>
          !/^(?:report-status(?:-v2)?|side-band-64k|quiet|ofs-delta|object-format=sha1|agent=git\/[\w.()-]+)$/.test(
            name
          )
      ) ||
      body.toString('latin1', length, length + 8) !== '0000PACK' ||
      pack.length <= 32 ||
      pack.length > limits.pack ||
      ![2, 3].includes(pack.readUInt32BE(4)) ||
      pack.readUInt32BE(8) < 1 ||
      pack.readUInt32BE(8) > limits.objects
    )
      throw new Error('Expected one create-only Git command and a bounded pack')
    return body
  }

  async #transfer(oid: string, ref: string, ticket?: string) {
    const timeoutMs = Math.min(120000, this.guest.timeoutMs)
    const signal = AbortSignal.timeout(timeoutMs)
    const service = ticket ? 'git-receive-pack' : 'git-upload-pack'
    const mime = 'application/x-' + service + '-'
    let refusal: AdmissionRefused | undefined
    const exchange = async (step: number, frame: Buffer) => {
      const first = step === 0
      if (step > (ticket ? 1 : 2) || first !== (frame.length === 0))
        throw new Error('Unexpected Git transfer sequence')
      const body = first
        ? undefined
        : ticket
          ? this.#pushBody(frame, oid, ref)
          : this.#fetchBody(frame, step === 1, oid, ref)
      const route = first ? 'info/refs?service=' + service : service
      const accept = mime + (first ? 'advertisement' : 'result')
      const headers: Record<string, string> = { accept, 'user-agent': 'git/openswarm' }
      if (ticket) headers.authorization = 'Bearer ' + ticket
      else headers['git-protocol'] = 'version=2'
      if (!first) headers['content-type'] = mime + 'request'
      const result = await fetch(this.info.url + '/' + route, {
        method: first ? 'GET' : 'POST',
        redirect: 'error',
        signal,
        headers,
        body: body && new Uint8Array(body),
      })
      if (
        result.status !== 200 ||
        result.headers.get('content-type')?.split(';')[0] !== accept ||
        !result.body
      ) {
        await result.body?.cancel()
        throw new Error('Git server refused the transfer (' + result.status + ')')
      }
      const max = step === 2 ? 8 * 1024 * 1024 : 65536
      const chunks: Uint8Array[] = []
      let size = 0
      for await (const chunk of result.body) {
        size += chunk.length
        if (size > max) throw new Error('Git response exceeds the transfer limit')
        chunks.push(chunk)
      }
      const reply = Buffer.concat(chunks)
      if (!size) throw new Error('Missing Git response')
      if (ticket && reply.includes(ticket)) throw new Error('Unexpected credential in Git response')
      if (ticket && !first) {
        // The mission listener advertises plain report-status. Its quarantine
        // and admission refusals name the same reason on both lines. Other
        // errors, including an uncertain publication, are never conclusive.
        const [unpack, update, ...extra] = this.#packets(reply)
        const reason =
          /^unpack ng bad request: ([a-z_]{1,64}|invalid pack, parent or snapshot)$/.exec(
            unpack
          )?.[1]
        if (reason && !extra.length && update === 'ng ' + ref + ' bad request: ' + reason)
          refusal = new AdmissionRefused(reason)
      }
      if (!ticket && step === 1 && !this.#packets(reply).includes(oid + ' ' + ref))
        throw new Error('Git server returned a different tip')
      return reply
    }

    const process = await this.guest.stream(
      [
        '/opt/openswarm/bin/python3',
        '-I',
        '-B',
        '/opt/openswarm/git_bridge.py',
        ticket ? 'push' : 'fetch',
        oid,
        ref,
      ],
      { cwd: this.guest.repo, pipe: true, timeoutMs }
    )
    const stdin = await process.takeStdin().catch(() => undefined)
    if (!stdin) {
      await process.kill().catch(() => undefined)
      throw new Error('Git transport requires a writable SDK pipe')
    }
    let complete = false
    try {
      const header = Buffer.alloc(4)
      let frame = header
      let offset = 0
      let step = 0
      let diagnostics = ''
      for await (const event of process) {
        if (event.kind === 'stderr') {
          if (diagnostics.length < 8192)
            diagnostics += Buffer.from(event.data).toString('utf8', 0, 8192)
          continue
        }
        if (event.kind === 'exited') {
          complete = true
          if (refusal) throw refusal
          if (event.code === 0 && step >= 2 && frame === header && offset === 0) return
          const reason = diagnostics.match(/remote unpack failed: ([\w .,-]{1,140})/)?.[1]
          throw new Error('Git transfer failed' + (reason ? ': ' + reason : ''))
        }
        if (event.kind !== 'stdout') continue
        const data = Buffer.from(event.data)
        let start = 0
        while (start < data.length) {
          const used = data.copy(frame, offset, start)
          offset += used
          start += used
          if (offset < frame.length) break
          offset = 0
          if (frame === header) {
            const size = header.readUInt32BE()
            if (size > (ticket ? limits.pack + 2048 : 65536))
              throw new Error('Oversized Git request')
            frame = Buffer.alloc(size)
            if (size) continue
          }
          if (start !== data.length) throw new Error('Unexpected pipelined Git request')
          const reply = await exchange(step++, frame)
          header.writeUInt32BE(reply.length)
          await stdin.write(header)
          for (let i = 0; i < reply.length; i += 65536)
            await stdin.write(reply.subarray(i, i + 65536))
          frame = header
        }
      }
      throw new Error('Disconnected Git transfer')
    } finally {
      if (!complete) await process.kill().catch(() => undefined)
      await stdin.close().catch(() => undefined)
    }
  }
}
