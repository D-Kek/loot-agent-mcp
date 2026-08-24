/**
 * Test-only mock JSON-RPC transport. Excluded from the build (tsconfig) —
 * imported by *.test.ts only.
 *
 * The spy records EVERY request so the parity tests can prove the failure
 * direction: not just "the tx looked right" but "eth_estimateGas was never
 * called" and "nothing was broadcast" (CLAUDE.md: never send v4 trade probes
 * with eth_estimateGas; test the failure direction).
 */
import { custom, encodeAbiParameters, encodeEventTopics, getAbiItem, type Abi } from "viem";

export interface RpcCall {
  method: string;
  params: unknown[];
}

export interface EthCallTx {
  to?: string;
  data?: string;
  value?: string;
  from?: string;
}

export interface MockRpcOptions {
  /** hex chain id the RPC reports; default 0xb626 (46630) */
  chainIdHex?: string;
  /** eth_call dispatcher: return hex data, or throw to simulate revert/transport death */
  call?: (tx: EthCallTx) => string;
  /** Per-broadcast receipt logs, keyed by eth_sendRawTransaction order (0-based). */
  receiptLogs?: (index: number, rawTx: string) => unknown[];
  /** eth_getCode answer per address; default non-empty bytecode (deployed). */
  getCode?: (address: string) => string;
  /** Per-broadcast receipt status ("0x1"/"0x0"), keyed like receiptLogs; default success. */
  receiptStatus?: (index: number, rawTx: string) => string;
  /** Return true to answer null for this receipt ask (tx not yet mined).
   *  `ask` counts eth_getTransactionReceipt calls per tx, from 1. */
  receiptAbsent?: (index: number, ask: number, rawTx: string) => boolean;
}

export function mockRpc(opts: MockRpcOptions = {}) {
  const calls: RpcCall[] = [];
  const rawTxs: string[] = [];
  const receiptAsks: Record<number, number> = {};
  /** Unique per-broadcast hash: index+1, hex, left-padded. Lets receipt
   *  lookups map back to the broadcast order for opts.receiptLogs. */
  const hashFor = (i: number) => `0x${(i + 1).toString(16).padStart(64, "0")}`;
  const blockHash = `0x${"ab".repeat(32)}`;
  const provider = {
    async request({ method, params }: { method: string; params?: unknown[] }): Promise<unknown> {
      calls.push({ method, params: params ?? [] });
      switch (method) {
        case "eth_chainId":
          return opts.chainIdHex ?? "0xb626";
        case "eth_blockNumber":
          return "0x2";
        case "eth_getTransactionCount":
          return "0x0";
        case "eth_getBlockByNumber":
          return {
            number: "0x2",
            hash: blockHash,
            parentHash: `0x${"00".repeat(32)}`,
            baseFeePerGas: "0x3b9aca00",
            gasLimit: "0x1c9c380",
            gasUsed: "0x5208",
            timestamp: "0x1",
            miner: `0x${"00".repeat(20)}`,
            difficulty: "0x0",
            totalDifficulty: "0x0",
            extraData: "0x",
            logsBloom: `0x${"00".repeat(256)}`,
            nonce: "0x0000000000000000",
            sha3Uncles: `0x${"00".repeat(32)}`,
            size: "0x100",
            stateRoot: `0x${"00".repeat(32)}`,
            transactionsRoot: `0x${"00".repeat(32)}`,
            receiptsRoot: `0x${"00".repeat(32)}`,
            uncles: [],
            transactions: [],
          };
        case "eth_maxPriorityFeePerGas":
          return "0x3b9aca00";
        case "eth_gasPrice":
          return "0x3b9aca00";
        case "eth_getBalance":
          return "0xde0b6b3a7640000"; // 1 ETH
        case "eth_getCode":
          return opts.getCode ? opts.getCode(String(params?.[0] ?? "")) : "0x6080604052";
        case "eth_estimateGas":
          // The banned lane. Recording it above is what lets tests assert it
          // was never reached; throwing makes any accidental use fail loudly.
          throw new Error("eth_estimateGas is banned on the trade lane and was called");
        case "eth_call": {
          const tx = (params?.[0] ?? {}) as EthCallTx;
          if (!opts.call) throw new Error(`unmocked eth_call to ${tx.to} data ${String(tx.data).slice(0, 10)}`);
          return opts.call(tx);
        }
        case "eth_sendRawTransaction":
          rawTxs.push(params?.[0] as string);
          return hashFor(rawTxs.length - 1);
        case "eth_getTransactionByHash":
          return {
            hash: params?.[0] ?? hashFor(0),
            blockHash,
            blockNumber: "0x2",
            from: `0x${"11".repeat(20)}`,
            to: `0x${"22".repeat(20)}`,
            gas: "0x4c4b40",
            gasPrice: "0x3b9aca00",
            input: "0x",
            nonce: "0x0",
            transactionIndex: "0x0",
            value: "0x0",
            type: "0x2",
            chainId: opts.chainIdHex ?? "0xb626",
            v: "0x0",
            r: "0x0",
            s: "0x0",
          };
        case "eth_getTransactionReceipt": {
          const wanted = String(params?.[0] ?? hashFor(0));
          const index = Number.parseInt(wanted.slice(2), 16) - 1;
          const known = Number.isInteger(index) && index >= 0 && index < rawTxs.length;
          if (known && opts.receiptAbsent) {
            receiptAsks[index] = (receiptAsks[index] ?? 0) + 1;
            if (opts.receiptAbsent(index, receiptAsks[index]!, rawTxs[index]!)) return null;
          }
          return {
            transactionHash: wanted,
            transactionIndex: "0x0",
            blockHash,
            blockNumber: "0x2",
            from: `0x${"11".repeat(20)}`,
            to: `0x${"22".repeat(20)}`,
            cumulativeGasUsed: "0x5208",
            gasUsed: "0x5208",
            contractAddress: null,
            logs: known && opts.receiptLogs ? opts.receiptLogs(index, rawTxs[index]!) : [],
            logsBloom: `0x${"00".repeat(256)}`,
            status: known && opts.receiptStatus ? opts.receiptStatus(index, rawTxs[index]!) : "0x1",
            effectiveGasPrice: "0x3b9aca00",
            type: "0x2",
          };
        }
        default:
          throw new Error(`unmocked rpc method ${method}`);
      }
    },
  };
  const transport = custom(provider, { retryCount: 0 });
  return { transport, calls, rawTxs };
}

/**
 * Build one raw JSON-RPC log for a receipt: topics via encodeEventTopics
 * (indexed args), data via encodeAbiParameters over the non-indexed inputs,
 * both against the SAME abi the implementation decodes with.
 */
export function evLog(
  abi: Abi,
  eventName: string,
  args: Record<string, unknown>,
  address: string = `0x${"33".repeat(20)}`,
): Record<string, unknown> {
  const topics = encodeEventTopics({ abi, eventName, args } as never);
  const item = getAbiItem({ abi, name: eventName } as never) as unknown as {
    inputs: Array<{ name: string; type: string; indexed?: boolean }>;
  };
  const nonIndexed = item.inputs.filter((i) => !i.indexed);
  const data =
    nonIndexed.length > 0
      ? encodeAbiParameters(
          nonIndexed,
          nonIndexed.map((i) => args[i.name]),
        )
      : "0x";
  return {
    address,
    topics,
    data,
    blockNumber: "0x2",
    blockHash: `0x${"ab".repeat(32)}`,
    transactionHash: `0x${"01".padStart(64, "0")}`,
    transactionIndex: "0x0",
    logIndex: "0x0",
    removed: false,
  };
}

/** Drand mirror fetch mock: serves `beacon` for its round's /public/ URL.
 *  Other rounds 404 (drand's not-published-yet answer). */
export function mockDrandFetch(beacon: { round: number; signature: string }) {
  const seen: string[] = [];
  const fetchFn = (async (url: string | URL) => {
    const u = String(url);
    seen.push(u);
    const hit = u.endsWith(`/public/${beacon.round}`);
    return {
      ok: hit,
      status: hit ? 200 : 404,
      json: async () => beacon,
      text: async () => JSON.stringify(beacon),
    };
  }) as unknown as typeof fetch;
  return { fetchFn, seen };
}

/** Minimal fetch mock for LootApi tests: dispatch on URL substring. */
export function mockFetch(routes: Array<{ match: string; payload?: unknown; status?: number }>) {
  const seen: string[] = [];
  const fetchFn = (async (url: string | URL) => {
    const u = String(url);
    seen.push(u);
    const route = routes.find((r) => u.includes(r.match));
    if (!route) throw new Error(`unmocked fetch ${u}`);
    const status = route.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => ({ result: { data: { json: route.payload } } }),
      text: async () => JSON.stringify(route.payload ?? null),
    };
  }) as unknown as typeof fetch;
  return { fetchFn, seen };
}
