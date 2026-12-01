import "server-only";
import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

type LiveCredentials = { key: string; secret: string };

function storedPairPath(): string | null {
  const local = process.env.LOCALAPPDATA;
  return process.platform === "win32" && local && path.isAbsolute(local)
    ? path.join(local, "CodexForge", "Trading212", "live-account.dpapi") : null;
}

function fromEnvironment(): LiveCredentials | null {
  const key = process.env.TRADING212_LIVE_API_KEY?.trim();
  const secret = process.env.TRADING212_LIVE_API_SECRET?.trim();
  return key && secret ? { key, secret } : null;
}

export function hasLiveCredentials(): boolean {
  if (process.env.TRADING212_LIVE_API_KEY?.trim() && process.env.TRADING212_LIVE_API_SECRET?.trim()) return true;
  const file = storedPairPath();
  return Boolean(file && statSync(file, { throwIfNoEntry: false })?.isFile());
}

// Fixed, non-interactive child process. Only the inherited user's DPAPI can
// unseal the values. No credentials appear in a command line, stdout log or URL.
const decryptCommand = `
$ErrorActionPreference = 'Stop'
function Read-SealedField([string]$encrypted) {
    $secure = ConvertTo-SecureString $encrypted
    try {
        $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
        try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
        finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
    } finally { $secure.Dispose() }
}
try {
    $file = Get-Item -LiteralPath $env:JARVIS_LIVE_PAIR_FILE
    if ($file.Length -gt 131072) { exit 1 }
    $pair = [IO.File]::ReadAllText($file.FullName) | ConvertFrom-Json
    if ($pair.version -ne 1) { exit 1 }
    $result = @{ key = Read-SealedField $pair.key; secret = Read-SealedField $pair.secret }
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    [Console]::Out.Write(($result | ConvertTo-Json -Compress))
} catch { exit 1 }
`;

export async function readLiveCredentials(): Promise<LiveCredentials | null> {
  const configured = fromEnvironment();
  if (configured) return configured;
  const file = storedPairPath();
  if (!file || !statSync(file, { throwIfNoEntry: false })?.isFile()) return null;
  try {
    const windowsDirectory = process.env.SystemRoot;
    if (!windowsDirectory || !path.isAbsolute(windowsDirectory)) throw new Error();
    const powershell = path.join(windowsDirectory, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const { stdout } = await promisify(execFile)(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", decryptCommand], {
      windowsHide: true, timeout: 10_000, maxBuffer: 64 * 1024, encoding: "utf8",
      env: { SystemRoot: windowsDirectory, JARVIS_LIVE_PAIR_FILE: file, NODE_ENV: process.env.NODE_ENV },
    });
    const raw: unknown = JSON.parse(stdout);
    if (!raw || typeof raw !== "object" || !("key" in raw) || !("secret" in raw) ||
        typeof raw.key !== "string" || typeof raw.secret !== "string" || !raw.key.trim() || !raw.secret.trim()) {
      throw new Error();
    }
    return { key: raw.key.trim(), secret: raw.secret.trim() };
  } catch {
    // execFile rejection data can contain the captured output. Discard it here.
    throw new Error("Windows could not unlock the saved Trading 212 live credentials. Run setup again as the Windows user running Jarvis.");
  }
}
