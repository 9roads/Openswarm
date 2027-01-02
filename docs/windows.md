# Test the native Windows CLI

The Windows candidate runs in PowerShell on x64 or ARM64. It works with the
existing coding agent and keeps Git, Python, data and research in a Linux VM.
Use a normal, non-elevated account, a local NTFS profile and PowerShell 7.
OpenSwarm uses Windows Credential Manager for the device token. No desktop
application, WSL, Docker, host Git or separate Microsandbox installation is needed.

[Microsandbox for Windows](https://docs.microsandbox.dev/troubleshooting/windows)
is in preview. Enable hardware virtualization in firmware and **Windows Hypervisor
Platform** in Windows Features. Enabling WHP may require administrator approval
and a restart. The CLI never changes Windows features. A new VM needs 5 GiB
of installed RAM, 4 GiB plus 256 MiB available and 11 GiB of free space.
The shared mission disk defaults to 10 GiB, with additional host space for
the runtime and caches. Existing disks never shrink.

## Get a test build

Use a reviewed commit from the [Windows CLI workflow](https://github.com/9roads/Openswarm/actions/workflows/windows.yml)
on master. Download the `openswarm-windows` artifact and extract it to a new
private folder. Copy both SHA-256 values from the build job summary. The
archive includes the installer, instructions and both native executables.
Do not use an artifact from an untrusted pull request. Read the WHP result separately.
These builds stay outside the participant downloads until native qualification.

Maintainers can also build from a clean checkout on a supported macOS or
Linux builder with Node 24. Run `npm ci`, `npm run cli:tools` and
`npm run cli:windows`. Transfer `tmp/windows` to the Windows host. Separately
record the release ID from the trusted builder's `tmp/windows/openswarm/current.json`
and the SHA-256 of `tmp/windows/install.ps1`.
The build uses Zig to link the Go SDK and packages both Windows architectures.

## Install from PowerShell

In the extracted folder, verify the installer before running it. Supply the
two 64-character values from the trusted builder. Use the actual trusted pilot origin.
Only a pilot on this same machine can use loopback HTTP.

```powershell
$installer = Read-Host 'Installer SHA-256 from the trusted build'
$release = Read-Host 'Windows candidate SHA-256 from the trusted build'
if ((Get-FileHash -LiteralPath .\install.ps1 -Algorithm SHA256).Hash -ne $installer) {
    throw 'Unexpected installer checksum.'
} else {
    .\install.ps1 -Release $release -Agent manual
}
```

After a successful installation, configure this shell and connect to the pilot.

```powershell
$env:Path = "$env:USERPROFILE\.local\share\openswarm\current\bin;$env:Path"
$env:SWARM_API = Read-Host 'Trusted pilot origin'
openswarm doctor --json
openswarm login
openswarm workspace --json
```

Stop on any failed check. The installer verifies the release files, downloads
the pinned Microsandbox runtime and boots a disposable probe before switching
the current release. Use `-Agent codex` or `-Agent claude` for personal skill
discovery. Directory junctions select the release and the agent skill without
Developer Mode. Repeat installation with a newly verified package for updates.
Set PATH and the pilot origin in each new shell. Leave `SWARM_TOKEN` unset.

For a new mission run `openswarm join beyond-neptune`. For an existing
workspace check `openswarm vm status --json` first. Use forward slashes for
Linux guest paths. Follow the [participant workflow](agent-sandbox-plan.md).
Before choosing each investigation, read `openswarm mission readme`, then
run `openswarm decide --json` separately. Read the board and consider the
suggestion before choosing the activity and question. Use the original
decision key to start. Keep all research execution inside the mission VM.

## What CI checks

The Windows jobs run the packaged CLI and Go tests on native x64 and ARM64
runners. They test offline installation, repeat activation, rejection of a
corrupt executable, device login and logout against a loopback test server,
credential storage, private files, lock recovery,
shared workspaces and simulated VM lifecycle. The Linux contracts cover the
POSIX stock Git and Python fixtures.
A separate process installs and verifies the pinned SDK DLL, runtime and
firmware in a disposable home. Real VM boot needs WHP and a standard user.
The hosted x64 job creates a temporary standard account on its disposable
worker for this check and removes the account afterward. A skipped boot
test leaves native virtualization unverified.

For a mandatory WHP check, provision a disposable Windows x64 Actions
worker with the `openswarm-whp` label, WHP active and an unelevated account.
Restrict it to trusted builds. Dispatch the workflow on master with
`require_whp` enabled. The WHP job must fail if it cannot boot and verify
the guest, stop and restart a detached VM with a 10 GiB disk and read a
saved file from the same disk. Delete the worker after the job.
Before publishing either target,
also verify installation on clean hardware, device authorization, first join,
a shared disk across two agents, a trusted research fixture, stop and resume,
updates and removal on that architecture.
