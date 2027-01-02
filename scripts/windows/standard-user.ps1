# GitHub's disposable Windows Server runners normally start elevated. Run
# the entire CLI suite as an ordinary user, with its own profile and temp files.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$Release,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{64}$')][string]$InstallerHash
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
    throw 'Requires a disposable GitHub-hosted Windows runner.'
}
$id = [guid]::NewGuid().ToString('N')
$name = 'osvm' + $id.Substring(0, 12)
$folder = Join-Path $env:RUNNER_TEMP $name
$secret = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)) + 'aA1!'
$password = ConvertTo-SecureString -String $secret -AsPlainText -Force
$account = New-LocalUser -Name $name -Password $password
try {
    $accountSid = $account.SID.Value
    $null = New-Item -ItemType Directory -Path $folder
    & icacls.exe $folder /grant "*${accountSid}:(OI)(CI)M" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not prepare the disposable worker directory.' }
    $inputs = New-Item -ItemType Directory -Path (Join-Path $folder 'tmp')
    Copy-Item -LiteralPath 'tmp/windows', 'tmp/windows-tests' -Destination $inputs.FullName -Recurse
    Copy-Item -LiteralPath "$PSScriptRoot/check.ps1" -Destination $folder
    $stdout = Join-Path $folder 'output.log'
    $stderr = Join-Path $folder 'error.log'
    $summary = Join-Path $folder 'summary.md'
    $settings = @{
        FilePath = Join-Path $PSHOME 'pwsh.exe'
        ArgumentList = @(
            '-NoLogo', '-NoProfile', '-NonInteractive', '-File', '.\check.ps1',
            '-Release', $Release, '-InstallerHash', $InstallerHash, '-Arch', 'x64', '-RequireWHP'
        )
        WorkingDirectory = $folder
        Credential = [pscredential]::new("$env:COMPUTERNAME\$name", $password)
        LoadUserProfile = $true
        Environment = @{
            TEMP = $folder
            TMP = $folder
            RUNNER_TEMP = $folder
            GITHUB_STEP_SUMMARY = $summary
        }
        RedirectStandardOutput = $stdout
        RedirectStandardError = $stderr
    }
    $result = Start-Process @settings -PassThru -Wait
    Get-Content -LiteralPath $stdout, $stderr
    if ($result.ExitCode -ne 0) { throw 'Standard-user CLI check failed.' }
    Get-Content -LiteralPath $summary >> $env:GITHUB_STEP_SUMMARY
} finally {
    Remove-LocalUser -SID $account.SID
    $password.Dispose()
    if (Test-Path -LiteralPath $folder) { Remove-Item -LiteralPath $folder -Recurse -Force }
}
