#!/usr/bin/env node
// Trusted local lab process. Only opaque bytes cross into the two offline containers.
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import PackReceipt from '../../missions/pack/receipt.ts'

const rawSize = 262144
const maxPayload = 1048576
const digest = (data) => createHash('sha256').update(data).digest('hex')

function checkedRecording(data) {
  if (data.length !== rawSize || digest(data) !== PackReceipt.dataset)
    throw new Error('Wrong recording')
  return data
}

function initialize(dir) {
  const script = fileURLToPath(new URL('./evaluator_data.py', import.meta.url))
  const recording = checkedRecording(execFileSync('python3', ['-ISB', script]))
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  mkdirSync(dir, { mode: 0o700 })
  writeFileSync(join(dir, 'signing.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }), {
    flag: 'wx',
    mode: 0o600,
  })
  writeFileSync(join(dir, 'dev.bin'), recording, { flag: 'wx', mode: 0o600 })
  console.log(Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('hex'))
}

function execute(source, direction, input) {
  const name = 'pack-' + randomUUID()
  // Supply source and input on stdin. The key, host directories and the other
  // direction's state are never exposed to the child.
  const program = `import sys
code = sys.stdin.buffer.read(${source.length}).decode('utf-8')
scope = {}
exec(compile(code, '<codec>', 'exec'), scope)
result = scope['${direction}'](sys.stdin.buffer.read())
assert isinstance(result, bytes)
sys.stdout.buffer.write(result)`
  try {
    return execFileSync(
      'docker',
      [
        'run',
        '--pull=never',
        '--rm',
        '--name',
        name,
        '-i',
        '--network=none',
        '--read-only',
        '--memory=256m',
        '--memory-swap=256m',
        '--cpus=1',
        '--pids-limit=16',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges',
        '--user=65534:65534',
        '--ulimit=cpu=12:14',
        PackReceipt.runner,
        'python',
        '-ISB',
        '-c',
        program,
      ],
      {
        input: Buffer.concat([source, input]),
        timeout: 35000,
        maxBuffer: maxPayload,
        stdio: ['pipe', 'pipe', 'ignore'],
      }
    )
  } catch {
    // The Docker client may time out before the container exits.
    try {
      execFileSync('docker', ['rm', '-f', name], { timeout: 5000, stdio: 'ignore' })
    } catch {
      /* --rm already removed it */
    }
    throw new Error('Isolated ' + direction + ' failed')
  }
}

async function evaluate(attempt, base, target = null) {
  const { PACK_RUN_ID: run, PACK_SIGNING_FILE: key, PACK_DATA_FILE: path } = process.env
  if (
    !run ||
    !key ||
    !path ||
    !/^[a-z0-9-]{1,48}$/.test(run) ||
    !/^[0-9a-f-]{36}$/.test(attempt) ||
    !/^[a-f0-9]{40}$/.test(base) ||
    (target !== null && !/^[a-f0-9]{40}$/.test(target))
  )
    throw new Error('Invalid run, attempt or commit')
  const data = checkedRecording(readFileSync(path))
  const chunks = []
  let code = 0
  for await (const chunk of process.stdin) {
    code += chunk.length
    if (code > 16384) throw new Error('Source too large')
    chunks.push(chunk)
  }
  if (!code) throw new Error('Empty source')
  const source = Buffer.concat(chunks)
  const packet = execute(source, 'encode', data)
  if (!packet.length) throw new Error('Empty stream')
  const decoded = execute(source, 'decode', packet)
  const input = {
    source: digest(source),
    code,
    packet: digest(packet),
    bytes: packet.length,
    decoded: digest(decoded),
  }
  const proof = { nonce: randomUUID(), attempt, base, target, run, issued: Date.now() }
  const signature = sign(null, PackReceipt.bytes(input, proof), readFileSync(key)).toString('hex')
  console.log(
    JSON.stringify({
      input,
      receipt: { ...proof, signature },
      exact: data.equals(decoded),
      score: code + packet.length,
    })
  )
}

const [command, argument, target] = process.argv.slice(2)
if (command === 'init') initialize(argument)
else await evaluate(command, argument, target)
