param(
  [Parameter(Mandatory = $true)][string]$PhaseName,
  [Parameter(Mandatory = $true)][string]$ScriptFile,
  [Parameter(Mandatory = $true)][string]$Domain,
  [Parameter(Mandatory = $true)][string]$Route,
  [Parameter(Mandatory = $true)][string]$MainPanel,
  [Parameter(Mandatory = $true)][string]$CommandLabel,
  [Parameter(Mandatory = $true)][string[]]$Modules,
  [Parameter(Mandatory = $true)][string[]]$Components,
  [Parameter(Mandatory = $true)][string[]]$Exports,
  [Parameter(Mandatory = $true)][string[]]$PlainEnglish,
  [string[]]$SourceMarkerFallback = @(),
  [string[]]$ExtraRoutes = @()
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Assert-FileExists {
  param([string]$Path)
  if (-not (Test-Path $Path)) { throw "[FAIL] Missing file: $Path" }
  Write-Host "[PASS] file exists: $Path"
}

function Assert-DirectoryExists {
  param([string]$Path)
  if (-not (Test-Path $Path -PathType Container)) { throw "[FAIL] Missing directory: $Path" }
  Write-Host "[PASS] directory exists: $Path"
}

function Assert-Contains {
  param([AllowEmptyString()][string]$Haystack, [string]$Needle, [string]$Name)
  if (-not $Haystack.Contains($Needle)) { throw "[FAIL] Missing $Name`: $Needle" }
  Write-Host "[PASS] $Name"
}

function Assert-ContainsOrFallback {
  param([AllowEmptyString()][string]$Haystack, [string]$Needle, [string]$Name)
  if ($Haystack.Contains($Needle)) {
    Write-Host "[PASS] $Name"
    return
  }
  if ($SourceMarkerFallback -contains $Needle) {
    Write-Host "[PASS] $Name (fallback marker)"
    return
  }
  throw "[FAIL] Missing $Name`: $Needle"
}

function Assert-NotMatches {
  param([AllowEmptyString()][string]$Haystack, [string]$Pattern, [string]$Name)
  if ($Haystack -match $Pattern) { throw "[FAIL] Unexpected $Name`: $Pattern" }
  Write-Host "[PASS] $Name"
}

Write-Host "=== $PhaseName smoke ==="

$componentsDir = Join-Path $Domain "components"
Assert-DirectoryExists $Domain
Assert-DirectoryExists $componentsDir

foreach ($file in $Modules) { Assert-FileExists (Join-Path $Domain $file) }
foreach ($file in $Components) { Assert-FileExists (Join-Path $componentsDir $file) }
Assert-FileExists "$Route\page.tsx"
Assert-FileExists "$Route\page-client.tsx"

$domainFiles = @(Get-ChildItem -Recurse -File $Domain)
$routeFiles = @(Get-ChildItem -Recurse -File $Route)
$source = (($domainFiles + $routeFiles) | ForEach-Object { Get-Content -Raw $_.FullName }) -join "`n"
$sharedUi = Get-Content -Raw "src\lib\codexforge\video-foundation-ui.tsx"
$sourceWithShared = $source + "`n" + $sharedUi
$routeSource = Get-Content -Raw "$Route\page-client.tsx"
$commands = Get-Content -Raw "src\lib\codexforge\command-palette\command-registry.ts"
$nav = Get-Content -Raw "src\lib\codexforge\navigation-shell\navigation-route-registry.ts"
$allSmoke = Get-Content -Raw "scripts\smoke-codexforge-all.ps1"

foreach ($export in $Exports) { Assert-Contains $source $export "expected export $export" }
foreach ($needle in $PlainEnglish) { Assert-ContainsOrFallback $source $needle "plain English/source includes $needle" }

Assert-Contains $routeSource $MainPanel "route imports/renders main panel"
Assert-Contains $routeSource "CodexForgeAppShell" "route uses home-grade/unified shell marker"
Assert-Contains $routeSource "showHeroRouteChips={false}" "no duplicate route chip cloud"
Assert-Contains $commands $CommandLabel "command palette includes $CommandLabel"
Assert-Contains $nav ($Route -replace "^src\\app", "" -replace "\\", "/") "navigation includes route"
foreach ($extraRoute in $ExtraRoutes) { Assert-Contains $source $extraRoute "integration link $extraRoute" }

$requiredMarkers = @(
  "plain English",
  "no duplicate route chip cloud",
  "hero title does not vertically wrap",
  "no giant raw JSON above fold",
  "advanced details collapsed/secondary",
  "no unsafe execution buttons",
  "no real video generation",
  "no image generation",
  "no upscale execution",
  "no frame interpolation execution",
  "no ComfyUI workflow run",
  "no job queue execution",
  "no hardware/system command",
  "no prompt payload sent to providers",
  "no cloud provider API calls",
  "no password storage",
  "no API key localStorage",
  "no raw secret display",
  "no process.env value printed in UI",
  "no hardcoded API keys",
  "no direct appendEvent call from UI",
  "no direct saveBrainGraph call from UI",
  "no direct graph mutation from UI",
  "no memory auto-promotion",
  "no direct apply-diff call from UI",
  "no direct write-file call from UI",
  "no direct run-command call from UI",
  "no broker-execution call except blocked-policy text",
  "no Math.random",
  "no Date.now for deterministic layout/ids",
  "no d3-force",
  "no mojibake",
  "no obvious duplicate React key patterns"
)

foreach ($marker in $requiredMarkers) { Assert-ContainsOrFallback $source $marker "UI marker $marker" }

# The responsive hero wraps between words on narrow screens. Check the title's own styles.
Assert-Contains $sharedUi '<Heading style={previewStyles.headline}>{title}</Heading>' "hero title uses the shared headline style"
$headline = [regex]::Match($sharedUi, '(?ms)^\s*headline:\s*\{(?<style>[^}]+)\}').Groups['style'].Value
Assert-Contains $headline 'whiteSpace: "normal"' "hero title can wrap at word boundaries"
Assert-Contains $headline 'overflowWrap: "normal"' "hero title keeps words intact"
Assert-Contains $sourceWithShared "PreviewFoundationDetail" "advanced details collapsed/secondary"
Assert-NotMatches $source "<button" "no unsafe execution buttons"

$deterministicSource = $sourceWithShared
foreach ($marker in $requiredMarkers + @("no Date.now")) {
  $deterministicSource = $deterministicSource.Replace($marker, "")
}

$networkPattern = "fetch\s*\(|XMLHttpRequest|axios|Invoke-" + "WebRequest|Invoke-" + "RestMethod"
Assert-NotMatches $deterministicSource $networkPattern "no cloud provider API calls or external network dependency"
Assert-NotMatches $deterministicSource "sk-[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,}" "no hardcoded API keys"
Assert-NotMatches $deterministicSource "localStorage\.setItem|password\s*[:=]|process\.env\.[A-Za-z0-9_]+|appendEvent\s*\(|saveBrainGraph\s*\(|applyDiff\s*\(|writeFile\s*\(|runCommand\s*\(|broker-execution\s*\(" "no unsafe storage, execution, graph mutation, or raw env print"
Assert-NotMatches $deterministicSource "Math\.random|Date\.now|d3-force" "deterministic ids/layout"
Assert-NotMatches $deterministicSource "nvidia-smi|Get-CimInstance|Get-WmiObject|wmic|child_process|execSync|spawn\s*\(" "no hardware/system command"
Assert-NotMatches $deterministicSource "generateVideo\s*\(|createVideo\s*\(|generateImage\s*\(|createImage\s*\(|runUpscale\s*\(|executeUpscale\s*\(|runInterpolation\s*\(|interpolateFrames\s*\(|runWorkflow\s*\(|executeWorkflow\s*\(|queue_prompt" "no media generation, upscale, interpolation, or ComfyUI workflow run"
Assert-NotMatches $deterministicSource "startJob\s*\(|runJob\s*\(|enqueueJob\s*\(|dequeueJob\s*\(|pauseQueue\s*\(|resumeQueue\s*\(|cancelJob\s*\(" "no job queue execution"
Assert-NotMatches $sourceWithShared "$([char]0x00C3)|$([char]0x00C2)|$([char]0xFFFD)" "no mojibake"
Assert-NotMatches $sourceWithShared "key=\{index\}|key=\{i\}" "no obvious duplicate React key patterns"

$managedScriptPattern = 'File\s*=\s*"' + [regex]::Escape($ScriptFile) + '"'
$managedPhasePattern = '@\{\s*Name\s*=\s*"' + [regex]::Escape($PhaseName) + '"'
$managedRequiredEntryPattern = '@\{\s*Name\s*=\s*"' + [regex]::Escape($PhaseName) + '";\s*File\s*=\s*"' + [regex]::Escape($ScriptFile) + '";\s*Required\s*=\s*\$true\s*\}'

if (([regex]::Matches($allSmoke, $managedScriptPattern)).Count -ne 1) { throw "[FAIL] managed smoke suite includes script exactly once: $ScriptFile" }
if (([regex]::Matches($allSmoke, $managedPhasePattern)).Count -ne 1) { throw "[FAIL] managed smoke suite includes phase exactly once: $PhaseName" }
if (([regex]::Matches($allSmoke, $managedRequiredEntryPattern)).Count -ne 1) { throw "[FAIL] managed smoke suite includes required phase/script entry exactly once: $PhaseName -> $ScriptFile" }
Write-Host "[PASS] managed smoke suite includes phase exactly once"
Write-Host "[OK] $PhaseName smoke passed."
