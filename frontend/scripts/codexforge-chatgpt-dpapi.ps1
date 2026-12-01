param(
  [Parameter(Mandatory = $true)]
  [ValidateSet("protect", "unprotect")]
  [string]$Operation
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

try {
  Add-Type -AssemblyName System.Security
  $source = [Console]::In.ReadToEnd().Trim()
  if (-not $source -or $source.Length -gt 2097152) {
    throw "DPAPI input is invalid."
  }
  $bytes = [Convert]::FromBase64String($source)
  $entropy = [Text.Encoding]::UTF8.GetBytes("CodexForge ChatGPT accounts v1")
  if ($Operation -eq "protect") {
    $result = [Security.Cryptography.ProtectedData]::Protect(
      $bytes,
      $entropy,
      [Security.Cryptography.DataProtectionScope]::CurrentUser
    )
  } else {
    $result = [Security.Cryptography.ProtectedData]::Unprotect(
      $bytes,
      $entropy,
      [Security.Cryptography.DataProtectionScope]::CurrentUser
    )
  }
  [Console]::Out.Write([Convert]::ToBase64String($result))
} catch {
  [Console]::Error.Write("CodexForge ChatGPT credential protection failed safely.")
  exit 1
}
