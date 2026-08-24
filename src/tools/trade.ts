/**
 * Trade tools: loot_buy and loot_sell.
 *
 * Tx shapes re-derived from the web trade lane, apps/web/src/lib/tradeTx.ts
 * (the DEFAULT broadcast lane) and contracts.ts:
 *   - buy(token, minTokensOut, deadline) payable; sell(token, tokensIn,
 *     minEthOut, deadline) after an ERC20 max-approve of the router.
 *   - FIXED 5,000,000 gas on every v4 swap, 250,000 on approve (gas.ts). Gas
 *     estimation is banned on this lane: an estimated limit could under-fund
 *     the pool's fee-crank budget and you measure the harness, not the trade.
 *   - Execution-time quote via eth_call of the REAL router function: a revert
 *     is a doomed trade and throws the honest reason BEFORE broadcast.
 *   - Sell floor law (web T3-6): a sell that cannot be priced is REFUSED.
 *     There is no minEthOut=0 fallback lane in this package at all.
 *   - Buy parity: a transport-dead quote falls back to minTokensOut=0, same
 *     as the web manual lane; the on-chain caps still clamp and buy exposure
 *     is bounded by eth_in.
 */
import { decodeFunctionResult, encodeFunctionData, maxUint256, parseEther, parseEventLogs } from "viem";
import { z } from "zod";
import { ERC20_ABI, ROUTER_ABI } from "../abi";
import { APPROVE_GAS, SWAP_GAS } from "../gas";
import type { ToolContext } from "../context";
import { addressInput, assertAddress } from "./reads";
import { requireArmed, sendAndConfirm } from "./send";
import type { ToolDef } from "./types";

const SELL_UNPRICEABLE =
  "Cannot price this sell right now. Nothing was sent, try again in a moment.";

function clampBps(value: unknown): bigint {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : 200;
  return BigInt(Math.min(Math.max(n, 0), 5_000));
}

function tradeDeadline(value: unknown): bigint {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : 300;
  const clamped = Math.min(Math.max(n, 30), 3_600);
  return BigInt(Math.floor(Date.now() / 1000) + clamped);
}

/**
 * Execution-time quote (tradeTx.ts simulateRouterOut parity): eth_call the
 * real router function as the agent wallet. A REVERT means the trade is
 * doomed at send time and throws the reason. A transport error returns null
 * and the caller applies its lane's fallback law.
 */
async function simulateRouterOut(
  ctx: ToolContext,
  account: `0x${string}`,
  functionName: "buy" | "sell",
  args: readonly unknown[],
  value: bigint,
): Promise<bigint | null> {
  try {
    const res = await ctx.publicClient.call({
      account,
      to: ctx.book.router,
      data: encodeFunctionData({ abi: ROUTER_ABI, functionName, args: args as never }),
      ...(value > 0n ? { value } : {}),
    });
    if (!res.data) return null;
    const dec = decodeFunctionResult({ abi: ROUTER_ABI, functionName, data: res.data }) as unknown;
    return (Array.isArray(dec) ? dec[0] : dec) as bigint;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/revert/i.test(msg)) {
      const reason = /reverted with the following reason:\s*([^\n]+)/i.exec(msg)?.[1];
      throw new Error(`Trade would fail: ${reason ?? msg.slice(0, 160)}`);
    }
    return null; // transport hiccup; the router still enforces on-chain
  }
}

export function tradeTools(ctx: ToolContext): ToolDef[] {
  const buy: ToolDef = {
    name: "loot_buy",
    description:
      "Buy a LOOT token with ETH through the deployed router. Quotes the exact trade first via eth_call and demands the quote minus slippage_bps (default 200). Fixed 5,000,000 gas, never estimated. Needs LOOT_AGENT_PRIVATE_KEY.",
    inputSchema: {
      token: addressInput,
      eth_in: z.string().describe("ETH to spend, decimal string, e.g. \"0.05\""),
      slippage_bps: z.number().int().min(0).max(5000).optional(),
      deadline_seconds: z.number().int().min(30).max(3600).optional(),
    },
    handler: async (input) => {
      const { account } = requireArmed(ctx);
      await ctx.guard.assertBeforeSend(ctx.publicClient);
      const token = assertAddress(input.token, "token");
      const value = parseEther(String(input.eth_in ?? ""));
      if (value <= 0n) throw new Error("eth_in must be a positive ETH amount");
      const bps = clampBps(input.slippage_bps);
      const deadline = tradeDeadline(input.deadline_seconds);

      const sim = await simulateRouterOut(ctx, account.address, "buy", [token, 0n, deadline], value);
      // Web manual-lane parity: quote unavailable on transport grounds means
      // minTokensOut 0; the on-chain caps clamp and exposure is bounded by value.
      const minTokensOut = sim !== null && sim > 0n ? (sim * (10_000n - bps)) / 10_000n : 0n;

      const { hash, receipt } = await sendAndConfirm(
        ctx,
        {
          to: ctx.book.router,
          data: encodeFunctionData({ abi: ROUTER_ABI, functionName: "buy", args: [token, minTokensOut, deadline] }),
          value,
          gas: SWAP_GAS,
        },
        "buy",
      );
      const buyEvent = parseEventLogs({ abi: ROUTER_ABI, logs: receipt.logs }).find((e) => e.eventName === "Buy");
      return {
        status: "success",
        hash,
        token,
        eth_in_wei: value.toString(),
        min_tokens_out_wei: minTokensOut.toString(),
        tokens_out_wei: buyEvent ? (buyEvent.args as { tokensOut: bigint }).tokensOut.toString() : null,
        eth_refunded_wei: buyEvent ? (buyEvent.args as { ethRefunded: bigint }).ethRefunded.toString() : null,
        block_number: receipt.blockNumber.toString(),
      };
    },
  };

  const sell: ToolDef = {
    name: "loot_sell",
    description:
      "Sell a LOOT token for ETH through the deployed router. Takes amount_tokens (decimal) or percent of the wallet balance. Approves the router once if needed, quotes the exact sell, and refuses rather than send an unprotected floor. Fixed 5,000,000 gas. Needs LOOT_AGENT_PRIVATE_KEY. Selling burns the game position for the amount sold.",
    inputSchema: {
      token: addressInput,
      amount_tokens: z.string().optional().describe("tokens to sell, decimal string"),
      percent: z.number().min(0.01).max(100).optional().describe("percent of balance to sell instead of amount_tokens"),
      slippage_bps: z.number().int().min(0).max(5000).optional(),
      deadline_seconds: z.number().int().min(30).max(3600).optional(),
    },
    handler: async (input) => {
      const { account } = requireArmed(ctx);
      await ctx.guard.assertBeforeSend(ctx.publicClient);
      const token = assertAddress(input.token, "token");
      if (!input.amount_tokens === !input.percent) {
        throw new Error("pass exactly one of amount_tokens or percent");
      }
      const bps = clampBps(input.slippage_bps);
      const deadline = tradeDeadline(input.deadline_seconds);

      let tokensIn: bigint;
      if (input.amount_tokens) {
        tokensIn = parseEther(String(input.amount_tokens));
      } else {
        const balance = (await ctx.publicClient.readContract({
          address: token,
          abi: ERC20_ABI,
          functionName: "balanceOf",
          args: [account.address],
        })) as bigint;
        tokensIn = (balance * BigInt(Math.round((input.percent as number) * 100))) / 10_000n;
      }
      if (tokensIn <= 0n) throw new Error("nothing to sell: computed token amount is zero");

      const allowance = (await ctx.publicClient.readContract({
        address: token,
        abi: ERC20_ABI,
        functionName: "allowance",
        args: [account.address, ctx.book.router],
      })) as bigint;

      let approveHash: `0x${string}` | null = null;
      if (allowance < tokensIn) {
        // Max-approve the platform's own router once (web-lane parity:
        // per-sell re-approves burn a tx and a receipt wait every time).
        try {
          const approved = await sendAndConfirm(
            ctx,
            {
              to: token,
              data: encodeFunctionData({ abi: ERC20_ABI, functionName: "approve", args: [ctx.book.router, maxUint256] }),
              gas: APPROVE_GAS,
            },
            "approve",
          );
          approveHash = approved.hash;
        } catch (e) {
          throw new Error(`Token approval failed, sell not sent. ${e instanceof Error ? e.message : String(e)}`);
        }
      }

      // Sell floor law: quote the EXACT sell; unquotable means REFUSE. There
      // is no minEthOut=0 lane here at all.
      const sim = await simulateRouterOut(ctx, account.address, "sell", [token, tokensIn, 0n, deadline], 0n);
      if (sim === null || sim <= 0n) throw new Error(SELL_UNPRICEABLE);
      const minEthOut = (sim * (10_000n - bps)) / 10_000n;
      if (minEthOut <= 0n) throw new Error(SELL_UNPRICEABLE);

      const { hash, receipt } = await sendAndConfirm(
        ctx,
        {
          to: ctx.book.router,
          data: encodeFunctionData({ abi: ROUTER_ABI, functionName: "sell", args: [token, tokensIn, minEthOut, deadline] }),
          gas: SWAP_GAS,
        },
        "sell",
      );
      const sellEvent = parseEventLogs({ abi: ROUTER_ABI, logs: receipt.logs }).find((e) => e.eventName === "Sell");
      return {
        status: "success",
        hash,
        approve_hash: approveHash,
        token,
        tokens_in_wei: tokensIn.toString(),
        min_eth_out_wei: minEthOut.toString(),
        eth_out_wei: sellEvent ? (sellEvent.args as { ethOut: bigint }).ethOut.toString() : null,
        block_number: receipt.blockNumber.toString(),
      };
    },
  };

  return [buy, sell];
}
