import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config";

/** Re-derive expected defaults from the manifest ARTIFACTS, not from the
 *  module under test (CLAUDE.md: re-derive from the artifact, never a summary). */
const repoRoot = join(__dirname, "..");
const testnetManifest = JSON.parse(readFileSync(join(repoRoot, "deployments", "testnet-v46.json"), "utf8"));
const mainnetManifest = JSON.parse(readFileSync(join(repoRoot, "deployments", "mainnet-v1.json"), "utf8"));

const GOOD_KEY = `0x${"11".repeat(32)}`;

describe("loadConfig", () => {
  it("defaults to mainnet 4663 in read-only mode with the manifest rpc and the prod api (R-29 addendum)", () => {
    const c = loadConfig({});
    expect(c.chainId).toBe(4663);
    expect(c.readOnly).toBe(true);
    expect(c.privateKey).toBeNull();
    expect(c.apiUrl).toBe("https://loot-api-v3-production.up.railway.app");
    expect(c.rpcUrl).toBe(mainnetManifest.rpc);
  });

  it("testnet 46630 only when set explicitly: manifest rpc, NO api default (nothing serves it)", () => {
    const c = loadConfig({ LOOT_CHAIN_ID: "46630" });
    expect(c.chainId).toBe(46630);
    expect(c.rpcUrl).toBe(testnetManifest.rpc);
    expect(c.apiUrl).toBeNull();
  });

  it("refuses any chain id that is not 46630 or 4663", () => {
    // "" is deliberately ABSENT here: empty string behaves like unset (see
    // the blank-env test below), so only non-empty garbage must refuse.
    for (const bad of ["1", "0", "42161", "abc", "4663x", " 4663"]) {
      expect(() => loadConfig({ LOOT_CHAIN_ID: bad }), `chain id ${JSON.stringify(bad)}`).toThrow();
    }
  });

  it("a malformed private key REFUSES to start rather than silently downgrading to read-only", () => {
    for (const bad of ["nothex", "0x1234", `0x${"gg".repeat(32)}`, `${"11".repeat(32)}`]) {
      expect(() => loadConfig({ LOOT_AGENT_PRIVATE_KEY: bad }), `key ${JSON.stringify(bad)}`).toThrow();
    }
  });

  it("a well-formed private key arms write mode", () => {
    const c = loadConfig({ LOOT_AGENT_PRIVATE_KEY: GOOD_KEY });
    expect(c.readOnly).toBe(false);
    expect(c.privateKey).toBe(GOOD_KEY);
  });

  it("LOOT_RPC overrides the manifest default and must be a http(s) url", () => {
    const c = loadConfig({ LOOT_RPC: "http://localhost:8545" });
    expect(c.rpcUrl).toBe("http://localhost:8545");
    expect(() => loadConfig({ LOOT_RPC: "not-a-url" })).toThrow();
    expect(() => loadConfig({ LOOT_RPC: "ftp://x" })).toThrow();
  });

  it("LOOT_API_URL is optional, validated, and stored without a trailing slash", () => {
    const c = loadConfig({ LOOT_API_URL: "http://localhost:4300/" });
    expect(c.apiUrl).toBe("http://localhost:4300");
    expect(() => loadConfig({ LOOT_API_URL: "nope" })).toThrow();
  });

  it("empty-string envs behave like unset (a blank .env line must not arm anything)", () => {
    const c = loadConfig({ LOOT_AGENT_PRIVATE_KEY: "", LOOT_API_URL: "", LOOT_RPC: "", LOOT_CHAIN_ID: "" });
    expect(c.readOnly).toBe(true);
    expect(c.chainId).toBe(4663);
    expect(c.apiUrl).toBe("https://loot-api-v3-production.up.railway.app");
    expect(c.rpcUrl).toBe(mainnetManifest.rpc);
  });
});
