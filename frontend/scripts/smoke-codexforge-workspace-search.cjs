/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const { test } = require("node:test");
require("./codexforge-brain-runtime.cjs").usePromptCompiler();

const { buildCodexForgeCommands } = require("@/lib/codexforge/command-palette/command-registry");
const { searchCodexForgeCommands } = require("@/lib/codexforge/command-palette/command-search");
const { buildCodexForgeCommandGroups } = require("@/lib/codexforge/command-palette/command-groups");

const commands = buildCodexForgeCommands().filter(command => command.group === "User features");
for (const [query, href] of [
  ["brain", "/brain"],
  ["project memory", "/brain"],
  ["work assistant", "/work-assistant"],
  ["gmail", "/work-assistant"],
  ["trader builder", "/jarvis-trading"],
  ["chatbot", "/jarvis"],
]) {
  test(`The first visible result for "${query}" opens ${href}`, () => {
    const ranked = searchCodexForgeCommands(commands, query, 12).map(result => result.command);
    const visible = buildCodexForgeCommandGroups(ranked, "search").flatMap(group => group.commands);
    assert.equal(visible[0]?.href, href);
  });
}

test("Unavailable workspaces are omitted", () => {
  const unavailable = { "/brain": false, "/work-assistant": false };
  const available = buildCodexForgeCommands({ routeAvailability: unavailable });
  assert.ok(available.every(command => !Object.hasOwn(unavailable, command.href)));
});

test("An exact developer command stays first even when related results belong to other groups", () => {
  const diagnostics = buildCodexForgeCommands().filter(command => command.group !== "User features");
  for (const query of ["Copy memory review prompt", "Review Apply Gate", "Copy validation checklist"]) {
    const ranked = searchCodexForgeCommands(diagnostics, query, 60).map(result => result.command);
    assert.ok(new Set(ranked.map(command => command.group)).size > 1);
    const [first] = buildCodexForgeCommandGroups(ranked, "search");
    assert.equal(first.commands[0].label, query);
  }
});

test("Opening a workspace keeps the breadcrumb on its most specific route", () => {
  const { buildCodexForgeNavigationRoutes } = require("@/lib/codexforge/navigation-shell/navigation-route-registry");
  const { detectCodexForgeActiveRoute } = require("@/lib/codexforge/navigation-shell/navigation-route-state");
  const routes = buildCodexForgeNavigationRoutes();
  for (const route of routes) {
    assert.equal(detectCodexForgeActiveRoute(route.href, routes).href, route.href);
  }
  for (const path of ["/code-flow/live-run/", "/code-flow/live-run/details"]) {
    assert.equal(detectCodexForgeActiveRoute(path, routes).href, "/code-flow/live-run");
  }
});
