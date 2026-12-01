/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const { test } = require("node:test");
require("../../../../scripts/codexforge-brain-runtime.cjs");
const { accountFrom, recordAction, restoreLedger } = require("./simulator-ledger");

test("invalid restores and unrecognised trade fields cannot poison a saved ledger", async () => {
  let raw = null;
  const original = new Map();
  let wait = Promise.resolve(), writes = 0;
  const values = {
    navigator: { locks: { request: async (_key, fn) => { await wait; return fn(); } } },
    window: new EventTarget(),
    localStorage: { getItem: () => raw, setItem: (_key, value) => { writes++; raw = value; } },
  };
  for (const [key, value] of Object.entries(values)) {
    original.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  try {
    const buy = { kind: "buy", shares: 1 };
    const advance = { kind: "advance" };
    await recordAction(null, buy);
    const prior = raw;
    await assert.rejects(restoreLedger(prior, [buy, buy]));
    await assert.rejects(recordAction(prior, { kind: "advance", unexpected: true }));
    assert.equal(raw, prior);
    assert.equal(writes, 1);
    const incoming = [buy, advance, { kind: "sell" }];
    let release;
    wait = new Promise(resolve => { release = resolve; });
    const pending = restoreLedger(prior, incoming);
    // While the tab is waiting for its lock the caller changes the same JS objects.
    incoming[0].shares = 8;
    incoming.pop();
    release();
    await pending;
    const result = accountFrom(raw);
    assert.equal(result.cash, 10020);
    assert.equal(result.shares, 0);
    assert.equal(result.realisedPnl, 20);
    assert.equal(writes, 2);
  } finally {
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});
