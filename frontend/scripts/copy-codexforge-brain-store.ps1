[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Source,
  [Parameter(Mandatory)][string]$Container,
  [Parameter(Mandatory)][string[]]$Stores
)
$ErrorActionPreference = 'Stop'
# The caller holds the Brain's exclusive storage lease and allocated a fresh destination.
# Install the source ACL before opening a file for content, including for more restricted descendants.
function AccessSignature($Security) {
  $sidType = [System.Security.Principal.SecurityIdentifier]
  $rules = foreach ($rule in $Security.GetAccessRules($true, $true, $sidType)) {
    '{0}/{1}/{2}/{3}/{4}' -f $rule.IdentityReference.Value, $rule.AccessControlType, [int]$rule.FileSystemRights, $rule.InheritanceFlags, $rule.PropagationFlags
  }
  return (@($Security.GetOwner($sidType).Value, $Security.GetGroup($sidType).Value) + @($rules)) -join ';'
}
function New-MatchingDirectory([string]$Original, [string]$New, [bool]$Protect = $false) {
  $acl = Get-Acl -LiteralPath $Original
  $expected = AccessSignature $acl
  if ($Protect) { $acl.SetAccessRuleProtection($true, $true) }
  [System.IO.FileSystemAclExtensions]::Create([System.IO.DirectoryInfo]::new($New), $acl)
  if ((AccessSignature (Get-Acl -LiteralPath $New)) -cne $expected) { throw 'Directory access or ownership could not be preserved.' }
}
function Copy-PrivateTree([string]$Original, [string]$New) {
  $item = Get-Item -Force -LiteralPath $Original
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected redirected Brain data.' }
  if ($item.PSIsContainer) {
    New-MatchingDirectory $Original $New
    foreach ($child in @(Get-ChildItem -LiteralPath $Original -Force)) {
      Copy-PrivateTree $child.FullName (Join-Path $New $child.Name)
    }
    return
  }
  $acl = Get-Acl -LiteralPath $Original
  $stream = [System.IO.FileSystemAclExtensions]::Create([IO.FileInfo]::new($New), [IO.FileMode]::CreateNew,
    [Security.AccessControl.FileSystemRights]::Write, [IO.FileShare]::Read, 65536, [IO.FileOptions]::None, $acl)
  try {
    if ((AccessSignature (Get-Acl -LiteralPath $New)) -cne (AccessSignature $acl)) { throw 'File access or ownership could not be preserved.' }
    $inputStream = [IO.File]::OpenRead($Original)
    try { $inputStream.CopyTo($stream); $stream.Flush($true) } finally { $inputStream.Dispose() }
  } finally { $stream.Dispose() }
}
if (Test-Path -LiteralPath $Container) { throw 'Destination already exists.' }
New-MatchingDirectory $Source $Container $true
$control = Join-Path $Container '.codexforge'
New-MatchingDirectory $Source $control
$data = Join-Path $control 'brain'
New-MatchingDirectory $Source $data
foreach ($store in ($Stores -split ',')) {
  if ($store -cnotin @('retained-chats','decision-supersessions','report-copies','verified-lessons')) { throw 'Unexpected store.' }
  $original = Join-Path $Source $store
  if (Test-Path -LiteralPath $original) { Copy-PrivateTree $original (Join-Path $data $store) }
}
