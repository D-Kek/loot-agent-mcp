/**
 * ToolContext: everything a tool handler needs, assembled once at startup.
 * Tests inject a mock transport, a mock fetch, a mock clock/sleep and drand
 * fetch options through the options seam; production passes nothing and gets
 * the configured RPC, global fetch and real time.
 */
import { createPublicClient, createWalletClient, http, type PublicClient, type Transport, type WalletClient } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { buildAddressBook, loadManifest, type AddressBook } from "./addresses";
import { LootApi } from "./api";
import { ChainIdGuard, lootChain } from "./chain";
import type { AgentConfig } from "./config";
import type { FetchBeaconOpts } from "./drand";

export interface ToolContext {
  config: AgentConfig;
  book: AddressBook;
  publicClient: PublicClient;
  walletClient: WalletClient | null;
  account: PrivateKeyAccount | null;
  guard: ChainIdGuard;
  api: LootApi | null;
  /** Clock seam (ms epoch) — the open flow's round wait math rides it. */
  now: () => number;
  /** Sleep seam — tests make it instant. */
  sleep: (ms: number) => Promise<void>;
  /** sendAndConfirm's receipt wait window; tests shrink it to force the
   *  timeout-recovery paths without real waiting. */
  receiptTimeoutMs: number;
  /** drand fetch options (fetchImpl/deadlines) — tests inject mirrors here. */
  drand: FetchBeaconOpts;
}

export interface ToolContextOptions {
  transport?: Transport;
  fetchFn?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  receiptTimeoutMs?: number;
  drand?: FetchBeaconOpts;
}

export function createToolContext(config: AgentConfig, opts: ToolContextOptions = {}): ToolContext {
  const manifest = loadManifest(config.chainId);
  const book = buildAddressBook(manifest, config.chainId);
  const chain = lootChain(config.chainId, config.rpcUrl);
  const transport = opts.transport ?? http(config.rpcUrl);
  const publicClient = createPublicClient({ chain, transport }) as PublicClient;
  const account = config.privateKey ? privateKeyToAccount(config.privateKey) : null;
  const walletClient = account ? createWalletClient({ account, chain, transport }) : null;
  const guard = new ChainIdGuard(config.chainId);
  const api = config.apiUrl ? new LootApi(config.apiUrl, opts.fetchFn) : null;
  return {
    config,
    book,
    publicClient,
    walletClient,
    account,
    guard,
    api,
    now: opts.now ?? Date.now,
    sleep: opts.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))),
    receiptTimeoutMs: opts.receiptTimeoutMs ?? 120_000,
    drand: opts.drand ?? {},
  };
}
