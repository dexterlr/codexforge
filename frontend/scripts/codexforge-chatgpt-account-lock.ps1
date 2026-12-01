param(
  [Parameter(Mandatory = $true)]
  [string]$LockFile
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$stream = $null
try {
  $stream = [IO.File]::Open(
    $LockFile,
    [IO.FileMode]::OpenOrCreate,
    [IO.FileAccess]::ReadWrite,
    [IO.FileShare]::None
  )
} catch {
  [Console]::Error.Write("CodexForge ChatGPT account store is busy.")
  exit 2
}

try {
  $stream.SetLength(0)
  $stream.Flush($true)
  [Console]::Out.WriteLine("READY")
  [Console]::Out.Flush()
  [void][Console]::In.ReadLine()
} finally {
  if ($null -ne $stream) {
    $stream.Dispose()
  }
}
