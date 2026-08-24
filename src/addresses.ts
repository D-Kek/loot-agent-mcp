/**
 * Address book for @loot/agent-mcp.
 *
 * Every address comes from the deployments manifests, never typed by hand
 * (CLAUDE.md: never retype an address from a prompt, a commit message, or
 * memory). The manifests are the per-generation source of truth:
 *   deployments/mainnet-v1.json  = the LIVE 4663 stack (immutable, keyless)
 *   deployments/testnet-v46.json = the current 46630 stack
 *
 * Fail-closed by design: a manifest whose chainId does not match the
 * configured chain, or a missing/malformed contract entry, refuses to build.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { LootChainId } from "./config";

export interface ManifestContractEntry {
  address?: string;
  deployBlock?: number;
  note?: string;
}

export interface LootManifest {
  chainId: number;
  rpc: string;
  network?: string;
  generation?: string;
  contracts: Record<string, ManifestContractEntry | string>;
}

export interface AddressBook {
  chainId: LootChainId;
  network: string;
  generation: string;
  router: `0x${string}`;
  factory: `0x${string}`;
  ledger: `0x${string}`;
  rails: `0x${string}`;
  purse: `0x${string}`;
  hook: `0x${string}`;
  poolManager: `0x${string}`;
  stateView: `0x${string}`;
  feeSplitter: `0x${string}`;
  gate: `0x${string}`;
  referral: `0x${string}`;
  treasuryProxy: `0x${string}`;
  boost: `0x${string}`;
}

const MANIFEST_FILES: Record<LootChainId, string> = {
  46630: "testnet-v46.json",
  4663: "mainnet-v1.json",
};

/** Walk up from this module until the repo's deployments/ directory appears.
 *  Works from src (tests, tsx) and dist (built) alike. */
export function findDeploymentsDir(): string {
  let dir = __dirname;
  for (let i = 0; i < 10; i++) {
    const candidate = join(dir, "deployments");
    if (existsSync(join(candidate, "mainnet-v1.json"))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(
    `could not locate the deployments/ directory above ${__dirname}; @loot/agent-mcp must run from inside the loot workspace`,
  );
}

export function loadManifest(chainId: LootChainId): LootManifest {
  const file = MANIFEST_FILES[chainId];
  if (!file) throw new Error(`no deployments manifest for chain id ${chainId}`);
  const path = join(findDeploymentsDir(), file);
  const parsed = JSON.parse(readFileSync(path, "utf8")) as LootManifest;
  if (parsed.chainId !== chainId) {
    throw new Error(
      `manifest chain mismatch: ${file} says chainId ${parsed.chainId} but ${chainId} was requested; refusing to start`,
    );
  }
  if (typeof parsed.rpc !== "string" || !/^https?:\/\//.test(parsed.rpc)) {
    throw new Error(`manifest ${file} has no usable rpc field; refusing to start`);
  }
  return parsed;
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

function contractAddress(manifest: LootManifest, key: string): `0x${string}` {
  const entry = manifest.contracts?.[key];
  // Manifests store {address, deployBlock} objects; a bare string entry once
  // silently resolved undefined in lanes expecting the object shape (see the
  // deployBlocksNote in testnet-v46.json), so both shapes are handled here
  // and both are validated.
  const address = typeof entry === "string" ? entry : entry?.address;
  if (typeof address !== "string" || !ADDRESS_RE.test(address)) {
    throw new Error(
      `manifest for chain ${manifest.chainId} has no valid contracts.${key} address; refusing to start`,
    );
  }
  return address as `0x${string}`;
}

export function buildAddressBook(manifest: LootManifest, expectedChainId: LootChainId): AddressBook {
  if (manifest.chainId !== expectedChainId) {
    throw new Error(
      `manifest chain mismatch: manifest says chainId ${manifest.chainId} but LOOT_CHAIN_ID is ${expectedChainId}; refusing to start`,
    );
  }
  return {
    chainId: expectedChainId,
    network: manifest.network ?? "",
    generation: manifest.generation ?? "",
    router: contractAddress(manifest, "router"),
    factory: contractAddress(manifest, "factory"),
    ledger: contractAddress(manifest, "lootLedgerV4"),
    rails: contractAddress(manifest, "traderRailsV4"),
    purse: contractAddress(manifest, "kingsPurseV4"),
    hook: contractAddress(manifest, "lootHookV4"),
    poolManager: contractAddress(manifest, "poolManager"),
    stateView: contractAddress(manifest, "stateView"),
    feeSplitter: contractAddress(manifest, "feeSplitter"),
    gate: contractAddress(manifest, "launchGateV31"),
    referral: contractAddress(manifest, "referralRegistryV3"),
    treasuryProxy: contractAddress(manifest, "protocolTreasuryProxy"),
    boost: contractAddress(manifest, "lootBoostV3"),
  };
}
