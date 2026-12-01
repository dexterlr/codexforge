/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
require("../../../../scripts/codexforge-brain-runtime.cjs");
const { hasLiveCredentials, readLiveCredentials } = require("./live-account-credentials.server.ts");
const setup = path.resolve(__dirname, "../../../../scripts/setup-trading212-live.ps1");

test("Trading 212 live credentials stay separate from practice and use current-user Windows protection", async (t) => {
  const local = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-live-key-test-"));
  t.after(() => fs.rmSync(local, { recursive: true, force: true }));
  process.env.LOCALAPPDATA = local;
  delete process.env.TRADING212_LIVE_API_KEY;
  delete process.env.TRADING212_LIVE_API_SECRET;
  process.env.TRADING212_DEMO_API_KEY = "synthetic-practice-key";
  process.env.TRADING212_DEMO_API_SECRET = "synthetic-practice-secret";
  assert.equal(hasLiveCredentials(), false);
  assert.equal(await readLiveCredentials(), null);
  const envPair = { key: "synthetic-live-environment-key", secret: "synthetic-live-environment-secret" };
  process.env.TRADING212_LIVE_API_KEY = envPair.key;
  assert.equal(await readLiveCredentials(), null);
  process.env.TRADING212_LIVE_API_SECRET = envPair.secret;
  assert.deepEqual(await readLiveCredentials(), envPair);
  delete process.env.TRADING212_LIVE_API_KEY;
  delete process.env.TRADING212_LIVE_API_SECRET;
  if (process.platform !== "win32") return;

  const powershell = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  // Drive the real operator script with synthetic, piped replies to its two
  // masked prompts. These never enter the process arguments or real user store.
  const simulatePrompts = `
    function Read-Host([string]$Prompt, [switch]$AsSecureString) {
      if (!$AsSecureString) { throw 'Expected a masked prompt' }
      return (ConvertTo-SecureString ([Console]::In.ReadLine()) -AsPlainText -Force)
    }
    & $env:TEST_LIVE_SETUP_SCRIPT
  `;
  const blob = path.join(local, "CodexForge", "Trading212", "live-account.dpapi");
  const sentinel = path.join(local, ".env.local");
  fs.writeFileSync(sentinel, "synthetic unrelated settings");
  for (const suffix of ["initial", "replacement"]) {
    const pair = { key: "synthetic-key-" + suffix, secret: "synthetic-secret-" + suffix };
    const result = spawnSync(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", simulatePrompts], {
      env: {
        SystemRoot: process.env.SystemRoot, OS: "Windows_NT", LOCALAPPDATA: local, TEST_LIVE_SETUP_SCRIPT: setup,
        PSModulePath: process.env.PSModulePath,
      }, cwd: local, windowsHide: true,
      input: pair.key + "\n" + pair.secret + "\n", encoding: "utf8", timeout: 15_000,
    });
    assert.equal(result.status, 0, result.stderr);
    const saved = fs.readFileSync(blob, "utf8");
    for (const text of [saved, result.stdout, result.stderr]) {
      assert.equal(text.includes(pair.key), false);
      assert.equal(text.includes(pair.secret), false);
    }
    assert.equal(hasLiveCredentials(), true);
    assert.deepEqual(await readLiveCredentials(), pair);
  }
  assert.equal(fs.readFileSync(sentinel, "utf8"), "synthetic unrelated settings");
  assert.deepEqual(fs.readdirSync(path.dirname(blob)), ["live-account.dpapi"]);
  fs.writeFileSync(blob, "synthetic damaged blob");
  assert.equal(hasLiveCredentials(), true);
  await assert.rejects(readLiveCredentials, /^Error: Windows could not unlock the saved Trading 212 live credentials\./);
  process.env.TRADING212_LIVE_API_KEY = envPair.key;
  process.env.TRADING212_LIVE_API_SECRET = envPair.secret;
  assert.deepEqual(await readLiveCredentials(), envPair);
});
