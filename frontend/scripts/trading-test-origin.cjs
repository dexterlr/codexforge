function tradingTestOrigin() {
  const value = process.env.JARVIS_LOCAL_TEST_ORIGIN;
  if (!value) throw new Error("Run npm run test:trading:browser to start the isolated trading server.");
  const url = new URL(value);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port || value !== url.origin) {
    throw new Error("Trading tests require an explicit HTTP loopback origin and port.");
  }
  return url.origin;
}
module.exports = { tradingTestOrigin };
