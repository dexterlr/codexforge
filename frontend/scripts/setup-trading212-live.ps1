[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT' -or -not [IO.Path]::IsPathRooted($env:LOCALAPPDATA)) {
    throw 'Run this setup in Windows under the same user account as Jarvis.'
}

# A launcher can inherit module paths from another PowerShell edition.
Import-Module ([IO.Path]::Combine($PSHOME, 'Modules', 'Microsoft.PowerShell.Security', 'Microsoft.PowerShell.Security.psd1'))
Import-Module ([IO.Path]::Combine($PSHOME, 'Modules', 'Microsoft.PowerShell.Utility', 'Microsoft.PowerShell.Utility.psd1'))

Write-Host 'Jarvis Trading 212 live account verification'
Write-Host 'Enter the live API pair created with account-read permission. Both entries are masked.'
$keyInput = $null
$secretInput = $null
$temporaryFile = $null
try {
    $keyInput = Read-Host 'Live API key' -AsSecureString
    $secretInput = Read-Host 'Live API secret' -AsSecureString
    if ($keyInput.Length -lt 1 -or $secretInput.Length -lt 1 -or $keyInput.Length -gt 4096 -or $secretInput.Length -gt 4096) {
        throw 'Enter both values as issued by Trading 212 and run setup again.'
    }

    # Without a supplied encryption key, Windows PowerShell uses CurrentUser DPAPI.
    $sealed = [ordered]@{
        version = 1
        key = ConvertFrom-SecureString $keyInput
        secret = ConvertFrom-SecureString $secretInput
    } | ConvertTo-Json -Compress

    $folder = [IO.Path]::Combine($env:LOCALAPPDATA, 'CodexForge', 'Trading212')
    [void][IO.Directory]::CreateDirectory($folder)
    $destination = [IO.Path]::Combine($folder, 'live-account.dpapi')
    $temporaryFile = [IO.Path]::Combine($folder, [Guid]::NewGuid().ToString('N') + '.tmp')
    [IO.File]::WriteAllText($temporaryFile, $sealed, [Text.UTF8Encoding]::new($false))
    if ([IO.File]::Exists($destination)) {
        [IO.File]::Replace($temporaryFile, $destination, [NullString]::Value)
    } else {
        [IO.File]::Move($temporaryFile, $destination)
    }
    Write-Host 'Saved for this Windows user. Return to Jarvis Trading to verify the live account.'
} finally {
    if ($null -ne $keyInput) { $keyInput.Dispose() }
    if ($null -ne $secretInput) { $secretInput.Dispose() }
    if ($temporaryFile -and [IO.File]::Exists($temporaryFile)) { [IO.File]::Delete($temporaryFile) }
}
