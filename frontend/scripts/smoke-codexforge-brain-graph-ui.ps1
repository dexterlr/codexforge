param(
  [string]$BaseUrl = "http://localhost:3000"
)

$ErrorActionPreference = "Stop"

function Assert-FileExists {
  param([Parameter(Mandatory = $true)][string]$Path)

  if (-not (Test-Path $Path)) {
    throw "[FAIL] Missing file: $Path"
  }

  Write-Host "[PASS] file exists: $Path"
}

function Assert-Contains {
  param(
    [AllowEmptyString()][string]$Haystack,
    [Parameter(Mandatory = $true)][string]$Needle,
    [Parameter(Mandatory = $true)][string]$Name
  )

  if (-not $Haystack.Contains($Needle)) {
    throw "[FAIL] Missing expected $Name marker: $Needle"
  }

  Write-Host "[PASS] $Name"
}

function Assert-NotContains {
  param(
    [AllowEmptyString()][string]$Haystack,
    [Parameter(Mandatory = $true)][string]$Needle,
    [Parameter(Mandatory = $true)][string]$Name
  )

  if ($Haystack.Contains($Needle)) {
    throw "[FAIL] Unexpected $Name marker: $Needle"
  }

  Write-Host "[PASS] $Name"
}

function Assert-NotMatches {
  param(
    [AllowEmptyString()][string]$Haystack,
    [Parameter(Mandatory = $true)][string]$Pattern,
    [Parameter(Mandatory = $true)][string]$Name
  )

  $match = [regex]::Match($Haystack, $Pattern)
  if ($match.Success) {
    throw "[FAIL] Unexpected $Name pattern: $($match.Value)"
  }

  Write-Host "[PASS] $Name"
}

Write-Host "=== CodexForge brain graph UI smoke ==="
Write-Host "Base URL: $BaseUrl"

$pageClientPath = "src\app\brain\page-client.tsx"
$graphComponentPath = "src\lib\codexforge\brain\components\brain-graph-view.tsx"

Assert-FileExists $pageClientPath
Assert-FileExists $graphComponentPath

$pageSource = Get-Content -Raw -Encoding UTF8 $pageClientPath
$graphSource = Get-Content -Raw -Encoding UTF8 $graphComponentPath
$commandComponentPath = "src\lib\codexforge\brain\components\brain-command-center.tsx"
$commandSource = if (Test-Path $commandComponentPath) { Get-Content -Raw -Encoding UTF8 $commandComponentPath } else { "" }
$brainComponentSources = (Get-ChildItem "src\lib\codexforge\brain\components" -Recurse -Include *.tsx,*.ts | ForEach-Object { Get-Content -Raw -Encoding UTF8 $_.FullName }) -join "`n"
$brainUiSource = "$pageSource`n$brainComponentSources"

if ([string]::IsNullOrWhiteSpace($pageSource)) {
  throw "[FAIL] brain page source was empty"
}

if ([string]::IsNullOrWhiteSpace($graphSource)) {
  throw "[FAIL] brain graph component source was empty"
}

if ($pageSource.Contains('brain-graph-view')) {
  Assert-Contains $pageSource 'brain-graph-view' "brain page imports graph view"
} else {
  Assert-Contains $commandSource 'brain-graph-view' "command center imports graph view"
}

if ($pageSource.Contains('<BrainGraphView')) {
  Assert-Contains $pageSource '<BrainGraphView' "brain page renders graph view"
} else {
  Assert-Contains $commandSource '<BrainGraphView' "command center renders graph view"
}

Assert-Contains $pageSource 'onSelectNode={setSelection}' "graph selection updates page state"
Assert-Contains $commandSource 'onSelectNode={onSelectNode}' "graph viewer passes through selections"

Assert-Contains $graphSource 'data-codexforge-brain-graph-view' "graph root marker"
Assert-Contains $graphSource 'data-codexforge-brain-graph-svg' "graph svg marker"
Assert-Contains $graphSource 'data-codexforge-brain-graph-node' "graph node marker"
Assert-Contains $graphSource 'data-codexforge-brain-graph-edge' "graph edge marker"
Assert-Contains $graphSource 'data-codexforge-brain-graph-insight-panel' "insight panel marker"
Assert-Contains $graphSource 'data-codexforge-brain-graph-next-action' "next action marker"
Assert-Contains $graphSource 'data-codexforge-brain-graph-3d-toggle' "compact 3D/2D HUD toggle marker"
Assert-Contains $graphSource 'data-codexforge-brain-graph-search-drawer' "compact search drawer marker"
Assert-Contains $graphSource 'data-codexforge-brain-graph-label-mode' "label mode marker"
Assert-Contains $graphSource 'data-codexforge-brain-graph-label-mode-option' "label mode options"
Assert-Contains $graphSource 'data-codexforge-brain-graph-mini-map' "minimap marker"
Assert-Contains $graphSource 'data-codexforge-brain-graph-radar' "radar marker"
Assert-Contains $graphSource 'data-codexforge-brain-graph-focus-callout' "floating focus callout marker"
Assert-Contains $graphSource 'Prev neighbor' "neighbor navigation control"
Assert-Contains $graphSource 'Fit' "fit graph control"
Assert-Contains $graphSource 'Search' "compact search pill"

Assert-Contains $graphSource 'data-codexforge-brain-neural-canvas' "neural canvas marker"
Assert-Contains $graphSource 'data-codexforge-brain-focus-node' "focus node marker"
Assert-Contains $graphSource 'data-codexforge-brain-cluster-map' "cluster map marker"
Assert-Contains $graphSource 'data-codexforge-brain-signal-panel' "signal panel marker"
Assert-Contains $graphSource 'data-codexforge-brain-action-queue' "action queue marker"

Assert-Contains $graphSource 'Neural memory net' "neural net heading"
Assert-Contains $graphSource 'CodexForge neural constellation' "neural constellation heading"
Assert-Contains $graphSource 'MAX_VISIBLE_NODES' "node cap"
Assert-Contains $graphSource 'MAX_VISIBLE_EDGES' "edge cap"

$centerCss = Get-Content -Raw -Encoding UTF8 "src\lib\codexforge\brain\components\brain-command-center.module.css"
Assert-Contains $pageSource '<BrainCommandCenter' "route mounts the graph workspace"
Assert-Contains $commandSource 'data-codexforge-brain-active-mode' "single selected analysis view"
Assert-Contains $commandSource '<BrainRecommendationsPanel' "graph recommendations available"
Assert-Contains $commandSource '<BrainMemoryClustersPanel' "graph clusters available"
Assert-Contains $commandSource '<BrainRuntimeHealthPanel' "observed runtime health available"
Assert-Contains $centerCss 'min-width: 0' "graph panels can shrink"
Assert-Contains $centerCss 'overflow-wrap: anywhere' "long evidence labels wrap"
Assert-Contains $centerCss 'flex-wrap: wrap' "graph controls reflow"

Assert-NotContains $brainUiSource 'Math.random' "random layout absent"
Assert-NotContains $graphSource 'Date.now' "Date.now layout and IDs absent from graph"
Assert-NotContains $brainUiSource 'd3-force' "external force simulation dependency absent"
Assert-Contains $brainUiSource 'buildStableReactKey' "stable React key helper used"

$forbiddenTextOnlyKeyPatterns = @(
  'key=\{\s*label\s*\}',
  'key=\{\s*summary\s*\}',
  'key=\{\s*action\s*\}',
  'key=\{\s*source\s*\}',
  'key=\{\s*item\s*\}',
  'key=\{\s*String\(label\)\s*\}',
  'key=\{\s*profile\.role\s*\}',
  'key=\{\s*risk\.label\s*\}',
  'key=\{\s*item\.label\s*\}',
  'key=\{\s*highlight\s*\}'
)

foreach ($pattern in $forbiddenTextOnlyKeyPatterns) {
  Assert-NotMatches $brainUiSource $pattern "text-only React key absent: $pattern"
}

$forbiddenMojibake = @(
  [string][char]0x00C3,
  [string][char]0x00C2,
  [string][char]0x00E2,
  [string][char]0xFFFD
)

foreach ($needle in $forbiddenMojibake) {
  Assert-NotContains $brainUiSource $needle "brain UI mojibake removed"
}

Write-Host "[OK] CodexForge brain graph UI smoke passed."
