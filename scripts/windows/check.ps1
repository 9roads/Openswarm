# Run only on a disposable Windows worker. Never use a participant's home.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Release,
    [Parameter(Mandatory)][ValidateSet('x64','arm64')][string]$Arch,
    [switch]$RequireWHP
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ([Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString() -ne $Arch) {
    throw 'The worker does not match the candidate architecture.'
}
$tests = Resolve-Path -LiteralPath "tmp/windows-tests/windows-$Arch.test.exe"
$env:USERPROFILE = Join-Path $env:RUNNER_TEMP "OpenSwarm host $([guid]::NewGuid())"
$env:HOME = $env:USERPROFILE
$null = New-Item -Type Directory -Path $env:USERPROFILE
$runtime = Join-Path $env:RUNNER_TEMP "openswarm-ci-$([guid]::NewGuid())"
try {
    & "$PSScriptRoot/install.ps1" -Release $Release -Offline
    $current = Join-Path $env:USERPROFILE '.local/share/openswarm/current'
    $cli = Join-Path $current 'bin/openswarm.exe'
    $installed = (Get-Item -LiteralPath $current).Target
    $version = & $cli version --json | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or -not $version.version) { throw 'CLI version check failed.' }
    & $cli help --json | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'CLI help failed.' }
    & "$PSScriptRoot/install.ps1" -Release $Release -Offline
    if ((Get-Item -LiteralPath $current).Target -ne $installed) { throw 'Repeat install replaced the release.' }
    & $tests -test.v -test.timeout=5m '-test.skip=^TestWindowsMicrosandbox$'
    if ($LASTEXITCODE -ne 0) { throw 'Windows CLI tests failed.' }
    $env:OPENSWARM_TEST_RUNTIME = $runtime
    $env:OPENSWARM_REQUIRE_WHP = [string]$RequireWHP.IsPresent
    & $tests -test.v -test.timeout=8m '-test.run=^TestWindowsMicrosandbox$'
    if ($LASTEXITCODE -ne 0) { throw 'Windows runtime verification failed.' }
} finally {
    foreach ($path in $runtime, $env:USERPROFILE) {
        if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Recurse -Force }
    }
}
