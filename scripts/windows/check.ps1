# Run only on a disposable Windows worker. Never use a participant's home.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$Release,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$InstallerHash,
    [Parameter(Mandatory)][ValidateSet('x64','arm64')][string]$Arch,
    [switch]$RequireWHP
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ([Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString() -ne $Arch) {
    throw 'The worker does not match the candidate architecture.'
}
$tests = Resolve-Path -LiteralPath "tmp/windows-tests/windows-$Arch.test.exe"
$installer = Resolve-Path -LiteralPath 'tmp/windows/install.ps1'
if ((Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash -ne $InstallerHash) {
    throw 'Unexpected installer checksum.'
}
$testHome = Join-Path $env:RUNNER_TEMP "OpenSwarm host $([guid]::NewGuid())"
$null = New-Item -Type Directory -Path $testHome
$env:USERPROFILE = $env:HOME = $testHome
$runtime = Join-Path $env:RUNNER_TEMP "openswarm-ci-$([guid]::NewGuid())"
try {
    & $installer -Release $Release -Offline
    $current = Join-Path $env:USERPROFILE '.local/share/openswarm/current'
    $cli = Join-Path $current 'bin/openswarm.exe'
    $installed = (Get-Item -LiteralPath $current).Target
    $version = & $cli version --json | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or -not $version.version) { throw 'CLI version check failed.' }
    & $cli help --json | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'CLI help failed.' }
    & $installer -Release $Release -Offline
    if ((Get-Item -LiteralPath $current).Target -ne $installed) { throw 'Repeat install replaced the release.' }
    $corrupt = Join-Path $testHome $Release
    $null = New-Item -Type Directory -Path $corrupt
    foreach ($name in 'join.txt', 'manifest.json', 'LICENSES.txt', 'SKILL.md') {
        Copy-Item -LiteralPath "tmp/windows/openswarm/$Release/$name" -Destination $corrupt
    }
    $binary = "openswarm-windows-$Arch.exe"
    Set-Content -LiteralPath (Join-Path $corrupt $binary) -Value 'corrupt'
    try {
        & $installer -Root $testHome -Release $Release -Offline
        throw 'Accepted a corrupt binary.'
    } catch {
        if ($_.Exception.Message -ne "Invalid checksum for $binary.") { throw }
    }
    if ((Get-Item -LiteralPath $current).Target -ne $installed) { throw 'Failed install replaced the release.' }
    $env:OPENSWARM_TEST_CLI = $cli
    # PowerShell can split a bare dotted flag into '-test' and its suffix.
    & $tests '-test.v' '-test.timeout=5m' '-test.skip=^TestWindowsMicrosandbox$'
    $suiteFailed = $LASTEXITCODE -ne 0
    $env:OPENSWARM_TEST_RUNTIME = $runtime
    $env:OPENSWARM_REQUIRE_WHP = [string]$RequireWHP.IsPresent
    & $tests '-test.v' '-test.timeout=14m' '-test.run=^TestWindowsMicrosandbox$' |
        Tee-Object -Variable runtimeLog
    if ($LASTEXITCODE -ne 0) { throw 'Windows runtime verification failed.' }
    if (-not ($runtimeLog -match '--- PASS: TestWindowsMicrosandbox ')) { throw 'Missing runtime test.' }
    $result = if ($runtimeLog -match '--- PASS: TestWindowsMicrosandbox/WHP ') { 'passed' } else { 'skipped' }
    if ($RequireWHP -and $result -ne 'passed') { throw 'Missing WHP guest verification.' }
    if ($result -eq 'passed') {
        & $installer -Release $Release -Agent codex
        $skill = Join-Path $testHome '.agents/skills/openswarm/SKILL.md'
        $expected = Get-FileHash -LiteralPath "tmp/windows/openswarm/$Release/SKILL.md"
        if ((Get-FileHash -LiteralPath $skill).Hash -ne $expected.Hash) { throw 'Skill activation failed.' }
        $doctor = & $cli doctor --json | ConvertFrom-Json
        if ($LASTEXITCODE -ne 0 -or $doctor.platform -ne "windows-$Arch" -or $doctor.sandbox -ne 'microsandbox') {
            throw 'Installed CLI failed its host checks.'
        }
        Write-Output "Verified the packaged installer, agent skill and doctor on $($doctor.platform)."
    }
    if ($env:GITHUB_STEP_SUMMARY) {
        "Microsandbox verified on Windows $Arch. WHP guest boot $result." >> $env:GITHUB_STEP_SUMMARY
    }
    if ($suiteFailed) { throw 'Windows CLI tests failed.' }
} finally {
    foreach ($path in $runtime, $testHome) {
        if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Recurse -Force }
    }
}
