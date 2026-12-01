param()

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
$root = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $root
$expectedBaselineTag = "codexforge-rendered-product-accessibility-acceptance-clean"
$expectedBaseline = "fe74ece00629cd6cdcbeba0a35e31d0a4ab54f58"
$expectedCreatorCheckpointTag = "codexforge-approved-static-website-creator-foundation-clean"
$expectedCreatorCheckpoint = "a8ea7b5a4b91937152d16279f876364187a2c318"

function Assert-True {
  param([bool]$Condition, [string]$Message)

  if (-not $Condition) {
    throw "[FAIL] $Message"
  }

  Write-Host "[PASS] $Message"
}

function Assert-Contains {
  param(
    [AllowEmptyString()][string]$Haystack,
    [string]$Needle,
    [string]$Message
  )

  Assert-True $Haystack.Contains($Needle) $Message
}

function Assert-NotMatches {
  param(
    [AllowEmptyString()][string]$Haystack,
    [string]$Pattern,
    [string]$Message
  )

  Assert-True (-not [regex]::IsMatch($Haystack, $Pattern)) $Message
}

function Assert-InOrder {
  param(
    [AllowEmptyString()][string]$Text,
    [string[]]$Needles,
    [string]$Message
  )

  $previousIndex = -1
  foreach ($needle in $Needles) {
    $nextIndex = $Text.IndexOf(
      $needle,
      $previousIndex + 1,
      [System.StringComparison]::Ordinal
    )
    Assert-True ($nextIndex -gt $previousIndex) "$($Message): $needle"
    $previousIndex = $nextIndex
  }
}

function Get-Text {
  param([string]$RelativePath)

  return Get-Content -Raw -LiteralPath (Join-Path $root $RelativePath)
}

function Assert-PowerShellParses {
  param([string]$RelativePath)

  $tokens = $null
  $parseErrors = $null
  [System.Management.Automation.Language.Parser]::ParseFile(
    (Join-Path $root $RelativePath),
    [ref]$tokens,
    [ref]$parseErrors
  ) | Out-Null
  Assert-True ($parseErrors.Count -eq 0) "PowerShell parses: $RelativePath"
}

function Assert-NoGitDiff {
  param([string]$RelativePath, [string]$Message)

  $checkpointDiff = ((& git -c core.safecrlf=false diff --relative --name-only "$expectedBaselineTag..$expectedCreatorCheckpointTag" -- $RelativePath 2>$null) | Out-String).Trim()
  Assert-True ([string]::IsNullOrWhiteSpace($checkpointDiff)) $Message
}

Write-Host ""
Write-Host "=== CodexForge Macro Phase B unified Jarvis product experience ==="

$expectedHistoricalPaths = @(
  "docs/codexforge-macro-phase-c-1-rendered-accessibility-repair.md",
  "scripts/smoke-codexforge-all.ps1",
  "scripts/smoke-codexforge-command-palette.ps1",
  "scripts/smoke-codexforge-first-exact-installed-local-model-candidate-declaration.ps1",
  "scripts/smoke-codexforge-free-local-provider-registry-foundation.ps1",
  "scripts/smoke-codexforge-jarvis-live-command-center-ui.ps1",
  "scripts/smoke-codexforge-jarvis-manual-provider-model-selector.ps1",
  "scripts/smoke-codexforge-local-first-jarvis-working-product-loop.ps1",
  "scripts/smoke-codexforge-macro-phase-c-1-rendered-accessibility-repair.ps1",
  "scripts/smoke-codexforge-macro-phase-c-whole-product-hardening.ps1",
  "scripts/smoke-codexforge-openai-compatible-adapter.ps1",
  "scripts/smoke-codexforge-private-alpha-free-first-automatic-routing-policy-integration.ps1",
  "scripts/smoke-codexforge-private-alpha-ollama-local-first-live-acceptance.ps1",
  "scripts/smoke-codexforge-qwen2-5-coder-32b-qualification-controlled-live-acceptance-contract.ps1",
  "scripts/smoke-codexforge-registry-backed-free-local-provider-onboarding-admission-foundation.ps1",
  "scripts/smoke-codexforge-unified-jarvis-product-experience.ps1",
  "src/app/patch-preview-workbench/page-client.tsx",
  "src/app/provider-adapters/page-client.tsx",
  "src/app/video-assets/page-client.tsx",
  "src/app/video-projects/page-client.tsx",
  "src/lib/codexforge/approved-patch-apply/components/ApprovedPatchApplyPanel.tsx",
  "src/lib/codexforge/asset-dependency-tracker/components/AssetDependencyTrackerPanel.tsx",
  "src/lib/codexforge/command-palette/components/CodexForgeCommandPalette.tsx",
  "src/lib/codexforge/command-palette/components/CommandPaletteOverlay.tsx",
  "src/lib/codexforge/local-project-reader/components/ProjectTreePanel.tsx",
  "src/lib/codexforge/patch-preview-workbench/components/PatchPreviewWorkbenchPanel.tsx",
  "src/lib/codexforge/real-patch-preview/components/PatchChangeRequestPanel.tsx",
  "src/lib/codexforge/validation-runner/components/ValidationRunnerPanel.tsx",
  "src/lib/codexforge/video-foundation-ui.tsx",
  "src/lib/codexforge/video-project-workspace/components/VideoProjectWorkspacePanel.tsx"
)

$requiredFiles = @(
  "scripts/smoke-codexforge-unified-jarvis-product-experience.ps1",
  "scripts/smoke-codexforge-all.ps1",
  "scripts/smoke-codexforge-command-palette.ps1",
  "src/app/jarvis/page.tsx",
  "src/app/jarvis/page-client.tsx",
  "src/app/athena/page.tsx",
  "src/lib/codexforge/jarvis-unified-product-ia-map/components/JarvisUnifiedProductShell.tsx",
  "src/lib/codexforge/jarvis-unified-product-ia-map/components/AthenaCommandCenterPanel.tsx",
  "src/lib/codexforge/jarvis-unified-product-ia-map/components/AthenaLiveCommandCenterPanel.tsx",
  "src/lib/codexforge/jarvis-unified-product-ia-map/components/JarvisAdvancedToolsPanel.tsx",
  "src/lib/codexforge/jarvis-chat/components/JarvisChatPanel.tsx",
  "src/lib/codexforge/jarvis-chat/components/JarvisChatPanel.module.css",
  "src/lib/codexforge/jarvis-chat/jarvis-chat-api-client.ts",
  "src/lib/codexforge/jarvis-unified-product-ia-map/components/PrivateAlphaRunPanel.tsx",
  "src/lib/codexforge/jarvis-unified-product-ia-map/components/JarvisUnifiedProductShell.module.css",
  "src/lib/codexforge/navigation-shell/primary-product-area-model.ts",
  "src/lib/codexforge/navigation-shell/components/CodexForgeSidebar.tsx",
  "src/lib/codexforge/navigation-shell/components/CodexForgeShellMobileNav.tsx",
  "src/lib/codexforge/navigation-shell/components/CodexForgeAppShell.tsx",
  "src/lib/codexforge/navigation-shell/navigation-route-registry.ts",
  "src/lib/codexforge/command-palette/command-registry.ts",
  "src/lib/codexforge/navigation/codexforge-routes.ts",
  "src/lib/codexforge/cockpit-navigation-cleanup-user-ux/components/CockpitNavigationCleanupUserUxPanel.tsx",
  "src/lib/codexforge/private-alpha/private-alpha-api-client.ts",
  "src/lib/codexforge/private-alpha/private-alpha-store.server.ts"
)

foreach ($path in $requiredFiles) {
  Assert-True (Test-Path -LiteralPath (Join-Path $root $path) -PathType Leaf) "Required source fixture exists: $path"
}
Assert-PowerShellParses "scripts/smoke-codexforge-unified-jarvis-product-experience.ps1"

Assert-True ($expectedHistoricalPaths.Count -eq 30) "Historical Macro Phase C.1 source inventory declares exactly thirty paths"
Assert-True (@($expectedHistoricalPaths | Sort-Object -Unique).Count -eq 30) "Historical Macro Phase C.1 source inventory paths are unique"
$changedPaths = @(
  (& git diff --relative --name-only "$expectedBaselineTag..$expectedCreatorCheckpointTag" 2>$null) |
    Where-Object { -not [string]::IsNullOrWhiteSpace($_) } |
    Sort-Object -Unique
)
Assert-True ((& git rev-parse "$expectedBaselineTag^{}").Trim() -eq $expectedBaseline) "Historical Macro Phase C.1 tag peels to the exact approved baseline"
Assert-True ((& git rev-parse "$expectedCreatorCheckpointTag^{}").Trim() -eq $expectedCreatorCheckpoint) "Macro Phase D checkpoint tag peels to the exact approved creator commit"
Assert-True ((& git rev-parse "$expectedCreatorCheckpoint^").Trim() -eq $expectedBaseline) "Macro Phase D checkpoint retains the exact approved Macro Phase C.1 parent"
Assert-True ($changedPaths.Count -eq 78) "Macro Phase D committed checkpoint contains exactly 78 paths"
foreach ($path in $expectedHistoricalPaths) {
  Assert-True (Test-Path -LiteralPath (Join-Path $root $path) -PathType Leaf) "Historical Macro Phase C.1 source remains present: $path"
}
foreach ($path in @($changedPaths | Where-Object { $_ -like "*.ps1" })) {
  Assert-PowerShellParses $path
}

$privateAlphaTestRoot = Join-Path $root ".codexforge/private-alpha-tests"
$privateAlphaTestInventory = @()
if (Test-Path -LiteralPath $privateAlphaTestRoot -PathType Container) {
  $privateAlphaTestInventory = @(Get-ChildItem -LiteralPath $privateAlphaTestRoot -Force)
}
Assert-True ($privateAlphaTestInventory.Count -eq 0) ".codexforge/private-alpha-tests is absent or empty"

$jarvisPage = Get-Text "src/app/jarvis/page.tsx"
$jarvisPageClient = Get-Text "src/app/jarvis/page-client.tsx"
$athenaPage = Get-Text "src/app/athena/page.tsx"
$productShell = Get-Text "src/lib/codexforge/jarvis-unified-product-ia-map/components/JarvisUnifiedProductShell.tsx"
$commandCenter = Get-Text "src/lib/codexforge/jarvis-unified-product-ia-map/components/AthenaCommandCenterPanel.tsx"
$livePanel = Get-Text "src/lib/codexforge/jarvis-unified-product-ia-map/components/AthenaLiveCommandCenterPanel.tsx"
$advancedTools = Get-Text "src/lib/codexforge/jarvis-unified-product-ia-map/components/JarvisAdvancedToolsPanel.tsx"
$chatPanel = Get-Text "src/lib/codexforge/jarvis-chat/components/JarvisChatPanel.tsx"
$chatCss = Get-Text "src/lib/codexforge/jarvis-chat/components/JarvisChatPanel.module.css"
$chatApiClient = Get-Text "src/lib/codexforge/jarvis-chat/jarvis-chat-api-client.ts"
$runPanel = Get-Text "src/lib/codexforge/jarvis-unified-product-ia-map/components/PrivateAlphaRunPanel.tsx"
$productCss = Get-Text "src/lib/codexforge/jarvis-unified-product-ia-map/components/JarvisUnifiedProductShell.module.css"
$primaryAreaModel = Get-Text "src/lib/codexforge/navigation-shell/primary-product-area-model.ts"
$sidebar = Get-Text "src/lib/codexforge/navigation-shell/components/CodexForgeSidebar.tsx"
$mobileNav = Get-Text "src/lib/codexforge/navigation-shell/components/CodexForgeShellMobileNav.tsx"
$appShell = Get-Text "src/lib/codexforge/navigation-shell/components/CodexForgeAppShell.tsx"
$navigationRegistry = Get-Text "src/lib/codexforge/navigation-shell/navigation-route-registry.ts"
$commandRegistry = Get-Text "src/lib/codexforge/command-palette/command-registry.ts"
$routeCatalog = Get-Text "src/lib/codexforge/navigation/codexforge-routes.ts"
$cockpitPanel = Get-Text "src/lib/codexforge/cockpit-navigation-cleanup-user-ux/components/CockpitNavigationCleanupUserUxPanel.tsx"
$apiClient = Get-Text "src/lib/codexforge/private-alpha/private-alpha-api-client.ts"
$storeSource = Get-Text "src/lib/codexforge/private-alpha/private-alpha-store.server.ts"
$aggregate = Get-Text "scripts/smoke-codexforge-all.ps1"
$legacyCommandPaletteSmoke = Get-Text "scripts/smoke-codexforge-command-palette.ps1"

Assert-True ($jarvisPage.Trim() -eq 'export { default } from "./page-client";') "/jarvis keeps the canonical page-client render"
Assert-Contains $jarvisPageClient 'return <JarvisUnifiedProductPageClientShell surfaceId="jarvis" />;' "/jarvis selects the Jarvis unified product surface"
Assert-Contains $productShell 'const isPrimaryAthenaSurface = context.surface.id === "jarvis" && !context.route;' "Unified shell recognizes the canonical /jarvis surface"
Assert-True (([regex]::Matches($productShell, 'displayMode="live-product"')).Count -eq 1) "Canonical shell selects live-product exactly once"
Assert-Contains $livePanel 'data-codexforge-jarvis-product-experience="canonical"' "/jarvis renders the canonical Phase B product marker"
Assert-Contains $livePanel 'data-codexforge-athena-display-mode="live-product"' "Internal Athena router identity remains on the live Jarvis product"
Assert-Contains $livePanel '<h1 id="jarvis-workspace-title" className={styles.liveAthenaTitle}>' "Canonical workspace has a labelled product heading"
Assert-Contains $livePanel 'Jarvis Chat' "Canonical workspace uses the Jarvis chat product name"
Assert-NotMatches ($jarvisPage + $jarvisPageClient) 'redirect\(' "/jarvis does not redirect away from the canonical product"

Assert-Contains $athenaPage 'import { redirect } from "next/navigation";' "/athena uses the established server redirect primitive"
Assert-True (([regex]::Matches($athenaPage, 'redirect\("/jarvis"\);')).Count -eq 1) "/athena redirects exactly once to /jarvis"
Assert-NotMatches $athenaPage 'redirect\("/athena"\)' "/athena has no self redirect"
Assert-NotMatches $athenaPage '(?m)^\s*"use client";' "/athena compatibility route is server-owned"
Assert-NotMatches $athenaPage '(?m)^\s*export \{ default \}' "/athena no longer executes a duplicate page re-export"
Assert-NotMatches $athenaPage 'PrivateAlphaRunPanel|JarvisChatPanel|JarvisUnifiedProductPageClientShell|AthenaLiveCommandCenterPanel' "/athena mounts no product client, chat, or run panel"

$liveReturnIndex = $commandCenter.IndexOf('if (displayMode === "live-product") {', [System.StringComparison]::Ordinal)
$liveComponentIndex = $commandCenter.IndexOf('return <AthenaLiveCommandCenterPanel />;', [System.StringComparison]::Ordinal)
$legacyRunPanelIndex = $commandCenter.LastIndexOf('<PrivateAlphaRunPanel />', [System.StringComparison]::Ordinal)
Assert-True (
  $liveReturnIndex -ge 0 -and
  $liveComponentIndex -gt $liveReturnIndex -and
  $legacyRunPanelIndex -gt $liveComponentIndex
) "Live-product route returns before the retained legacy preview branch"
Assert-Contains $livePanel 'JarvisChatPanel,' "Live Jarvis imports the canonical chat owner"
Assert-True (([regex]::Matches($livePanel, '<JarvisChatPanel\s+draftHandoff=\{draftHandoff\}\s*/>')).Count -eq 1) "Reachable live Jarvis product mounts JarvisChatPanel exactly once with the visible draft handoff"
Assert-True (([regex]::Matches($livePanel, '<JarvisAdvancedToolsPanel\s+onUsePrompt=\{setDraftHandoff\}\s*/>')).Count -eq 1) "Reachable live Jarvis preserves unique advanced tools behind one explicit handoff owner"
Assert-Contains $advancedTools '<details' "Advanced context and planning tools use a native collapsed disclosure"
Assert-Contains $advancedTools 'optional, visible, and never auto-sent' "Advanced tools state the visible no-auto-send boundary"
Assert-Contains $advancedTools 'ChatRecallContextPanel' "Reviewed Brain recall remains reachable in Jarvis"
Assert-Contains $advancedTools 'EvidenceGroundedChatPanel' "Evidence-grounded chat remains reachable in Jarvis"
Assert-Contains $advancedTools 'SelfUpgradeConsole' "Self-upgrade planning remains reachable in Jarvis"
Assert-NotMatches $livePanel 'PrivateAlphaRunPanel' "Reachable live Jarvis product does not mount the legacy diagnostic PrivateAlphaRunPanel"
Assert-True (([regex]::Matches($runPanel, 'fetchPrivateAlphaStatus\(\)')).Count -eq 1) "Retained diagnostic run panel owns one status refresh call site"
Assert-Contains $runPanel 'useEffect(() => {' "Retained diagnostic status refresh remains effect-owned"
Assert-Contains $runPanel 'void refreshPanel();' "Retained diagnostic status loads once when its panel mounts"
Assert-NotMatches ($athenaPage + $productShell + $commandCenter + $livePanel + $chatPanel + $runPanel) 'setInterval\s*\(' "Route consolidation introduces no interval polling"

$landmarkBlock = [regex]::Match(
  $livePanel,
  '(?s)const JARVIS_FLOW_LANDMARKS = \[(.*?)\] as const;'
).Groups[1].Value
Assert-True (-not [string]::IsNullOrWhiteSpace($landmarkBlock)) "Jarvis flow landmark fixture is present"
Assert-InOrder $landmarkBlock @(
  'href: "#jarvis-task-workspace"',
  'href: "#jarvis-result-output"',
  'href: "#jarvis-current-run"',
  'href: "#jarvis-model-data-boundary"',
  'href: "#jarvis-activity-audit"',
  'href: "#jarvis-advanced-tools"'
) "Jarvis links to the persistent chat sections and advanced tools"
Assert-Contains $livePanel 'Chats stay on this machine.' "Jarvis identifies local conversation storage"
Assert-True (
  $livePanel.Contains('href="#jarvis-chat-composer"') -and
  $livePanel.Contains('href="#jarvis-review-tools"')
) "Jarvis exposes direct jumps to the composer and project tools"
Assert-Contains $chatPanel 'data-codexforge-jarvis-chat="canonical-local-first"' "Canonical chat exposes a stable product marker"
Assert-True (([regex]::Matches($chatPanel, 'id="jarvis-task-workspace"')).Count -eq 1) "Jarvis exposes one canonical chat workspace landmark"
Assert-Contains $chatPanel '<h2 id="jarvis-chat-panel-title" className={styles.panelTitle}>' "Canonical chat has a labelled feature heading"
Assert-True ([regex]::IsMatch($chatPanel, '<h2 id="jarvis-chat-panel-title"[^>]*>\s*Conversations\s*</h2>')) "Canonical chat identifies the conversation workspace"
Assert-Contains $chatPanel 'id="jarvis-chat-composer"' "Message composer remains directly reachable"
Assert-Contains $chatPanel '<label htmlFor="jarvis-chat-composer" className={styles.composerLabel}>' "Message composer has a programmatic label"
Assert-Contains $chatPanel 'Message Jarvis' "Message composer tells the user what it controls"
Assert-Contains $chatPanel 'id="jarvis-model-data-boundary"' "Model and data-boundary status remains directly reachable"
Assert-Contains $chatPanel '<div><dt>Provider key</dt>' "Canonical chat exposes its exact provider key"
Assert-Contains $chatPanel '<div><dt>Model key</dt>' "Canonical chat exposes its exact model key"
Assert-Contains $chatPanel '<div><dt>Data boundary</dt>' "Canonical chat exposes its exact data boundary"
Assert-Contains $chatPanel 'id="jarvis-current-run"' "Current conversation lifecycle remains directly reachable"
Assert-True ([regex]::IsMatch($chatPanel, '<h3\s+id="jarvis-chat-lifecycle-title"')) "Current conversation has its own heading"
Assert-Contains $chatPanel 'id="jarvis-plan-approval"' "Approval and control actions remain directly reachable"
Assert-Contains $chatPanel '<h3 id="jarvis-chat-action-title" className={styles.sectionTitle}>Current request</h3>' "Approval section labels the current request"
Assert-Contains $chatPanel 'id="jarvis-result-output"' "Conversation messages remain directly reachable"
Assert-Contains $chatPanel 'aria-label="Messages"' "Transcript is labelled as Messages"
Assert-Contains $chatPanel 'id="jarvis-activity-audit"' "Activity and audit remains directly reachable"
Assert-Contains $chatPanel '<summary>Run and audit details</summary>' "Run and audit identifiers use a disclosure"
Assert-True ([regex]::IsMatch($livePanel, '<a[^>]+href="#jarvis-task-workspace">Back to chat</a>')) "Project tools provide a clear return to the chat workspace"

foreach ($chatLandmark in @(
  'id="jarvis-task-workspace"',
  'id="jarvis-model-data-boundary"',
  'id="jarvis-current-run"',
  'id="jarvis-plan-approval"',
  'id="jarvis-result-output"',
  'id="jarvis-activity-audit"'
)) {
  Assert-True (([regex]::Matches($chatPanel, [regex]::Escape($chatLandmark))).Count -eq 1) "Canonical chat landmark occurs exactly once: $chatLandmark"
}
Assert-InOrder $chatPanel @(
  'id="jarvis-task-workspace"',
  'id="jarvis-result-output"',
  'id="jarvis-current-run"',
  'id="jarvis-plan-approval"',
  '<form className={styles.composer}',
  'id="jarvis-activity-audit"',
  'id="jarvis-model-data-boundary"'
) "Canonical chat DOM puts the current request before the composer and places technical details below both"

# The former working-loop run panel remains available only as a developer
# diagnostic. Preserve its provider-classification safety assertions without
# claiming that it owns the reachable /jarvis experience.
Assert-Contains $runPanel 'const displayedProviderId: PrivateAlphaManualProviderId =' "Retained diagnostic provider ID remains limited to executable providers"
Assert-Contains $runPanel '? currentRunClassification.target.providerId' "Retained diagnostic executable-run badge derives from the persisted target"
Assert-Contains $runPanel 'label: "Historical run",' "Retained diagnostic historical runs receive a neutral non-executable badge"
Assert-Contains $runPanel 'const displayedProviderLabel = currentRunProviderLabel ?? selectedProviderLabel;' "Retained diagnostic status prefers the persisted provider"
Assert-Contains $runPanel 'const displayedModelLabel = currentRunModelLabel ?? selectedModelLabel;' "Retained diagnostic status prefers the persisted model"
Assert-Contains $runPanel 'currentRunDataBoundaryLabel ?? selectedDataBoundaryLabel;' "Retained diagnostic status prefers the persisted data boundary"
Assert-Contains $runPanel 'currentRunApprovalModeLabel ?? selectedApprovalModeLabel;' "Retained diagnostic status prefers the persisted approval mode"

foreach ($destination in @(
  'href: "/files"',
  'href: "/patch-preview-workbench"',
  'href: "/validation"',
  'href: "/jarvis-audit"',
  'href: "/jarvis-safety"',
  'href: "/video-workflows"',
  'href: "/provider-adapters"'
)) {
  Assert-Contains $livePanel $destination "Jarvis review destination remains available: $destination"
}
Assert-InOrder $livePanel @(
  'title: "Project Files"',
  'title: "Patch Review"',
  'title: "Validation"',
  'title: "Activity & Audit"',
  'title: "Safety & Settings"',
  'title: "Video planning"',
  'title: "Provider details"'
) "Review destinations keep workflow tools ahead of technical details"

$primaryAreaBlock = [regex]::Match(
  $primaryAreaModel,
  '(?s)export const CODEXFORGE_PRIMARY_PRODUCT_AREAS:[^=]+?= \[(.*?)\] as const;'
).Groups[1].Value
Assert-True (-not [string]::IsNullOrWhiteSpace($primaryAreaBlock)) "Primary product-area fixture is extractable"
Assert-True (([regex]::Matches($primaryAreaBlock, '(?m)^\s{2}\{ label: "Build with Jarvis", href: "/jarvis"')).Count -eq 1) "Primary navigation contains one normal Jarvis workspace entry"
Assert-Contains $primaryAreaBlock '{ label: "Build with Jarvis", href: "/jarvis"' "Primary workspace entry uses a feature-level Jarvis label"
Assert-NotMatches $primaryAreaBlock 'href: "/(?:ai|athena)"|label: "Athena"' "Primary navigation contains no competing legacy AI or Athena workspace"
Assert-NotMatches $primaryAreaBlock 'Developer Diagnostics|phase checkpoint' "Developer and phase diagnostics are absent from the primary product array"
Assert-Contains $sidebar 'CODEXFORGE_PRIMARY_PRODUCT_AREAS.map' "Desktop primary navigation is rendered from the bounded product-area model"
Assert-Contains $mobileNav 'CODEXFORGE_PRIMARY_PRODUCT_AREAS.flatMap' "Mobile primary navigation is rendered from the same bounded product-area model"
Assert-Contains $sidebar 'aria-current={route.href === activeHref ? "page" : undefined}' "Desktop navigation exposes the active route"
Assert-Contains $mobileNav 'aria-current={route.href === activeHref ? "page" : undefined}' "Mobile navigation exposes the active route"
Assert-Contains $sidebar '<summary style={advancedSummary}>Developer Diagnostics</summary>' "Desktop diagnostics remain behind an explicit disclosure"
Assert-Contains $mobileNav '<summary style={developerSummary}>Developer Diagnostics</summary>' "Mobile diagnostics remain behind an explicit disclosure"
Assert-Contains $sidebar '!isPhaseDiagnosticRoute(route)' "Phase routes are filtered from normal desktop navigation"
Assert-Contains $sidebar 'DEVELOPER_ONLY_ROUTE_HREFS' "Legacy cockpit and AI routes remain developer-only in the normal shell"

$primaryRegistryBlock = [regex]::Match(
  $navigationRegistry,
  '(?s)const JARVIS_UNIFIED_PRODUCT_PRIMARY_ROUTE_INPUTS = \[(.*?)\] as const'
).Groups[1].Value
Assert-True (-not [string]::IsNullOrWhiteSpace($primaryRegistryBlock)) "Unified primary route fixture remains registered"
Assert-True (([regex]::Matches($primaryRegistryBlock, 'href: "/jarvis"')).Count -eq 1) "Unified route registry contains one canonical Jarvis route"
Assert-Contains $primaryRegistryBlock 'label: "Build with Jarvis"' "Unified route registry uses the canonical Jarvis label"
Assert-NotMatches $primaryRegistryBlock 'href: "/athena"' "Unified primary route registry has no Athena duplicate"
Assert-Contains $navigationRegistry '"/developer-diagnostics-hub-preview": {' "Developer diagnostics deep link remains registered"
Assert-Contains $navigationRegistry '"/phase-route-grouping-preview": {' "Historical phase-route grouping remains registered"
Assert-True (([regex]::Matches($commandRegistry, 'href: "/jarvis"')).Count -eq 1) "Command palette contains one canonical Jarvis workspace command"
Assert-Contains $commandRegistry 'label: "Build with Jarvis"' "Command palette uses the normal Jarvis product label"
Assert-Contains $commandRegistry 'group: "User features"' "Jarvis command is grouped with user features"
Assert-NotMatches $commandRegistry 'href: "/athena"' "Command palette contains no duplicate Athena route command"
Assert-Contains $commandRegistry 'group: "Developer diagnostics"' "Diagnostic commands remain available in the developer group"
$canonicalJarvisCommandBlock = [regex]::Match(
  $commandRegistry,
  '(?s)buildRouteCommand\(availability, \{\s*id: "open-jarvis-command-center",.*?\}\),'
).Value
Assert-True (-not [string]::IsNullOrWhiteSpace($canonicalJarvisCommandBlock)) "Canonical Jarvis command fixture is extractable"
Assert-Contains $canonicalJarvisCommandBlock 'label: "Build with Jarvis"' "Canonical Jarvis command keeps the product label"
Assert-Contains $canonicalJarvisCommandBlock 'group: "User features"' "Canonical Jarvis command remains a user feature"
Assert-Contains $canonicalJarvisCommandBlock 'href: "/jarvis"' "Canonical Jarvis command targets /jarvis"
$legacyWorkspaceCommandBlock = [regex]::Match(
  $commandRegistry,
  '(?s)const JARVIS_UNIFIED_WORKSPACE_SHELL_PRIMARY_ROUTE_COMMANDS =(.*?)const JARVIS_UNIFIED_WORKSPACE_SHELL_ROUTE_AVAILABILITY ='
).Groups[1].Value
Assert-True (-not [string]::IsNullOrWhiteSpace($legacyWorkspaceCommandBlock)) "Legacy workspace command expansion is extractable"
Assert-InOrder $legacyWorkspaceCommandBlock @(
  'JARVIS_UNIFIED_WORKSPACE_SHELL_WORKSPACES.filter(',
  '(workspace) => workspace.routeHref !== "/jarvis"',
  ').map((workspace) => ({'
) "Legacy workspace command expansion excludes the canonical Jarvis route before mapping commands"
$compatibilityMarker = '// Historical source-smoke marker only: Go to AI Workspace.'
Assert-True (([regex]::Matches($commandRegistry, [regex]::Escape('Go to AI Workspace'))).Count -eq 1) "Historical command-palette phrase occurs exactly once"
Assert-True (
  ([regex]::Matches(
    $commandRegistry,
    '(?m)^\s*// Historical source-smoke marker only: Go to AI Workspace\.\s*$'
  )).Count -eq 1
) "Historical command-palette phrase is anchored to one inert comment"
Assert-Contains $commandRegistry $compatibilityMarker "Compatibility marker text remains explicit"
Assert-True (([regex]::Matches($commandRegistry, 'id: "go-ai-workspace"')).Count -eq 1) "Legacy AI workspace command ID occurs exactly once"
$legacyAiCommandBlock = [regex]::Match(
  $commandRegistry,
  '(?s)buildRouteCommand\(availability, \{\s*id: "go-ai-workspace",.*?\}\),'
).Value
Assert-True (-not [string]::IsNullOrWhiteSpace($legacyAiCommandBlock)) "Legacy AI workspace command fixture is extractable"
Assert-NotMatches $legacyAiCommandBlock '"Go to AI Workspace"' "Compatibility marker creates no executable command label"
Assert-Contains $legacyAiCommandBlock 'label: "Legacy AI Workspace unavailable"' "Legacy AI command truthfully labels the retired standalone workspace"
Assert-Contains $legacyAiCommandBlock 'The compatibility route redirects to the canonical Jarvis workspace' "Legacy AI command explains the compatibility redirect"
Assert-Contains $legacyAiCommandBlock 'group: "Developer diagnostics"' "Legacy AI command stays in developer diagnostics"
Assert-Contains $legacyAiCommandBlock 'href: "/ai"' "Legacy AI command targets only the retained /ai route"
Assert-Contains $legacyCommandPaletteSmoke '"Legacy AI Workspace unavailable",' "Historical command-palette smoke retains the migrated compatibility-label assertion"
Assert-True (([regex]::Matches($legacyCommandPaletteSmoke, '(?i)\bAssert-[A-Za-z0-9-]+\b')).Count -ge 39) "Historical command-palette smoke textual assertion floor is not weakened"
Assert-True (([regex]::Matches($routeCatalog, 'path: "/jarvis"')).Count -eq 1) "Global route catalog contains one canonical Jarvis route"
Assert-Contains $routeCatalog 'label: "Build with Jarvis"' "Global route catalog uses the Jarvis product label"
Assert-NotMatches $routeCatalog 'path: "/athena"' "Global normal route catalog contains no Athena duplicate"
Assert-True (
  [regex]::IsMatch(
    $routeCatalog,
    '(?s)id: "cockpit".*?path: "/codexforge-cockpit".*?showInGlobalNav: false'
  ) -and
  [regex]::IsMatch(
    $routeCatalog,
    '(?s)id: "workspace".*?path: "/ai".*?showInGlobalNav: false'
  )
) "Historical cockpit and AI workspace routes remain accessible but hidden from global navigation"
Assert-Contains $cockpitPanel '<summary style={diagnosticsSummary}>Developer Diagnostics</summary>' "Cockpit retains an explicit diagnostics area"
Assert-Contains $cockpitPanel 'href="/developer-diagnostics-hub-preview"' "Cockpit retains the diagnostic hub deep link"
Assert-Contains $cockpitPanel 'href: "/jarvis",' "Cockpit provides a clear route back to Jarvis"
Assert-Contains $cockpitPanel 'label: "Return to Jarvis",' "Cockpit labels the return to the main Jarvis task flow"

Assert-Contains $livePanel 'aria-labelledby="jarvis-workspace-title"' "Jarvis product heading labels its workspace region"
Assert-Contains $livePanel 'aria-label="Jarvis workspace sections"' "Jarvis flow navigation has an accessible label"
Assert-Contains $livePanel 'aria-label="Jarvis review destinations"' "Jarvis review shortcuts have an accessible label"
Assert-Contains $livePanel '<details className={styles.privateAlphaTechnicalDetails}>' "Hero model, data, approval, limits, and links begin in a native collapsed disclosure"
Assert-Contains $livePanel 'About local chat' "Hero disclosure describes the local chat information it opens"
Assert-Contains $livePanel '<nav' "Detailed review destinations use navigation semantics"
Assert-Contains $livePanel 'aria-label="Jarvis project and review tools"' "Detailed review destinations have an accessible label"
Assert-Contains $chatPanel 'aria-labelledby="jarvis-chat-panel-title"' "Canonical chat workspace is labelled by its visible heading"
Assert-Contains $chatPanel '<details' "Canonical chat keeps exact model and data evidence in a native collapsed disclosure"
Assert-Contains $chatPanel 'className={styles.boundarySummary}' "Canonical chat model and data disclosure uses its keyboard-focusable summary"
Assert-Contains $chatPanel 'Model for new messages · {newTurnModel}' "The model and data disclosure names the reported model for new turns"
Assert-True (
  $chatPanel.Contains('aria-busy={initialLoading}') -and
  $chatPanel.Contains('id={GLOBAL_BUSY_REASON_ID} className={styles.busyNotice} role="status"')
) "Canonical chat announces its busy state and marks loading history"
Assert-Contains $chatPanel '<label htmlFor="jarvis-chat-composer" className={styles.composerLabel}>' "Canonical chat textarea has a programmatic label"
Assert-Contains $chatPanel 'role="alert"' "Canonical chat error state is announced assertively"
Assert-Contains $chatPanel 'role="status"' "Canonical chat success state is announced politely"
Assert-Contains $chatPanel 'role="log" aria-live="polite"' "Canonical transcript exposes ordered message updates as a polite log"
Assert-Contains $chatPanel 'aria-current={selectedId === summary.conversationId ? "page" : undefined}' "Selected conversation is exposed without relying on colour"
Assert-Contains $chatPanel 'disabled={navigationLocked}' "Conversation navigation locks during exact local synchronization"
Assert-Contains $chatPanel 'aria-describedby={navigationLocked ? GLOBAL_BUSY_REASON_ID : undefined}' "Disabled conversation navigation references its visible reason"
Assert-Contains $chatPanel 'You can write a message once the chat finishes loading.' "Cross-chat loading state explains why the composer is unavailable"
Assert-Contains $chatCss '.primaryButton:focus-visible,' "Canonical chat controls retain visible keyboard focus"
Assert-Contains $chatCss '.boundarySummary:focus-visible' "Collapsed model and data summary retains visible keyboard focus"
Assert-Contains $chatCss '@media (prefers-reduced-motion: reduce)' "Canonical chat respects reduced-motion preferences"

Assert-Contains $runPanel 'aria-label="Jarvis task, approval, and execution workspace"' "Retained diagnostic task workspace keeps its accessible label"
Assert-Contains $runPanel 'aria-busy={loadState === "loading" || actionInFlight !== null}' "Retained diagnostic loading and action state remains accessible"
Assert-Contains $runPanel '<label className={styles.privateAlphaField} htmlFor={requestFieldId}>' "Retained diagnostic task textarea keeps its programmatic label"
Assert-Contains $runPanel '<textarea' "Retained diagnostic exposes its real task textarea"
Assert-Contains $runPanel 'hidden={currentRun !== null}' "Retained diagnostic active run removes its locked composer from visual, accessibility, and keyboard order"
Assert-Contains $productCss '.privateAlphaSection[hidden] {' "Retained diagnostic hidden sections keep an explicit CSS contract"
Assert-Contains $productCss 'display: none;' "Retained diagnostic hidden composer is removed from layout"
Assert-Contains $runPanel 'aria-live="assertive"' "Retained diagnostic error state is announced assertively"
Assert-Contains $runPanel 'aria-live="polite"' "Retained diagnostic loading and success state is announced politely"
Assert-Contains $runPanel 'role="tablist"' "Retained diagnostic run views keep tab-list semantics"
Assert-Contains $runPanel 'role="tab"' "Retained diagnostic run controls keep tab semantics"
Assert-Contains $runPanel 'role="tabpanel"' "Retained diagnostic run content keeps tab-panel semantics"
Assert-Contains $runPanel 'aria-selected={isSelected}' "Retained diagnostic selected tab state remains exposed"
Assert-True ([regex]::IsMatch($runPanel, 'aria-controls=\{\x60\$\{tabBaseId\}-panel\x60\}')) "Every retained diagnostic tab identifies its stable mounted panel"
Assert-True ([regex]::IsMatch($runPanel, 'id=\{\x60\$\{tabBaseId\}-panel\x60\}')) "Retained diagnostic run views keep one stable mounted panel ID"
Assert-Contains $runPanel 'tabIndex={isSelected ? 0 : -1}' "Retained diagnostic tabs implement roving focus"
Assert-Contains $runPanel 'function handlePanelTabKeyDown(' "Retained diagnostic tabs keep their bounded keyboard handler"
foreach ($key in @('"ArrowRight"', '"ArrowLeft"', '"Home"', '"End"')) {
  Assert-Contains $runPanel ('event.key === ' + $key) "Retained diagnostic tab keyboard navigation supports $key"
}
Assert-Contains $productCss '.jarvisFlowLink:focus-visible,' "Flow links retain visible keyboard focus"
Assert-Contains $productCss '.privateAlphaTab:focus-visible,' "Run-view tabs retain visible keyboard focus"
Assert-Contains $productCss '@media (prefers-reduced-motion: reduce)' "Reduced-motion preferences are respected"

$media1180Start = $productCss.IndexOf('@media (max-width: 1180px)', [System.StringComparison]::Ordinal)
$media920Start = $productCss.IndexOf('@media (max-width: 920px)', [System.StringComparison]::Ordinal)
$media640Start = $productCss.IndexOf('@media (max-width: 640px)', [System.StringComparison]::Ordinal)
Assert-True ($media1180Start -ge 0 -and $media920Start -gt $media1180Start -and $media640Start -gt $media920Start) "Product CSS defines ordered responsive breakpoints"
$media1180Block = $productCss.Substring($media1180Start, $media920Start - $media1180Start)
$media920Block = $productCss.Substring($media920Start, $media640Start - $media920Start)
$media640Block = $productCss.Substring($media640Start)
$desktopCssBlock = $productCss.Substring(0, $media1180Start)
Assert-True (
  [regex]::IsMatch(
    $desktopCssBlock,
    '(?s)\.privateAlphaWorkspace\s*\{\s*display:\s*grid;\s*grid-template-columns:[^;]+;\s*grid-template-areas:\s*"task side"\s*"result side";'
  )
) "Retained diagnostic desktop workflow preserves its historical CSS grid areas"
foreach ($gridAreaContract in @(
  @{ ClassName = "privateAlphaTaskColumn"; Area = "task" },
  @{ ClassName = "privateAlphaSideColumn"; Area = "side" },
  @{ ClassName = "privateAlphaResultColumn"; Area = "result" }
)) {
  Assert-True (
    [regex]::IsMatch(
      $desktopCssBlock,
      ('(?s)\.' + $gridAreaContract.ClassName + '\s*\{\s*grid-area:\s*' + $gridAreaContract.Area + ';\s*\}')
    )
  ) "Retained diagnostic desktop workflow maps $($gridAreaContract.ClassName) to $($gridAreaContract.Area)"
}
Assert-True (
  [regex]::IsMatch(
    $desktopCssBlock,
    '(?s)\.privateAlphaWorkspace\[data-codexforge-private-alpha-has-current-run="true"\]\s*\{\s*grid-template-areas:\s*"result side";\s*\}'
  )
) "Retained diagnostic active-run desktop layout removes its empty task row"
Assert-True (
  [regex]::IsMatch(
    $desktopCssBlock,
    '(?s)\.privateAlphaWorkspace\[data-codexforge-private-alpha-has-current-run="true"\]\s*\.privateAlphaTaskColumn\s*\{\s*display:\s*none;\s*\}'
  )
) "Retained diagnostic active-run desktop layout hides its empty task wrapper"
Assert-Contains $media920Block '.privateAlphaWorkspace {' "Retained diagnostic narrow contract targets its workflow layout"
Assert-Contains $media920Block 'display: flex;' "Retained diagnostic narrow workflow uses a single flex column"
Assert-Contains $media920Block 'flex-direction: column;' "Retained diagnostic narrow workflow follows its DOM order"
Assert-InOrder $media920Block @(
  '.privateAlphaTaskColumn,',
  '.privateAlphaSideColumn,',
  '.privateAlphaResultColumn {',
  'display: contents;'
) "Retained diagnostic responsive wrappers release content in DOM order"
Assert-NotMatches $media920Block '(?m)^\s*order\s*:' "Retained diagnostic workflow has no CSS order override that could diverge from screen-reader order"
Assert-True ([regex]::IsMatch($media1180Block, '\.jarvisWorkspaceHeroLayout\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) minmax\(220px, 0\.56fr\)')) "The desktop hero bounds the local chat details column"
Assert-True ([regex]::IsMatch($desktopCssBlock, '\.jarvisReviewShortcuts\s*\{[^}]*flex-wrap:\s*wrap;')) "The main Jarvis shortcuts can wrap onto another line"
Assert-True ([regex]::IsMatch($desktopCssBlock, '\.liveAthenaQuickLinks\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit, minmax\(min\(100%, 200px\), 1fr\)\);')) "Project tool cards fit within narrow screens"
Assert-Contains $media640Block 'width: 100%;' "Mobile controls expand to usable width"
Assert-Contains $media640Block 'flex: 1 1 120px;' "Mobile run-view tabs stay horizontal and wrapping for Left/Right semantics"
Assert-True ([regex]::IsMatch($media920Block, '\.jarvisWorkspaceHeroLayout\s*\{[^}]*grid-template-columns:\s*1fr;')) "Narrow screens stack the workspace header in reading order"
Assert-Contains $chatCss '.workspace {' "Canonical chat owns a responsive conversation workspace"
Assert-Contains $chatCss 'grid-template-columns: minmax(220px, 0.7fr) minmax(0, 2.3fr);' "Canonical chat gives desktop history and transcript bounded columns"
Assert-True ([regex]::IsMatch($chatCss, '(?s)@media \(max-width: 820px\).*?\.workspace\s*\{\s*grid-template-columns:\s*1fr;')) "Canonical chat collapses history and transcript to one column on mobile"
Assert-True ([regex]::IsMatch($chatCss, '(?s)@media \(max-width: 560px\).*?\.boundaryGrid,\s*\.historyList,\s*\.advancedGrid,\s*\.handoffEnvelope,\s*\.handoffProvenance\s*\{\s*grid-template-columns:\s*1fr;')) "Canonical chat facts and reviewed Creator handoff evidence collapse to one column on narrow mobile"
Assert-NotMatches $chatCss '(?m)^\s*order\s*:' "Canonical chat CSS does not reorder content away from DOM order"
Assert-Contains $appShell '@media (max-width: 859px)' "Unified shell defines its narrow-screen breakpoint"
Assert-Contains $appShell 'grid-template-columns: minmax(0, 1fr) !important;' "Unified shell becomes one column on narrow screens"
Assert-Contains $mobileNav '@media (min-width: 860px)' "Mobile navigation is bounded to compact screens"

Assert-Contains $chatPanel 'runtime?.modelKey ?? runtimeUnavailableLabel' "Jarvis displays the reported model key or its unavailable status"
Assert-Contains $chatPanel 'runtime?.dataBoundary ?? runtimeUnavailableLabel' "Jarvis displays the reported data boundary or its unavailable status"
Assert-Contains $chatPanel 'After approval, you choose when to run it.' "Jarvis displays the approval and execution boundary"
Assert-Contains $chatPanel '<div><dt>Output limit</dt><dd>{runtime ? <>{runtime.maximumOutputTokens.toLocaleString()} tokens</> : runtimeUnavailableLabel}</dd></div>' "Jarvis displays the reported output ceiling or its unavailable status"
Assert-Contains $chatPanel 'Earlier messages are included only when you explicitly choose conversation context.' "Jarvis displays the opt-in context boundary"
Assert-Contains $chatPanel 'Execution starts one local attempt. Automatic retries are off.' "Jarvis explains its one-attempt execution and retry boundary"
Assert-Contains $chatPanel '<div><dt>Cost</dt><dd>No provider token charge</dd></div>' "Canonical chat displays its local cost boundary"
Assert-Contains $chatPanel 'Approve this run' "Canonical chat keeps explicit approval visible"
Assert-Contains $chatPanel 'Execute one response' "Canonical chat keeps execution separate from approval"
Assert-Contains $chatPanel 'Streaming, cloud fallback, retry, and model substitution are unavailable.' "Canonical chat keeps unavailable routing behavior explicit"

Assert-Contains $runPanel 'role="note"' "Retained diagnostic safety invariants remain exposed as a note"
Assert-Contains $runPanel 'One execution attempt only. No paid execution, retry, fallback, rerouting' "Retained diagnostic safety note preserves one attempt and no paid/retry/fallback/rerouting"
Assert-Contains $runPanel 'after persistence, or provider/model substitution. Both kill-switch' "Retained diagnostic safety note preserves no substitution and both checkpoints"
Assert-Contains $runPanel 'checkpoints remain active, provider and credential checks stay server-only,' "Retained diagnostic safety note preserves server-only checks"
Assert-Contains $runPanel 'and approval and execution always require separate manual actions.' "Retained diagnostic safety note preserves separate manual actions"
Assert-Contains $runPanel 'Approval and' "Retained diagnostic keeps approval guidance visible"
Assert-Contains $runPanel 'execution remain two separate operator actions.' "Retained diagnostic keeps execution separate from approval"
Assert-Contains $runPanel 'data-codexforge-private-alpha-cloud-acknowledgement="required"' "Retained diagnostic cloud-transfer acknowledgement remains explicit"
Assert-Contains $runPanel 'data-codexforge-private-alpha-cloud-execution-acknowledgement="required"' "Retained diagnostic cloud execution acknowledgement remains explicit and separate"
Assert-Contains $runPanel 'data-codexforge-private-alpha-groq-free-tier-execution-confirmation="required"' "Retained diagnostic Groq Free-tier execution confirmation remains explicit"
Assert-Contains $runPanel 'this run allows one execution attempt' "Retained diagnostic local execution states the one-attempt boundary"
Assert-Contains $runPanel 'local-machine data boundary' "Retained diagnostic local execution names its data boundary"
Assert-Contains $runPanel 'Nothing retries or reroutes automatically.' "Retained diagnostic failure guidance preserves no retry or reroute"
Assert-Contains $runPanel 'there is no automatic routing, retry, or fallback.' "Retained diagnostic cloud execution preserves no routing, retry, or fallback"
Assert-Contains $runPanel 'data-codexforge-jarvis-start-another-task="isolated-reset"' "Retained diagnostic Start another task remains a deliberate isolated reset"
Assert-Contains $runPanel 'Start another task' "Retained diagnostic explains how to continue after a terminal run"
Assert-True (([regex]::Matches($runPanel, 'Refresh run status')).Count -ge 2) "Retained diagnostic read-only refresh actions use normal product language"
Assert-True (([regex]::Matches($runPanel, 'disabled=\{loadState === "loading" \|\| actionInFlight !== null\}')).Count -ge 2) "Retained diagnostic refresh actions disable while status is loading"
Assert-Contains $runPanel 'className={styles.privateAlphaButton}' "Retained diagnostic terminal Start another task remains a primary action"

$browserProductSources = ($jarvisPageClient, $livePanel, $chatPanel) -join [Environment]::NewLine
Assert-NotMatches $browserProductSources 'qwen2\.5-coder|ollama-local::qwen|Qwen' "Qwen remains absent from Jarvis and its selectors"
Assert-NotMatches $browserProductSources '127\.0\.0\.1:11434|/api/chat|api\.groq\.com' "Browser product source contains no direct provider endpoint"
Assert-NotMatches $browserProductSources 'GROQ_API_KEY|OLLAMA_API_KEY|process\.env|Authorization\s*:|Bearer\s+' "Browser product source contains no provider credential access"
Assert-NotMatches $browserProductSources '\bfetch\s*\(' "Jarvis UI components make no raw browser fetch call"
Assert-NotMatches $browserProductSources 'localStorage|sessionStorage|indexedDB|document\.cookie' "Jarvis UI stores no provider or run state in browser storage"
Assert-Contains $chatApiClient 'const API_BASE = "/api/codexforge/jarvis-chat";' "Canonical chat API client remains same-origin and server-owned"
Assert-Contains $chatApiClient 'redirect: "error"' "Canonical chat API client rejects redirect forwarding"
Assert-NotMatches $chatApiClient '127\.0\.0\.1:11434|/api/chat|api\.groq\.com|GROQ_API_KEY|process\.env' "Canonical chat API client remains provider- and credential-agnostic"
Assert-Contains $apiClient 'const PRIVATE_ALPHA_API_BASE_PATH = "/api/codexforge/private-alpha";' "Retained diagnostic API client remains same-origin and server-owned"
Assert-NotMatches $apiClient '127\.0\.0\.1:11434|/api/chat|api\.groq\.com|GROQ_API_KEY|process\.env' "Retained diagnostic API client remains provider- and credential-agnostic"

foreach ($protectedPath in @(
  "src/lib/codexforge/private-alpha/private-alpha-free-first-routing.server.ts",
  "src/lib/codexforge/private-alpha/private-alpha-provider.server.ts",
  "src/lib/codexforge/private-alpha/private-alpha-ollama-adapter.server.ts",
  "src/lib/codexforge/private-alpha/private-alpha-groq-adapter.server.ts",
  "src/lib/codexforge/model-routing/model-routing-provider-registry.ts",
  "src/lib/codexforge/model-routing/model-routing-catalog.ts",
  "src/lib/codexforge/model-routing/model-routing-policy.server.ts",
  "src/lib/codexforge/ollama-provider",
  "src/lib/codexforge/groq-provider",
  "package-lock.json",
  "next.config.ts",
  "tsconfig.json"
)) {
  Assert-NoGitDiff $protectedPath "Protected backend/configuration ownership remains unchanged: $protectedPath"
}

$expectedPrivateAlphaHttpRouteChanges = @(
  "src/app/api/codexforge/private-alpha/routing/free-first/route.ts",
  "src/app/api/codexforge/private-alpha/runs/[runId]/approve/route.ts",
  "src/app/api/codexforge/private-alpha/runs/[runId]/cancel/route.ts",
  "src/app/api/codexforge/private-alpha/runs/[runId]/execute/route.ts",
  "src/app/api/codexforge/private-alpha/runs/[runId]/route.ts",
  "src/app/api/codexforge/private-alpha/runs/route.ts",
  "src/app/api/codexforge/private-alpha/status/route.ts"
)
$actualPrivateAlphaHttpRouteChanges = @(
  $changedPaths |
    Where-Object { $_ -like "src/app/api/codexforge/private-alpha/*" } |
    Sort-Object
)
Assert-True (@(Compare-Object -ReferenceObject @($expectedPrivateAlphaHttpRouteChanges | Sort-Object) -DifferenceObject $actualPrivateAlphaHttpRouteChanges).Count -eq 0) "Authorized Private Alpha HTTP ownership migration is limited to the exact seven routes"
foreach ($route in $expectedPrivateAlphaHttpRouteChanges) {
  $routeSource = Get-Text $route
  Assert-Contains $routeSource 'from "@/lib/codexforge/private-alpha/private-alpha-http.server";' "Private Alpha route uses the shared fail-closed HTTP boundary: $route"
  Assert-Contains $routeSource 'assertPrivateAlphaLoopbackRequest(request' "Private Alpha route enforces the shared loopback Host and Origin boundary: $route"
  Assert-Contains $routeSource 'privateAlphaHttpErrorResponse(error)' "Private Alpha route preserves bounded HTTP error classification: $route"
}
foreach ($mutationRoute in @(
  "src/app/api/codexforge/private-alpha/routing/free-first/route.ts",
  "src/app/api/codexforge/private-alpha/runs/[runId]/approve/route.ts",
  "src/app/api/codexforge/private-alpha/runs/[runId]/cancel/route.ts",
  "src/app/api/codexforge/private-alpha/runs/[runId]/execute/route.ts",
  "src/app/api/codexforge/private-alpha/runs/route.ts"
)) {
  $mutationRouteSource = Get-Text $mutationRoute
  Assert-Contains $mutationRouteSource 'assertPrivateAlphaLoopbackRequest(request, true);' "Private Alpha mutation requires an exact same-origin request: $mutationRoute"
  Assert-Contains $mutationRouteSource 'readPrivateAlphaJsonBody(request)' "Private Alpha mutation retains bounded strict JSON body handling: $mutationRoute"
}
$privateAlphaHttpBoundary = Get-Text "src/lib/codexforge/private-alpha/private-alpha-http.server.ts"
Assert-Contains $privateAlphaHttpBoundary 'export function assertPrivateAlphaLoopbackRequest' "Private Alpha HTTP ownership moved to one server-only fail-closed boundary"
Assert-Contains $privateAlphaHttpBoundary 'export async function readPrivateAlphaJsonBody' "Private Alpha HTTP boundary owns bounded strict JSON mutation bodies"
$packageManifest = Get-Text "package.json" | ConvertFrom-Json
Assert-True ($packageManifest.scripts.'native:build' -eq 'node ./scripts/build-codexforge-creator-native.cjs') "Authorized package ownership change is limited to the repository-owned native creator build"
Assert-True ($packageManifest.scripts.build -eq 'npm run native:build && next build') "Production build fails closed unless the native creator boundary builds"
Assert-Contains $storeSource 'withPrivateAlphaNativeRootLease' "Authorized Private Alpha store ownership change remains bound to the native root lease"
Assert-Contains $apiClient 'approvePrivateAlphaRun' "Browser client preserves a separate explicit approval action"
Assert-Contains $apiClient 'executePrivateAlphaRun' "Browser client preserves a separate explicit execution action"
Assert-Contains $storeSource '"This run has already started its one allowed execution attempt."' "Server store still rejects a second execution attempt"
Assert-True (([regex]::Matches($storeSource, 'readSafeKillSwitchState\(paths\)')).Count -ge 3) "Server store preserves status and both execution kill-switch checkpoints"

$releaseBlock = [regex]::Match(
  $aggregate,
  '(?s)\$currentReleaseGateScripts = @\((.*?)\r?\n\)'
).Groups[1].Value
$releaseEntries = @(
  $releaseBlock -split "\r?\n" |
    Where-Object { $_ -match '^\s*@\{ Name = ".*"; File = .*; Required = \$(?:true|false) \},?$' }
)
Assert-True ($releaseEntries.Count -eq 77) "Aggregate executable count is 77"
Assert-True (@($releaseEntries | Where-Object { $_ -match 'Required = \$true' }).Count -eq 74) "Aggregate required count is 74"
Assert-True (@($releaseEntries | Where-Object { $_ -match 'Required = \$false' }).Count -eq 3) "Aggregate optional count remains 3"
$phaseANeedle = 'File = "smoke-codexforge-local-first-jarvis-working-product-loop.ps1"; Required = $true'
$phaseBNeedle = 'File = "smoke-codexforge-unified-jarvis-product-experience.ps1"; Required = $true'
Assert-True (([regex]::Matches($releaseBlock, [regex]::Escape($phaseBNeedle))).Count -eq 1) "Macro Phase B smoke is registered exactly once as required"
$phaseCNeedle = 'File = "smoke-codexforge-macro-phase-c-whole-product-hardening.ps1"; Required = $true'
Assert-True (([regex]::Matches($releaseBlock, [regex]::Escape($phaseCNeedle))).Count -eq 1) "Macro Phase C smoke is registered exactly once as required"
$phaseC1Needle = 'File = "smoke-codexforge-macro-phase-c-1-rendered-accessibility-repair.ps1"; Required = $true'
Assert-True (([regex]::Matches($releaseBlock, [regex]::Escape($phaseC1Needle))).Count -eq 1) "Macro Phase C.1 smoke is registered exactly once as required"
$phaseD1Needle = 'File = "smoke-codexforge-macro-phase-d1-shared-creator-lifecycle-foundation.ps1"; Required = $true'
$phaseD2Needle = 'File = "smoke-codexforge-macro-phase-d2-static-website-browser-app-builder-foundation.ps1"; Required = $true'
$chatNeedle = 'File = "smoke-codexforge-canonical-local-first-jarvis-chat-lifecycle.ps1"; Required = $true'
Assert-True (([regex]::Matches($releaseBlock, [regex]::Escape($phaseD1Needle))).Count -eq 1) "Macro Phase D1 smoke is registered exactly once as required"
Assert-True (([regex]::Matches($releaseBlock, [regex]::Escape($phaseD2Needle))).Count -eq 1) "Macro Phase D2 smoke is registered exactly once as required"
Assert-True (([regex]::Matches($releaseBlock, [regex]::Escape($chatNeedle))).Count -eq 1) "Canonical Jarvis chat smoke is registered exactly once as required"
Assert-InOrder $releaseBlock @($phaseANeedle, $phaseBNeedle, $phaseCNeedle, $phaseC1Needle, $phaseD1Needle, $phaseD2Needle, $chatNeedle) "Macro Phases A through D2 and canonical Jarvis chat are registered in order"
Assert-NotMatches $releaseBlock 'qualify-codexforge-qwen2-5-coder-32b-installed-candidate|run-codexforge-qwen2-5-coder-32b-controlled-live-acceptance|smoke-codexforge-private-alpha-manual-groq-execution-foundation|smoke-codexforge-groq-live-qualification-admission' "Live and manual provider scripts remain outside the aggregate gate"

Write-Host ""
Write-Host "[PASS] CodexForge Macro Phase B unified Jarvis product experience smoke complete."
