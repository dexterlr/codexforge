# Trading acceptance

Run from `frontend` on Windows x64 with Node 26, npm, and the Visual Studio x64 C++ build tools. In a disposable checkout, run `npm ci --include=dev` and `npm run native:build`. Use a short checkout path on Windows.

- `npm run test:trading:offline` runs the simulator ledger, model binding, scan, saved brief and history, hypothesis replay, and Trading 212 fixtures. No app server, browser, model weights, or broker credentials are needed.
- `npm run test:trading:browser` checks market evidence, simulator gestures and chat, saved-brief history and replay, and live-account setup with a stubbed broker. It then checks Trader Builder navigation with keyboard and touch on the same disposable server. Install Google Chrome locally; `playwright-core` supplies the driver, not the browser. No real model or broker account is used.

The browser command starts the candidate on a dynamically assigned HTTP loopback port. All six suites use that origin; nothing on port 3178 is required. The app runs with an empty test home, separate brief storage, and matching deterministic Chat and Creator identities. Browser writes go to fixtures. Use a checkout without application `.env` files. Install from the lockfile; do not set `NODE_PATH` or link another checkout.
