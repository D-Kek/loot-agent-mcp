/**
 * Tx-shape parity: this package must put EXACTLY the bytes on the wire that
 * the web trade lane (apps/web/src/lib/tradeTx.ts + contracts.ts) puts there.
 *
 * The fixture hex below was generated OFFLINE from the ABI literals in
 * apps/web/src/lib/contracts.ts (ROUTER_ABI, ERC20_ABI) via viem
 * encodeFunctionData / toFunctionSelector - the SAME ABIs the web lanes
 * encode with. If src/abi.ts ever drifts from the web lane, these literals
 * catch it.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  decodeFunctionData,
  encodeFunctionData,
  encodeFunctionResult,
  parseEther,
  parseTransaction,
  toFunctionSelector,
} from "viem";
import { ERC20_ABI, ROUTER_ABI } from "./abi";
import { APPROVE_GAS, SWAP_GAS } from "./gas";
import { loadConfig } from "./config";
import { createToolContext } from "./context";
import { buildTools } from "./tools/registry";
import { mockRpc } from "./test-helpers";

const TOKEN = "0x1111111111111111111111111111111111111111" as const;
const SPENDER = "0x2222222222222222222222222222222222222222" as const;
const DEADLINE = 1700000000n;
const SQRT = 79228162514264337593543950336n; // 2^96
const KEY = `0x${"11".repeat(32)}` as const;

/** Generated 2026-08-17 from the apps/web ABI literals (see file header). */
const FIXTURES = {
  selectors: {
    buy: "0xa59ac6dd",
    buyUpTo: "0x0b8bee45",
    sell: "0x92cdbac5",
    sellUpTo: "0xf74dbdb9",
    approve: "0x095ea7b3",
    allowance: "0xdd62ed3e",
    balanceOf: "0x70a08231",
  },
  calldata: {
    buy: "0xa59ac6dd000000000000000000000000111111111111111111111111111111111111111100000000000000000000000000000000000000000000000001b69b4ba630f34e000000000000000000000000000000000000000000000000000000006553f100",
    buyUpTo:
      "0x0b8bee4500000000000000000000000011111111111111111111111111111111111111110000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000000000000000000000006553f100",
    sell: "0x92cdbac500000000000000000000000011111111111111111111111111111111111111110000000000000000000000000000000000000000000000004563918244f40000000000000000000000000000000000000000000000000000000000003ade68b1000000000000000000000000000000000000000000000000000000006553f100",
    sellUpTo:
      "0xf74dbdb900000000000000000000000011111111111111111111111111111111111111110000000000000000000000000000000000000000000000004563918244f400000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000000000000000000000006553f100",
    approveMax:
      "0x095ea7b30000000000000000000000002222222222222222222222222222222222222222ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
  },
} as const;

const SEL = FIXTURES.selectors;

function armedCtx(opts: Parameters<typeof mockRpc>[0] = {}) {
  const rpc = mockRpc(opts);
  const config = loadConfig({ LOOT_CHAIN_ID: "46630", LOOT_AGENT_PRIVATE_KEY: KEY, LOOT_RPC: "http://mock.invalid" });
  const ctx = createToolContext(config, { transport: rpc.transport });
  return { rpc, ctx };
}

function toolOf(ctx: ReturnType<typeof armedCtx>["ctx"], name: string) {
  const t = buildTools(ctx).find((x) => x.name === name);
  if (!t) throw new Error(`tool ${name} not registered`);
  return t;
}

describe("selector parity with the web trade lane", () => {
  it("every router/erc20 selector matches the fixture derived from apps/web contracts.ts", () => {
    const checks: Array<[string, string, string]> = [
      ["buy", toFunctionSelector("buy(address,uint256,uint256)"), SEL.buy],
      ["buyUpTo", toFunctionSelector("buyUpTo(address,uint160,uint256)"), SEL.buyUpTo],
      ["sell", toFunctionSelector("sell(address,uint256,uint256,uint256)"), SEL.sell],
      ["sellUpTo", toFunctionSelector("sellUpTo(address,uint256,uint160,uint256)"), SEL.sellUpTo],
      ["approve", toFunctionSelector("approve(address,uint256)"), SEL.approve],
      ["allowance", toFunctionSelector("allowance(address,address)"), SEL.allowance],
      ["balanceOf", toFunctionSelector("balanceOf(address)"), SEL.balanceOf],
    ];
    expect(checks.length).toBeGreaterThan(0);
    for (const [name, got, want] of checks) expect(got, name).toBe(want);
  });

  it("calldata encoded with THIS package's ABI is byte-identical to the web-lane fixtures", () => {
    expect(encodeFunctionData({ abi: ROUTER_ABI, functionName: "buy", args: [TOKEN, 123456789012345678n, DEADLINE] })).toBe(
      FIXTURES.calldata.buy,
    );
    expect(encodeFunctionData({ abi: ROUTER_ABI, functionName: "buyUpTo", args: [TOKEN, SQRT, DEADLINE] })).toBe(
      FIXTURES.calldata.buyUpTo,
    );
    expect(
      encodeFunctionData({ abi: ROUTER_ABI, functionName: "sell", args: [TOKEN, 5000000000000000000n, 987654321n, DEADLINE] }),
    ).toBe(FIXTURES.calldata.sell);
    expect(
      encodeFunctionData({ abi: ROUTER_ABI, functionName: "sellUpTo", args: [TOKEN, 5000000000000000000n, SQRT, DEADLINE] }),
    ).toBe(FIXTURES.calldata.sellUpTo);
    expect(
      encodeFunctionData({
        abi: ERC20_ABI,
        functionName: "approve",
        args: [SPENDER, (1n << 256n) - 1n],
      }),
    ).toBe(FIXTURES.calldata.approveMax);
  });
});

describe("fixed gas law", () => {
  it("swap gas is the literal 5,000,000 and approve 250,000 (apps/web gasHints v4 lockstep)", () => {
    expect(SWAP_GAS).toBe(5_000_000n);
    expect(APPROVE_GAS).toBe(250_000n);
  });

  it("no source file mentions gas estimation at all (grep-proof)", () => {
    const files = readdirSync(join(__dirname), { recursive: true })
      .map(String)
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.endsWith("test-helpers.ts"));
    expect(files.length).toBeGreaterThanOrEqual(10); // zero-measurement guard
    for (const f of files) {
      const content = readFileSync(join(__dirname, f), "utf8");
      expect(content.includes("estimateGas"), `${f} must never touch gas estimation`).toBe(false);
    }
  });
});

describe("loot_buy write path (mock transport spy)", () => {
  it("broadcasts one buy tx: fixed 5M gas, router target, exact args, and NEVER estimates gas", async () => {
    const { rpc, ctx } = armedCtx({
      call: (tx) => {
        const sel = String(tx.data).slice(0, 10);
        if (sel === SEL.buy)
          return encodeFunctionResult({ abi: ROUTER_ABI, functionName: "buy", result: [1_000_000n, 0n] });
        throw new Error(`unexpected eth_call ${sel}`);
      },
    });
    const before = Math.floor(Date.now() / 1000);
    const result = (await toolOf(ctx, "loot_buy").handler({ token: TOKEN, eth_in: "0.01", slippage_bps: 200 })) as any;
    const after = Math.floor(Date.now() / 1000);

    expect(rpc.rawTxs.length).toBe(1);
    const parsed = parseTransaction(rpc.rawTxs[0] as `0x${string}`);
    expect(parsed.gas).toBe(5_000_000n);
    expect(parsed.to?.toLowerCase()).toBe(ctx.book.router.toLowerCase());
    expect(parsed.value).toBe(parseEther("0.01"));

    const decoded = decodeFunctionData({ abi: ROUTER_ABI, data: parsed.data! });
    expect(decoded.functionName).toBe("buy");
    expect((decoded.args![0] as string).toLowerCase()).toBe(TOKEN.toLowerCase());
    // quote 1,000,000 tokens at 200 bps slippage: minTokensOut = 980,000 exactly
    expect(decoded.args![1]).toBe(980_000n);
    const deadline = decoded.args![2] as bigint;
    expect(deadline).toBeGreaterThanOrEqual(BigInt(before + 250));
    expect(deadline).toBeLessThanOrEqual(BigInt(after + 320));

    expect(rpc.calls.filter((c) => c.method === "eth_estimateGas").length).toBe(0);
    expect(result.status).toBe("success");
    expect(result.hash).toMatch(/^0x[0-9a-f]{64}$/);
  });
});

describe("loot_sell write path (mock transport spy)", () => {
  it("allowance short: approves the router for max first (250k gas), then sells at 5M gas with the quoted floor", async () => {
    const { rpc, ctx } = armedCtx({
      call: (tx) => {
        const sel = String(tx.data).slice(0, 10);
        if (sel === SEL.allowance) return encodeFunctionResult({ abi: ERC20_ABI, functionName: "allowance", result: 0n });
        if (sel === SEL.sell) return encodeFunctionResult({ abi: ROUTER_ABI, functionName: "sell", result: 500_000n });
        throw new Error(`unexpected eth_call ${sel}`);
      },
    });
    await toolOf(ctx, "loot_sell").handler({ token: TOKEN, amount_tokens: "5", slippage_bps: 200 });

    expect(rpc.rawTxs.length).toBe(2);
    const approve = parseTransaction(rpc.rawTxs[0] as `0x${string}`);
    expect(approve.gas).toBe(250_000n);
    expect(approve.to?.toLowerCase()).toBe(TOKEN.toLowerCase());
    const approveDecoded = decodeFunctionData({ abi: ERC20_ABI, data: approve.data! });
    expect(approveDecoded.functionName).toBe("approve");
    expect((approveDecoded.args![0] as string).toLowerCase()).toBe(ctx.book.router.toLowerCase());
    expect(approveDecoded.args![1]).toBe((1n << 256n) - 1n);

    const sell = parseTransaction(rpc.rawTxs[1] as `0x${string}`);
    expect(sell.gas).toBe(5_000_000n);
    expect(sell.to?.toLowerCase()).toBe(ctx.book.router.toLowerCase());
    const sellDecoded = decodeFunctionData({ abi: ROUTER_ABI, data: sell.data! });
    expect(sellDecoded.functionName).toBe("sell");
    expect(sellDecoded.args![1]).toBe(parseEther("5"));
    // quote 500,000 wei out at 200 bps: minEthOut = 490,000 exactly - never 0
    expect(sellDecoded.args![2]).toBe(490_000n);

    expect(rpc.calls.filter((c) => c.method === "eth_estimateGas").length).toBe(0);
  });

  it("an unquotable sell FAILS CLOSED: nothing is broadcast, no unprotected minEthOut=0 sell exists", async () => {
    const { rpc, ctx } = armedCtx({
      call: (tx) => {
        const sel = String(tx.data).slice(0, 10);
        if (sel === SEL.allowance)
          return encodeFunctionResult({ abi: ERC20_ABI, functionName: "allowance", result: (1n << 255n) });
        throw new Error("transport dead"); // the sell quote dies
      },
    });
    await expect(toolOf(ctx, "loot_sell").handler({ token: TOKEN, amount_tokens: "5" })).rejects.toThrow(
      /nothing was sent/i,
    );
    expect(rpc.rawTxs.length).toBe(0);
  });

  it("percent sells read the balance and sell that fraction", async () => {
    const { rpc, ctx } = armedCtx({
      call: (tx) => {
        const sel = String(tx.data).slice(0, 10);
        if (sel === SEL.balanceOf)
          return encodeFunctionResult({ abi: ERC20_ABI, functionName: "balanceOf", result: parseEther("100") });
        if (sel === SEL.allowance)
          return encodeFunctionResult({ abi: ERC20_ABI, functionName: "allowance", result: (1n << 255n) });
        if (sel === SEL.sell) return encodeFunctionResult({ abi: ROUTER_ABI, functionName: "sell", result: 500_000n });
        throw new Error(`unexpected eth_call ${sel}`);
      },
    });
    await toolOf(ctx, "loot_sell").handler({ token: TOKEN, percent: 25 });
    expect(rpc.rawTxs.length).toBe(1);
    const sell = parseTransaction(rpc.rawTxs[0] as `0x${string}`);
    const decoded = decodeFunctionData({ abi: ROUTER_ABI, data: sell.data! });
    expect(decoded.args![1]).toBe(parseEther("25"));
  });
});

describe("chain-id guard on the write path", () => {
  it("RPC on the wrong chain: every write refuses, no tx leaves", async () => {
    const { rpc, ctx } = armedCtx({ chainIdHex: "0x1237" }); // 4663 while configured for 46630
    await expect(toolOf(ctx, "loot_buy").handler({ token: TOKEN, eth_in: "0.01" })).rejects.toThrow(/refusing to send/i);
    await expect(toolOf(ctx, "loot_sell").handler({ token: TOKEN, amount_tokens: "1" })).rejects.toThrow(
      /refusing to send/i,
    );
    expect(rpc.rawTxs.length).toBe(0);
  });

  it("read-only mode (no key): write tools report disabled, no tx leaves", async () => {
    const rpc = mockRpc();
    const config = loadConfig({ LOOT_CHAIN_ID: "46630", LOOT_RPC: "http://mock.invalid" });
    const ctx = createToolContext(config, { transport: rpc.transport });
    await expect(toolOf(ctx, "loot_buy").handler({ token: TOKEN, eth_in: "0.01" })).rejects.toThrow(/read-only/i);
    await expect(toolOf(ctx, "loot_sell").handler({ token: TOKEN, amount_tokens: "1" })).rejects.toThrow(/read-only/i);
    expect(rpc.rawTxs.length).toBe(0);
  });
});
