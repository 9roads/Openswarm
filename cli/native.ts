// SHA-256 of each file in the corresponding lockfile-verified platform package.
// The SDK loads the addon in the host process. Check it before asking the SDK
// to discover a runtime, which otherwise consults ambient settings.
export const sdkVersion = '0.8.7'
export const native = {
  'darwin-arm64': {
    'microsandbox.darwin-arm64.node':
      '2c9356954c9d4e893ecf1f223addefa9da4b101ebcaeefe424a59ffea9b7750c',
    'bin/msb': '5f2392c9ff838fb6df111d9c178592b5362c57eb29401ebdb0f04c6d58fed1ac',
    'lib/libkrunfw.5.dylib': 'ffce321daf9a1d17c4d6fe6d54104ccce45815630ae6daa81e281050d8055da7',
  },
  'linux-arm64-gnu': {
    'microsandbox.linux-arm64-gnu.node':
      '49290c05efa896bda23295ca8033cf9ae3ca5546a97139010d3edfe1832f42a3',
    'bin/msb': '56130a88978547d97e783e84ac5a95670d3a574d8d954c0c52fb52ba713185f9',
    'lib/libkrunfw.so.5.6.1': '652f4d827cd4c86457d56bd4530a16dd2304afd6f080e12e8f4137bb83637abd',
  },
  'linux-x64-gnu': {
    'microsandbox.linux-x64-gnu.node':
      '4de20fa02a1a0143bbb876ac3822d7ee04d4dd7705ce173e6f1346c4e683b368',
    'bin/msb': 'bb2eca72f33bd845c65c7f693d4e12a2e1c0bab3d6c931aef84af6173b15fc5e',
    'lib/libkrunfw.so.5.6.1': '2b7ac057570c7b83ea418ddb88e5b6f1767427c3bf341837cc47123fdc83e161',
  },
} as const

export const helpers = [
  'runner.py',
  'files.py',
  'git_bridge.py',
  'git_workspace.py',
  'transfer.py',
  'provision.py',
]

export const credentialHelper =
  process.platform === 'darwin' ? 'credential-osxkeychain' : 'credential-libsecret'

// The pinned official Python image contributes these defaults to a saved
// sandbox. They are present before /usr/bin/env can clear a command's env.
export const imageEnvironment = [
  {
    key: 'PATH',
    value: '/usr/local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
  },
  { key: 'GPG_KEY', value: '7169605F62C751356D054A26A821E680E5FA6305' },
  { key: 'PYTHON_VERSION', value: '3.13.14' },
  {
    key: 'PYTHON_SHA256',
    value: '639e43243c620a308f968213df9e00f2f8f62332f7adbaa7a7eeb9783057c690',
  },
]
export const imageRuntime = {
  user: '1000:1000',
  scripts: {},
  shell: '/bin/sh',
  workdir: null,
  entrypoint: null,
  cmd: ['python3'],
  hostname: null,
  logLevel: null,
  metricsSampleIntervalMs: 1000,
  disableMetricsSample: false,
}
