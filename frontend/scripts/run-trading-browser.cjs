/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const { fork, spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const frontend = path.resolve(__dirname, "..");
const native = path.join("build", "Release", "codexforge_creator_filesystem.node");
const suites = ["market-scan-browser", "offline-trading", "saved-news-brief", "brief-history-browser",
  "trading212-live-account-ui", "trading-navigation"].map(name => "scripts/smoke-codexforge-" + name + ".cjs");

async function serve() {
  const server = http.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  const origin = "http://127.0.0.1:" + port;
  const app = require("next")({ dev: true, webpack: true, dir: frontend, hostname: "127.0.0.1", port, httpServer: server });
  try {
    await app.prepare();
    const render = app.getRequestHandler();
    server.on("request", (req, res) => {
      if (req.method !== "GET" || new URL(req.url, origin).pathname.startsWith("/api/")) {
        res.writeHead(403).end("Use the trading test fixture");
        return;
      }
      void render(req, res);
    });
    process.send({ origin });
    await once(process, "disconnect");
  } finally {
    server.closeAllConnections();
    server.close();
    await app.close();
  }
}

async function run() {
  assert.equal(fs.realpathSync(process.cwd()), fs.realpathSync(frontend), "Run in the candidate frontend");
  for (const name of ["next", "playwright-core"]) {
    const installed = fs.realpathSync(path.join(frontend, "node_modules", name, "package.json"));
    assert.equal(installed, fs.realpathSync(require.resolve(name + "/package.json")), "Install locked candidate dependencies");
  }
  assert.ok(fs.existsSync(path.join(frontend, native)), "Run npm run native:build first");
  assert.ok(![".env", ".env.local", ".env.development", ".env.development.local"].some(f => fs.existsSync(path.join(frontend, f))),
    "Use a clean test checkout without application environment files");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-trading-"));
  const suffix = "trade-" + randomUUID();
  const system = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|SystemRoot|SystemDrive|WINDIR|ComSpec|PATHEXT|TEMP|TMP|ProgramFiles(?:\(x86\))?|ProgramW6432|NUMBER_OF_PROCESSORS)$/i.test(key)));
  const env = { ...system, CI: "1", NEXT_TELEMETRY_DISABLED: "1", JARVIS_TRADE_TEST_OLLAMA: "0",
    HOME: tmp, USERPROFILE: tmp, CODEX_HOME: path.join(tmp, "codex"), APPDATA: path.join(tmp, "roaming"),
    LOCALAPPDATA: path.join(tmp, "local"), CODEXFORGE_NEWS_BRIEF_DIR: path.join(tmp, "briefs"),
    CODEXFORGE_CREATOR_DETERMINISTIC_TEST_MODE: "1", CODEXFORGE_CREATOR_DETERMINISTIC_TEST_SUFFIX: suffix,
    CODEXFORGE_JARVIS_CHAT_DETERMINISTIC_TEST_MODE: "1", CODEXFORGE_JARVIS_CHAT_DETERMINISTIC_TEST_SUFFIX: suffix };
  let server;
  try {
    for (const key of ["CODEX_HOME", "APPDATA", "LOCALAPPDATA"]) fs.mkdirSync(env[key]);
    fs.mkdirSync(path.dirname(path.join(tmp, native)), { recursive: true });
    fs.copyFileSync(path.join(frontend, native), path.join(tmp, native));
    server = fork(__filename, ["--serve"], { cwd: tmp, env, windowsHide: true, stdio: ["ignore", "inherit", "inherit", "ipc"] });
    const exited = once(server, "exit");
    const [{ origin }] = await Promise.race([once(server, "message"), exited.then(() => { throw new Error("Candidate server exited before startup"); })]);
    console.log("Candidate trading UI: " + origin);
    for (const route of ["/jarvis-trading", "/jarvis", "/jarvis-trading/simulator"]) {
      const res = await fetch(origin + route, { signal: AbortSignal.timeout(120000) });
      assert.equal(res.status, 200, route);
      await res.arrayBuffer();
    }
    // Chrome needs the OS profile paths for discovery; Playwright creates a new browser profile for each suite.
    const browserEnv = { ...env, JARVIS_LOCAL_TEST_ORIGIN: origin };
    for (const key of ["USERPROFILE", "APPDATA", "LOCALAPPDATA"]) if (process.env[key]) browserEnv[key] = process.env[key];
    const tests = spawn(process.execPath, ["--test", "--test-concurrency=1", ...suites], { cwd: frontend, env: browserEnv, windowsHide: true, stdio: "inherit" });
    const [code] = await once(tests, "exit");
    if (code !== 0) throw new Error("Trading browser acceptance failed");
  } finally {
    if (server && server.exitCode === null && server.signalCode === null) {
      const exited = once(server, "exit");
      if (server.connected) server.disconnect();
      await exited;
    }
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 4 });
  }
}
(process.argv[2] === "--serve" ? serve() : run()).then(() => process.exit(0), error => { console.error(error); process.exit(1); });
