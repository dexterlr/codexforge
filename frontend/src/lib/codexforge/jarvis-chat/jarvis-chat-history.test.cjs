/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
require("../../../../scripts/codexforge-brain-runtime.cjs");
const { filterJarvisChatConversationSummaries } = require("./jarvis-chat-history.ts");

const summaries = [
  {
    conversationId: "newer",
    title: "Thursday delivery plan",
    lastMessagePreview: "The corrected cutoff is 10am.",
  },
  {
    conversationId: "older",
    title: "Website launch",
    lastMessagePreview: "Review the staging checklist.",
  },
];

test("an empty local-history query preserves the ordered summary list", () => {
  assert.equal(filterJarvisChatConversationSummaries(summaries, "  "), summaries);
});

test("local-history search is case-insensitive across titles and previews", () => {
  assert.deepEqual(
    filterJarvisChatConversationSummaries(summaries, "THURSDAY 10AM").map((item) => item.conversationId),
    ["newer"]
  );
  assert.deepEqual(
    filterJarvisChatConversationSummaries(summaries, "website CHECKLIST").map((item) => item.conversationId),
    ["older"]
  );
});

test("all search terms must match the same conversation and no matches are bounded", () => {
  assert.deepEqual(filterJarvisChatConversationSummaries(summaries, "delivery staging"), []);
  assert.deepEqual(filterJarvisChatConversationSummaries(summaries, "not-present"), []);
});
