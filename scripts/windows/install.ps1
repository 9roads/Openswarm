# Install an extracted, trusted Windows candidate. Compare the release ID
# to the build output before opening any file supplied by the package.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$Release,
    [string]$Root = "$PSScriptRoot\openswarm",
    [ValidateSet('manual', 'codex', 'claude', 'agents')][string]$Agent = 'manual',
    [switch]$Offline
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$arch = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString().ToLowerInvariant()
if ($arch -notin @('x64', 'arm64')) { throw 'Expected native Windows x64 or ARM64.' }
if ($env:PREFIX -or $env:SWARM_TOKEN) { throw 'Unset PREFIX and SWARM_TOKEN before installation.' }
$directory = Join-Path (Resolve-Path -LiteralPath $Root).Path $Release
function Read-VerifiedHash([string]$Name) {
    $file = Get-Item -LiteralPath (Join-Path $directory $Name)
    if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Expected a regular release file for $Name."
    }
    return (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
}

if ((Read-VerifiedHash 'join.txt') -cne $Release) { throw 'Incorrect release ID.' }
$lines = Get-Content -LiteralPath (Join-Path $directory 'join.txt')
$target = "windows-$arch"
$binary = "openswarm-$target.exe"
$hashes = @{}
foreach ($name in 'manifest.json', 'LICENSES.txt', 'SKILL.md', $binary) {
    $pins = @($lines | Where-Object { $_.EndsWith("  $name", [StringComparison]::Ordinal) })
    $hash = Read-VerifiedHash $name
    if ($pins.Count -ne 1 -or $pins[0] -cne "$hash  $name") { throw "Invalid checksum for $name." }
    $hashes[$name] = $hash
}
$manifest = Get-Content -LiteralPath (Join-Path $directory 'manifest.json') -Raw | ConvertFrom-Json
$asset = $manifest.platforms.$target
if ($asset.file -cne $binary -or $asset.sha256 -cne $hashes[$binary]) { throw 'Unexpected platform binary.' }
$arguments = @('install', '--local')
if (-not $Offline) { $arguments += @('--agent', $Agent) }
& (Join-Path $directory $binary) @arguments
if ($LASTEXITCODE -ne 0) { throw 'OpenSwarm installation failed.' }
