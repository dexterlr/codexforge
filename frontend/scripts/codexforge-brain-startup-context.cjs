"use strict";

const fs = require("node:fs");
const { memoryPath } = require("@/lib/codexforge/brain/learning/brain-storage.server");
const { formatContext, publishProjectStartupContext, startupContextEnabled } =
  require("@/lib/codexforge/brain/learning/startup-context.server");

function startStartupContext(workspace) {
  if (!startupContextEnabled(workspace)) return;
  let timer, running = false, pending = false, reported = false;
  const sources = ["docs/development", ".codexforge/brain/retained-chats", ".codexforge/brain/decision-supersessions",
    ".codexforge/brain/verified-lessons", ".codexforge/private-alpha/jarvis-chat/conversations", ".codexforge/creator/projects"];
  const watches = new Map();
  function watchSources() {
    for (const source of sources) {
      try {
        const target = memoryPath(workspace, source);
        if (watches.get(source)?.target === target) continue;
        watches.get(source)?.watcher.close();
        watches.delete(source);
        const watcher = fs.watch(target, { persistent: false, recursive: source !== "docs/development" },
          (_, name) => { if (source !== "docs/development" || !name || name === "project-memory.md") schedule(); });
        watches.set(source, { target, watcher });
        watcher.once("error", () => {
          watcher.close();
          if (watches.get(source)?.watcher === watcher) watches.delete(source);
        });
      } catch { /* A source might be created later. Polling repairs missed notifications. */ }
    }
  }
  async function refresh() {
    timer = undefined;
    if (running) { pending = true; return; }
    running = true;
    try {
      await publishProjectStartupContext();
      reported = false;
    } catch {
      if (!reported) console.error("Brain startup memory could not refresh. The worker will retry.");
      reported = true;
    } finally {
      running = false;
      if (pending) { pending = false; schedule(); }
    }
  }
  function schedule() {
    if (!timer) timer = setTimeout(refresh, 60).unref();
  }
  setInterval(() => { watchSources(); schedule(); }, 15_000).unref();
  watchSources();
  schedule();
  return schedule;
}

module.exports = { formatContext, startStartupContext };
