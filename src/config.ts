/**
 * Env config for @loot/agent-mcp. All values are read once at startup and
 * validated fail-closed:
 *
 *   LOOT_AGENT_PRIVATE_KEY  optional; absent = read-only mode (write tools
 *                           refuse, server still serves reads). A MALFORMED
 *                           key refuses to start instead of silently
 *                           downgrading: the operator thought they armed the
 *                           agent, so pretending read-only was intended is
 *                           the quiet failure class this repo bans.
 *   LOOT_CHAIN_ID           default 4663 (mainnet, REAL MONEY - the live
 *                           product; owner ruling R-29 addendum 2026-08-17,
 *                           DECISIONS.md). 46630 (testnet, no deployed
 *                           services) must be set explicitly. Anything else
 *                           refuses to start.
 *   LOOT_RPC                default: the rpc field of the matching
 *                           deployments manifest.
 *   LOOT_API_URL            loot-api-v3 base url. Defaults to the production
 *                           service on mainnet; no default on testnet (no
 *                           deployed service serves 46630). API-backed tools
 *                           error honestly when it is absent.
 */
import { loadManifest } from "./addresses";

export type LootChainId = 4663 | 46630;

export interface AgentConfig {
  chainId: LootChainId;
  rpcUrl: string;
  apiUrl: string | null;
  privateKey: `0x${string}` | null;
  readOnly: boolean;
}

/** Empty-string envs behave like unset: a blank line in a .env file must not
 *  arm anything or override a default. No trimming: " 4663" is a typo, not a
 *  chain id. */
function present(value: string | undefined): string | undefined {
  return value === undefined || value === "" ? undefined : value;
}

function assertHttpUrl(value: string, name: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${name} is not a valid url: ${JSON.stringify(value)}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${name} must be http(s), got ${parsed.protocol}`);
  }
  return value;
}

/** The deployed loot-api-v3 (same base the QA cert lanes hit,
 *  qa-scripts/_mnet-1-launch.mjs). Mainnet only: nothing serves 46630. */
const MAINNET_API_URL = "https://loot-api-v3-production.up.railway.app";

export function loadConfig(env: Record<string, string | undefined>): AgentConfig {
  const rawChain = present(env.LOOT_CHAIN_ID);
  let chainId: LootChainId = 4663;
  if (rawChain !== undefined) {
    if (!/^\d+$/.test(rawChain) || (Number(rawChain) !== 46630 && Number(rawChain) !== 4663)) {
      throw new Error(
        `LOOT_CHAIN_ID must be 46630 (testnet) or 4663 (mainnet); got ${JSON.stringify(rawChain)}. Refusing to start.`,
      );
    }
    chainId = Number(rawChain) as LootChainId;
  }

  const rawKey = present(env.LOOT_AGENT_PRIVATE_KEY);
  let privateKey: `0x${string}` | null = null;
  if (rawKey !== undefined) {
    if (!/^0x[0-9a-fA-F]{64}$/.test(rawKey)) {
      throw new Error(
        "LOOT_AGENT_PRIVATE_KEY is set but is not a 0x-prefixed 32-byte hex key. Refusing to start rather than silently running read-only; unset it if read-only mode is what you want.",
      );
    }
    privateKey = rawKey as `0x${string}`;
  }

  const rawRpc = present(env.LOOT_RPC);
  const rpcUrl = rawRpc !== undefined ? assertHttpUrl(rawRpc, "LOOT_RPC") : loadManifest(chainId).rpc;

  const rawApi = present(env.LOOT_API_URL);
  const apiUrl =
    rawApi !== undefined
      ? assertHttpUrl(rawApi, "LOOT_API_URL").replace(/\/+$/, "")
      : chainId === 4663
        ? MAINNET_API_URL
        : null;

  return { chainId, rpcUrl, apiUrl, privateKey, readOnly: privateKey === null };
}
