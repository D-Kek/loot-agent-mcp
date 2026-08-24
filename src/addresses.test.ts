import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildAddressBook, loadManifest } from "./addresses";

const repoRoot = join(__dirname, "..");
const rawTestnet = JSON.parse(readFileSync(join(repoRoot, "deployments", "testnet-v46.json"), "utf8"));
const rawMainnet = JSON.parse(readFileSync(join(repoRoot, "deployments", "mainnet-v1.json"), "utf8"));

describe("loadManifest", () => {
  it("loads the manifest matching each chain id", () => {
    expect(loadManifest(46630).chainId).toBe(46630);
    expect(loadManifest(4663).chainId).toBe(4663);
  });
});

describe("buildAddressBook", () => {
  it("every address comes from the manifest artifact, never hand-typed", () => {
    for (const [raw, chainId] of [
      [rawTestnet, 46630],
      [rawMainnet, 4663],
    ] as const) {
      const book = buildAddressBook(raw, chainId);
      const expectations: Array<[string, string]> = [
        [book.router, raw.contracts.router.address],
        [book.factory, raw.contracts.factory.address],
        [book.ledger, raw.contracts.lootLedgerV4.address],
        [book.rails, raw.contracts.traderRailsV4.address],
        [book.purse, raw.contracts.kingsPurseV4.address],
        [book.hook, raw.contracts.lootHookV4.address],
        [book.poolManager, raw.contracts.poolManager.address],
        [book.stateView, raw.contracts.stateView.address],
        [book.feeSplitter, raw.contracts.feeSplitter.address],
        [book.gate, raw.contracts.launchGateV31.address],
        [book.referral, raw.contracts.referralRegistryV3.address],
        [book.treasuryProxy, raw.contracts.protocolTreasuryProxy.address],
        [book.boost, raw.contracts.lootBoostV3.address],
      ];
      // Zero-measurement guard: this loop must actually measure something.
      expect(expectations.length).toBeGreaterThan(0);
      for (const [got, want] of expectations) {
        expect(got).toBe(want);
        expect(got).toMatch(/^0x[0-9a-fA-F]{40}$/);
      }
      expect(book.chainId).toBe(chainId);
    }
  });

  it("REFUSES a manifest whose chainId does not match the configured chain", () => {
    expect(() => buildAddressBook(rawTestnet, 4663)).toThrow(/chain/i);
    expect(() => buildAddressBook(rawMainnet, 46630)).toThrow(/chain/i);
  });

  it("REFUSES a manifest with a missing or malformed contract entry", () => {
    const clone = JSON.parse(JSON.stringify(rawTestnet));
    delete clone.contracts.router;
    expect(() => buildAddressBook(clone, 46630)).toThrow(/router/);

    const clone2 = JSON.parse(JSON.stringify(rawTestnet));
    clone2.contracts.router.address = "0x1234";
    expect(() => buildAddressBook(clone2, 46630)).toThrow(/router/);
  });
});
