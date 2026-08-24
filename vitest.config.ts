import { defineConfig } from "vitest/config";

/**
 * The write-path parity tests drive full sign-and-send loops through a mock
 * transport (nonce read, fee reads, raw-tx decode, receipt poll). All of it is
 * in-process, but a throttled machine sharing this repo with other agents can
 * push a loop past vitest's 5s default. 30s bounds a hang without ever being
 * the thing a real regression fails on: regressions fail on the assertions
 * (selectors, the 5,000,000 gas literal, the refusal paths), never the clock.
 */
export default defineConfig({
  test: {
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
