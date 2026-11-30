<#
  End-to-end test on a real Windows desktop (used by CI; needs an audio output device).

  For each browser: open four tabs (one looping "Beeper" sound with no media controls, one
  "Test Song" with media controls, then two silent ones on top), put Notepad in front, then run
  "MusicFocus.exe --go" twice and check that the song tab and then the beeper tab came
  to the front. Finally checks a sound coming from a window-less process.
#>
param(
    [Parameter(Mandatory)] [string] $Exe,
    [string] $Out = (Join-Path ([IO.Path]::GetTempPath()) 'mf-e2e')
)

$ErrorActionPreference = 'Stop'
$Exe = (Resolve-Path $Exe).Path
New-Item -ItemType Directory -Force $Out | Out-Null
$pages = Join-Path $PSScriptRoot 'pages'
$cycleFile = Join-Path $env:LOCALAPPDATA 'MusicFocus\cycle.txt'
$results = [System.Collections.Generic.List[string]]::new()
$failed = 0

Add-Type @"
using System; using System.Runtime.InteropServices; using System.Text;
public static class Fg {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  public static string Title() { var sb = new StringBuilder(1024); GetWindowText(GetForegroundWindow(), sb, 1024); return sb.ToString(); }
  public static string Process() {
    uint pid; GetWindowThreadProcessId(GetForegroundWindow(), out pid);
    try { return System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; } catch { return "pid " + pid; }
  }
}
"@

function Url([string] $name) { ([Uri](Join-Path $pages $name)).AbsoluteUri }

function Invoke-MF([string[]] $arguments) {
    $p = Start-Process -FilePath $Exe -ArgumentList $arguments -PassThru -Wait
    return $p.ExitCode
}

function Show-File([string] $path, [string] $heading) {
    Write-Host "----- $heading -----"
    if (Test-Path $path) { Get-Content $path | ForEach-Object { Write-Host "  $_" } } else { Write-Host "  (missing)" }
}

function Write-Report([string] $name) {
    $f = Join-Path $Out "$name.txt"
    Invoke-MF @('--report', $f) | Out-Null
    Show-File $f "report: $name"
}

function Press([string] $name) {
    $log = Join-Path $Out "$name.txt"
    $code = Invoke-MF @('--go', '--quiet', '--log', $log)
    Start-Sleep -Milliseconds 700
    $fg = "$([Fg]::Process()) | $([Fg]::Title())"
    Show-File $log "press: $name (exit $code) → foreground: $fg"
    return [pscustomobject]@{ Code = $code; Process = [Fg]::Process(); Title = [Fg]::Title() }
}

function Check([bool] $ok, [string] $what) {
    if ($ok) { $results.Add("PASS  $what") } else { $results.Add("FAIL  $what"); $script:failed++ }
}

function Focus-Notepad {
    Get-Process notepad -ErrorAction SilentlyContinue | Stop-Process -Force
    Start-Process notepad
    Start-Sleep -Seconds 2
    Write-Host "Before pressing, foreground is: $([Fg]::Process()) | $([Fg]::Title())"
}

function Test-Browser([string] $label, [string] $path, [string[]] $firstArgs, [string[]] $moreArgs, [string] $procName, [int] $settle) {
    Write-Host ""
    Write-Host "================ $label ================"
    if (-not $path -or -not (Test-Path $path)) {
        $results.Add("SKIP  $label not installed")
        return
    }
    Remove-Item $cycleFile -ErrorAction SilentlyContinue
    # Browsers hold back autoplay in tabs that were never visible, so start each noisy tab in the
    # foreground, then bury it under quiet tabs (the last one opened ends up active).
    Start-Process -FilePath $path -ArgumentList ($firstArgs + (Url 'beeper.html'))
    Start-Sleep -Seconds $settle
    foreach ($page in 'song.html', 'quiet-A.html', 'quiet-B.html') {
        Start-Process -FilePath $path -ArgumentList ($moreArgs + (Url $page))
        Start-Sleep -Seconds 4
    }
    Focus-Notepad
    Write-Report "$label-before"

    $first = Press "$label-press1"
    $second = Press "$label-press2"
    Write-Report "$label-after"

    Check ($first.Process -eq $procName -and $first.Title.StartsWith('Test Song')) "$label press 1 → song tab (got: $($first.Process) | $($first.Title))"
    Check ($second.Process -eq $procName -and $second.Title.StartsWith('Beeper')) "$label press 2 → beeper tab (got: $($second.Process) | $($second.Title))"

    Get-Process $procName -ErrorAction SilentlyContinue | Stop-Process -Force
    Start-Sleep -Seconds 2
}

function Find-Exe([string[]] $candidates) {
    foreach ($c in $candidates) { if ($c -and (Test-Path $c)) { return $c } }
    return $null
}

# ---------- smoke test with nothing playing ----------
Write-Report 'idle'
$idle = Invoke-MF @('--go', '--quiet', '--log', (Join-Path $Out 'idle-press.txt'))
Show-File (Join-Path $Out 'idle-press.txt') "press with nothing playing (exit $idle)"
Check ((Get-Content (Join-Path $Out 'idle-press.txt') -Raw) -match 'Nothing is playing') "nothing playing → says so"

# ---------- browsers ----------
$chrome = Find-Exe @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe")
$edge = Find-Exe @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe")
$firefox = Find-Exe @("$env:ProgramFiles\Mozilla Firefox\firefox.exe", "${env:ProgramFiles(x86)}\Mozilla Firefox\firefox.exe")

$chromiumArgs = @('--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required',
                  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-session-crashed-bubble')

$chromeProfile = Join-Path $Out 'chrome-profile'
$chromeArgs = $chromiumArgs + "--user-data-dir=$chromeProfile"
Test-Browser 'chrome' $chrome $chromeArgs $chromeArgs 'chrome' 8

try {
    $policy = 'HKLM:\SOFTWARE\Policies\Microsoft\Edge'
    New-Item -Path $policy -Force | Out-Null
    New-ItemProperty -Path $policy -Name HideFirstRunExperience -Value 1 -PropertyType DWord -Force | Out-Null
} catch { Write-Host "could not set Edge policy: $_" }
$edgeProfile = Join-Path $Out 'edge-profile'
$edgeArgs = $chromiumArgs + "--user-data-dir=$edgeProfile"
Test-Browser 'edge' $edge $edgeArgs $edgeArgs 'msedge' 10

$ffProfile = Join-Path $Out 'firefox-profile'
New-Item -ItemType Directory -Force $ffProfile | Out-Null
@'
user_pref("media.autoplay.default", 0);
user_pref("media.autoplay.blocking_policy", 0);
user_pref("media.autoplay.block-webaudio", false);
user_pref("media.block-autoplay-until-in-foreground", false);
user_pref("media.hardwaremediakeys.enabled", true);
user_pref("browser.shell.checkDefaultBrowser", false);
user_pref("browser.startup.homepage_override.mstone", "ignore");
user_pref("browser.startup.page", 0);
user_pref("browser.aboutwelcome.enabled", false);
user_pref("startup.homepage_welcome_url", "");
user_pref("startup.homepage_welcome_url.additional", "");
user_pref("datareporting.policy.dataSubmissionEnabled", false);
user_pref("toolkit.telemetry.reportingpolicy.firstRun", false);
user_pref("browser.tabs.warnOnClose", false);
user_pref("browser.warnOnQuit", false);
user_pref("app.update.disabledForTesting", true);
user_pref("browser.preonboarding.enabled", false);
user_pref("termsofuse.acceptedVersion", 999);
user_pref("termsofuse.acceptedDate", "1700000000000");
user_pref("termsofuse.bypassNotification", true);
user_pref("datareporting.policy.dataSubmissionPolicyBypassNotification", true);
user_pref("browser.newtabpage.enabled", false);
'@ | Set-Content -Encoding ascii (Join-Path $ffProfile 'user.js')
if ($firefox) {
    # Belt and braces for the first-run Terms of Use dialog (it hides the tab strip from accessibility).
    try {
        $dist = Join-Path (Split-Path $firefox) 'distribution'
        New-Item -ItemType Directory -Force $dist | Out-Null
        '{ "policies": { "SkipTermsOfUse": true, "OverrideFirstRunPage": "", "OverridePostUpdatePage": "", "DisableTelemetry": true } }' |
            Set-Content -Encoding ascii (Join-Path $dist 'policies.json')
    } catch { Write-Host "could not write Firefox policies: $_" }
}
Test-Browser 'firefox' $firefox @('-profile', $ffProfile) @('-profile', $ffProfile, '-new-tab') 'firefox' 12

# ---------- sound from a process with no visible window ----------
Write-Host ""
Write-Host "================ windowless ================"
Remove-Item $cycleFile -ErrorAction SilentlyContinue
$wav = Get-ChildItem "$env:WINDIR\Media\*.wav" | Sort-Object Length -Descending | Select-Object -First 1
$player = Start-Process powershell -WindowStyle Hidden -PassThru -ArgumentList @(
    '-NoProfile', '-Command', "`$p = New-Object Media.SoundPlayer '$($wav.FullName)'; `$p.PlayLooping(); Start-Sleep 60")
Start-Sleep -Seconds 4
Focus-Notepad
Write-Report 'windowless-before'
$hidden = Press 'windowless-press'
$log = Get-Content (Join-Path $Out 'windowless-press.txt') -Raw
Check ($log -match 'powershell') "window-less sound is traced to its process (powershell)"
Stop-Process -Id $player.Id -Force -ErrorAction SilentlyContinue
Get-Process notepad -ErrorAction SilentlyContinue | Stop-Process -Force

Write-Host ""
Write-Host "================ RESULTS ================"
$results | ForEach-Object { Write-Host $_ }
if ($failed -gt 0) { Write-Host "$failed check(s) failed"; exit 1 }
Write-Host "all checks passed"
exit 0
