# GitHub's disposable Windows Server runners normally start elevated. Run
# the SDK and VM check as an ordinary user, with its own profile and temp files.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Binary)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
    throw 'Requires a disposable GitHub-hosted Windows runner.'
}
$id = [guid]::NewGuid().ToString('N')
$name = 'osvm' + $id.Substring(0, 12)
$folder = Join-Path $env:RUNNER_TEMP "openswarm-worker-$id"
$secret = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)) + 'aA1!'
$password = ConvertTo-SecureString -String $secret -AsPlainText -Force
$account = New-LocalUser -Name $name -Password $password
try {
    $accountSid = $account.SID.Value
    $null = New-Item -ItemType Directory -Path $folder
    & icacls.exe $folder /grant "*${accountSid}:(OI)(CI)M" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not prepare the disposable worker directory.' }
    $exe = Join-Path $folder 'check.exe'
    Copy-Item -LiteralPath $Binary -Destination $exe
    $stdout = Join-Path $folder 'output.log'
    $stderr = Join-Path $folder 'error.log'
    $settings = @{
        FilePath = $exe
        ArgumentList = @('-test.v', '-test.timeout=8m', '-test.run=^TestWindowsMicrosandbox$')
        WorkingDirectory = $folder
        Credential = [pscredential]::new("$env:COMPUTERNAME\$name", $password)
        LoadUserProfile = $true
        Environment = @{
            TEMP = $folder
            TMP = $folder
            OPENSWARM_TEST_RUNTIME = Join-Path $folder "openswarm-ci-$id"
            OPENSWARM_REQUIRE_WHP = 'False'
        }
        RedirectStandardOutput = $stdout
        RedirectStandardError = $stderr
    }
    $result = Start-Process @settings -PassThru -Wait
    Get-Content -LiteralPath $stdout, $stderr
    if ($result.ExitCode -ne 0) { throw 'Standard-user runtime check failed.' }
} finally {
    Remove-LocalUser -SID $account.SID
    $password.Dispose()
    if (Test-Path -LiteralPath $folder) { Remove-Item -LiteralPath $folder -Recurse -Force }
}
