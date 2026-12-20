#!/usr/bin/env node
// Operator tool for reviewed codecs only. Local Python runs with the operator’s permissions.
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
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
  const program = `import sys
code = sys.stdin.buffer.read(${source.length}).decode('utf-8')
scope = {}
exec(compile(code, '<codec>', 'exec'), scope)
result = scope['${direction}'](sys.stdin.buffer.read())
assert isinstance(result, bytes)
sys.stdout.buffer.write(result)`
  const cwd = mkdtempSync(join(tmpdir(), 'pack-'))
  try {
    return execFileSync('python3', ['-ISB', '-c', program], {
      cwd,
      env: { PATH: process.env.PATH, HOME: cwd, TMPDIR: cwd },
      input: Buffer.concat([source, input]),
      timeout: 35000,
      killSignal: 'SIGKILL',
      maxBuffer: maxPayload,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
  } catch {
    throw new Error('Local ' + direction + ' failed')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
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
