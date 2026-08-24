/**
 * Read tools: pure chain reads plus the public tRPC display lanes.
 * Nothing in this file can sign or send anything.
 */
import { encodeFunctionData, formatEther, parseEther } from "viem";
import { z } from "zod";
import { ERC20_ABI, LEDGER_ABI, RAILS_ABI, ROUTER_ABI, SLOT0_ABI, TOKEN_POOL_ABI, ZERO_ADDRESS } from "../abi";
import { decodeFunctionResult } from "viem";
import type { LootApi } from "../api";
import type { ToolContext } from "../context";
import { reasonOf } from "./errors";
import { streakStatus, tokenDripStatus, universalDripStatus, type StreakPlayer } from "./streak";
import type { ToolDef } from "./types";

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const Q192 = 1n << 192n;

export const addressInput = z.string().regex(ADDRESS_RE, "0x-prefixed 20-byte hex address");

export function assertAddress(value: unknown, name: string): `0x${string}` {
  if (typeof value !== "string" || !ADDRESS_RE.test(value)) {
    throw new Error(`${name} must be a 0x-prefixed 20-byte hex address, got ${JSON.stringify(value)}`);
  }
  return value as `0x${string}`;
}

export function requireApi(ctx: ToolContext, tool: string): LootApi {
  if (!ctx.api) {
    throw new Error(`${tool} needs the loot API. Set LOOT_API_URL to the loot-api-v3 base url and restart.`);
  }
  return ctx.api;
}

function shortError(e: unknown): string {
  if (e && typeof e === "object" && "shortMessage" in e && typeof (e as { shortMessage: unknown }).shortMessage === "string") {
    return (e as { shortMessage: string }).shortMessage;
  }
  return e instanceof Error ? e.message : String(e);
}

async function tryRead<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch {
    return null;
  }
}

/** Simulate a claim-family call from the wallet: eth_call success means the
 *  claim would execute right now. A revert means not claimable and carries
 *  the contract's own reason. */
async function simulateClaim(
  ctx: ToolContext,
  wallet: `0x${string}`,
  family: string,
  data: `0x${string}`,
): Promise<{ family: string; claimable: boolean; reason?: string }> {
  try {
    await ctx.publicClient.call({ account: wallet, to: ctx.book.ledger, data });
    return { family, claimable: true };
  } catch (e) {
    // decoded + glossed (tools/errors.ts): agents must read zero-state as
    // zero-state, never as breakage
    return { family, claimable: false, reason: reasonOf(e) };
  }
}

export function readTools(ctx: ToolContext): ToolDef[] {
  const { book, publicClient } = ctx;

  const status: ToolDef = {
    name: "loot_status",
    description:
      "Server health and configuration: chain id, RPC chain check, wallet address and balance, armed or read-only mode, API reachability, and the deployed contract addresses in use.",
    inputSchema: {},
    handler: async () => {
      const chainCheck = await ctx.guard.check(publicClient);
      let balance: bigint | null = null;
      if (ctx.account) balance = await tryRead(publicClient.getBalance({ address: ctx.account.address }));
      const apiConfigured = ctx.api !== null;
      const apiReachable = apiConfigured ? await ctx.api!.health() : false;
      return {
        mode: ctx.config.readOnly ? "read-only" : "armed",
        wallet: ctx.account?.address ?? null,
        eth_balance_wei: balance !== null ? balance.toString() : null,
        eth_balance: balance !== null ? formatEther(balance) : null,
        chain_id: ctx.config.chainId,
        chain_check: { ok: chainCheck.ok, observed: chainCheck.observed, error: chainCheck.error },
        rpc_url: ctx.config.rpcUrl,
        network: book.network,
        generation: book.generation.slice(0, 120),
        api: { configured: apiConfigured, url: ctx.api?.base ?? null, reachable: apiReachable },
        addresses: {
          router: book.router,
          factory: book.factory,
          ledger: book.ledger,
          rails: book.rails,
          purse: book.purse,
          gate: book.gate,
        },
      };
    },
  };

  const listTokens: ToolDef = {
    name: "loot_list_tokens",
    description:
      "Discover LOOT tokens from the platform feed. Filters: new, bonding (pre-graduation), graduated, trending, rising, all. Optional search and sorting. Needs LOOT_API_URL.",
    inputSchema: {
      filter: z.enum(["new", "bonding", "graduated", "all", "trending", "rising"]).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      search: z.string().optional(),
      sort_by: z.enum(["marketCap", "createdAt", "volume", "volume24h", "holderCount"]).optional(),
      sort_order: z.enum(["asc", "desc"]).optional(),
    },
    handler: async (input) => {
      const api = requireApi(ctx, "loot_list_tokens");
      const res = await api.query<{ items?: Array<Record<string, unknown>>; nextCursor?: string | null }>("token.list", {
        filter: (input.filter as string) ?? "new",
        limit: (input.limit as number) ?? 30,
        ...(input.search ? { search: input.search } : {}),
        ...(input.sort_by ? { sortBy: input.sort_by } : {}),
        ...(input.sort_order ? { sortOrder: input.sort_order } : {}),
      });
      const items = (res?.items ?? []).map((t) => ({
        address: t.address,
        name: t.name,
        ticker: t.ticker,
        fdv_eth: t.fdvEth,
        volume_24h_eth: t.volume24hEth,
        holder_count: t.holderCount,
        graduated: t.graduated,
        progress: t.progress,
        pool_eth: t.poolEth,
        boosted: t.boosted,
        created_at: t.createdAt,
      }));
      return { items, next_cursor: res?.nextCursor ?? null, count: items.length };
    },
  };

  const tokenState: ToolDef = {
    name: "loot_token_state",
    description:
      "One token's live on-chain state: name, supply, pool, spot price from the pool itself, FDV, and the game ledger state (zone, loot, pot). Chain reads only, no API needed.",
    inputSchema: { token: addressInput },
    handler: async (input) => {
      const token = assertAddress(input.token, "token");
      const [name, symbol, totalSupply, pool] = await Promise.all([
        tryRead(publicClient.readContract({ address: token, abi: ERC20_ABI, functionName: "name" })),
        tryRead(publicClient.readContract({ address: token, abi: ERC20_ABI, functionName: "symbol" })),
        publicClient.readContract({ address: token, abi: ERC20_ABI, functionName: "totalSupply" }),
        tryRead(publicClient.readContract({ address: token, abi: TOKEN_POOL_ABI, functionName: "pool" })),
      ]);
      if (!pool || pool === ZERO_ADDRESS) {
        throw new Error("token does not expose pool(); this address is not a LOOT token");
      }
      const [slot0, zone, totalLoot, potReceived, accWeiPerLoot, graduatedAt, registered] = await Promise.all([
        publicClient.readContract({ address: pool, abi: SLOT0_ABI, functionName: "slot0" }),
        publicClient.readContract({ address: book.ledger, abi: LEDGER_ABI, functionName: "zoneX100", args: [token] }),
        publicClient.readContract({ address: book.ledger, abi: LEDGER_ABI, functionName: "totalLoot", args: [token] }),
        publicClient.readContract({ address: book.ledger, abi: LEDGER_ABI, functionName: "potReceived", args: [token] }),
        publicClient.readContract({ address: book.ledger, abi: LEDGER_ABI, functionName: "accWeiPerLoot", args: [token] }),
        publicClient.readContract({ address: book.ledger, abi: LEDGER_ABI, functionName: "graduatedAt", args: [token] }),
        publicClient.readContract({ address: book.ledger, abi: LEDGER_ABI, functionName: "isRegistered", args: [token] }),
      ]);
      // v4 pools are native ETH and ALWAYS ETH = currency0 / token = currency1
      // (apps/web tradeTx.ts, derived from LootHookV4's initialize check), so
      // price in wei per whole token is 1e18 * 2^192 / sqrtPriceX96^2.
      const spot = slot0[0] as bigint;
      const priceWeiPerToken = spot > 0n ? (parseEther("1") * Q192) / (spot * spot) : 0n;
      const fdvWei = ((totalSupply as bigint) * priceWeiPerToken) / parseEther("1");
      return {
        token,
        name,
        symbol,
        pool,
        total_supply_wei: (totalSupply as bigint).toString(),
        sqrt_price_x96: spot.toString(),
        price_wei_per_token: priceWeiPerToken.toString(),
        price_eth_per_token: formatEther(priceWeiPerToken),
        fdv_wei: fdvWei.toString(),
        fdv_eth: formatEther(fdvWei),
        game: {
          registered,
          zone_x100: (zone as bigint).toString(),
          graduated: (graduatedAt as bigint) > 0n,
          graduated_at: (graduatedAt as bigint).toString(),
          total_loot: (totalLoot as bigint).toString(),
          pot_received_wei: (potReceived as bigint).toString(),
          acc_wei_per_loot: (accWeiPerLoot as bigint).toString(),
        },
      };
    },
  };

  const quote: ToolDef = {
    name: "loot_quote",
    description:
      "Execution-time quote from the real router via eth_call: exact tick math, fees, and caps for the calling wallet. side buy takes amount_eth, side sell takes amount_tokens. A revert here means the trade would fail and the reason is reported.",
    inputSchema: {
      token: addressInput,
      side: z.enum(["buy", "sell"]),
      amount_eth: z.string().optional(),
      amount_tokens: z.string().optional(),
      from: addressInput.optional(),
    },
    handler: async (input) => {
      const token = assertAddress(input.token, "token");
      const from = input.from ? assertAddress(input.from, "from") : (ctx.account?.address ?? ZERO_ADDRESS);
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 300);
      try {
        if (input.side === "buy") {
          if (!input.amount_eth) throw new Error("side buy needs amount_eth (decimal ETH, e.g. \"0.05\")");
          const value = parseEther(String(input.amount_eth));
          const res = await publicClient.call({
            account: from,
            to: book.router,
            data: encodeFunctionData({ abi: ROUTER_ABI, functionName: "buy", args: [token, 0n, deadline] }),
            value,
          });
          if (!res.data) throw new Error("router returned no data");
          const [tokensOut, ethRefunded] = decodeFunctionResult({ abi: ROUTER_ABI, functionName: "buy", data: res.data }) as readonly [bigint, bigint];
          return {
            side: "buy",
            token,
            from,
            eth_in_wei: value.toString(),
            tokens_out_wei: tokensOut.toString(),
            eth_refunded_wei: ethRefunded.toString(),
            note: "quote is the router's own eth_call answer for this wallet, fees and caps included",
          };
        }
        if (!input.amount_tokens) throw new Error("side sell needs amount_tokens (decimal tokens, e.g. \"1000\")");
        const tokensIn = parseEther(String(input.amount_tokens));
        const res = await publicClient.call({
          account: from,
          to: book.router,
          data: encodeFunctionData({ abi: ROUTER_ABI, functionName: "sell", args: [token, tokensIn, 0n, deadline] }),
        });
        if (!res.data) throw new Error("router returned no data");
        const ethOut = decodeFunctionResult({ abi: ROUTER_ABI, functionName: "sell", data: res.data }) as bigint;
        return {
          side: "sell",
          token,
          from,
          tokens_in_wei: tokensIn.toString(),
          eth_out_wei: ethOut.toString(),
          note: "sell quotes need the wallet's router allowance to simulate; approve first if this reverts on allowance",
        };
      } catch (e) {
        throw new Error(`quote failed: ${shortError(e)}`);
      }
    },
  };

  const walletStatus: ToolDef = {
    name: "loot_wallet_status",
    description:
      "A wallet's ETH balance, universal keys, welcome state, and (with token) its full game position: token balance, unopened boxes, loot, pending pot share, player record, and which key families are claimable right now. Chain reads only.",
    inputSchema: {
      wallet: addressInput.optional(),
      token: addressInput.optional(),
    },
    handler: async (input) => {
      const wallet = input.wallet
        ? assertAddress(input.wallet, "wallet")
        : ctx.account?.address ??
          (() => {
            throw new Error("provide wallet, or set LOOT_AGENT_PRIVATE_KEY so the agent wallet is the default");
          })();
      const nowSec = BigInt(Math.floor(ctx.now() / 1000));
      const [balance, universalKeys, welcomed, lastUni] = await Promise.all([
        publicClient.getBalance({ address: wallet }),
        publicClient.readContract({ address: book.ledger, abi: LEDGER_ABI, functionName: "keysOf", args: [ZERO_ADDRESS, wallet] }),
        tryRead(publicClient.readContract({ address: book.rails, abi: RAILS_ABI, functionName: "welcomed", args: [wallet] })),
        publicClient.readContract({ address: book.ledger, abi: LEDGER_ABI, functionName: "lastUniversalDrip", args: [wallet] }) as Promise<bigint | number>,
      ]);
      const keys = universalKeys as readonly [bigint, bigint, bigint, bigint];

      // both drips and the streak are exact clock math (tools/streak.ts):
      // a banked drip must read as a countdown, never as a broken position
      const uni = universalDripStatus(lastUni, nowSec);
      const claimSims: Array<Promise<{ family: string; claimable: boolean; reason?: string }>> = [
        Promise.resolve(
          uni.claimable
            ? { family: "universal_drip", claimable: true, ...(uni.pays === 0 ? { reason: "first claim arms the 12h clock and grants nothing; later claims pay" } : {}) }
            : { family: "universal_drip", claimable: false, reason: uni.reason },
        ),
      ];

      let tokenPosition: Record<string, unknown> | null = null;
      if (input.token) {
        const token = assertAddress(input.token, "token");
        const [balanceOf, tokenKeys, boxes, loot, pending, player] = await Promise.all([
          publicClient.readContract({ address: token, abi: ERC20_ABI, functionName: "balanceOf", args: [wallet] }),
          publicClient.readContract({ address: book.ledger, abi: LEDGER_ABI, functionName: "keysOf", args: [token, wallet] }),
          publicClient.readContract({ address: book.ledger, abi: LEDGER_ABI, functionName: "unopenedBoxesOf", args: [token, wallet] }),
          publicClient.readContract({ address: book.ledger, abi: LEDGER_ABI, functionName: "lootOf", args: [token, wallet] }),
          publicClient.readContract({ address: book.ledger, abi: LEDGER_ABI, functionName: "pendingWeth", args: [token, wallet] }),
          publicClient.readContract({ address: book.ledger, abi: LEDGER_ABI, functionName: "playerOf", args: [token, wallet] }),
        ]);
        const tk = tokenKeys as readonly [bigint, bigint, bigint, bigint];
        const p = player as Record<string, unknown>;
        tokenPosition = {
          token,
          balance_wei: (balanceOf as bigint).toString(),
          keys: { common: tk[0].toString(), rare: tk[1].toString(), epic: tk[2].toString(), legendary: tk[3].toString() },
          unopened_boxes: (boxes as bigint).toString(),
          ...((boxes as bigint) === 0n
            ? { boxes_note: "boxes accrue from buying and holding through zone moves, not from time alone" }
            : {}),
          loot: (loot as bigint).toString(),
          pending_weth_wei: (pending as bigint).toString(),
          player: {
            qualifying: p.qualifying,
            zone_x100: String(p.zoneX100),
            accrual_start: String(p.accrualStart),
            qualifying_since: String(p.qualifyingSince),
            streak_rungs: String(p.streakRungs),
            grad_claimed: p.gradClaimed,
            knife_claimed: p.knifeClaimed,
          },
        };
        // streak eligibility is computed off-chain (tools/streak.ts): the
        // deployed claim succeeds silently with zero grants when no rung is
        // due, so an eth_call sim would report claimable on a zero-pay claim
        const st = streakStatus(p as unknown as StreakPlayer, BigInt(Math.floor(ctx.now() / 1000)));
        claimSims.push(
          Promise.resolve(
            st.claimable
              ? { family: "streak", claimable: true, reason: `rungs due: ${st.due.join(", ")}` }
              : { family: "streak", claimable: false, reason: st.reason },
          ),
        );
        const drip = tokenDripStatus(p as unknown as StreakPlayer, nowSec);
        claimSims.push(
          Promise.resolve(
            drip.claimable
              ? { family: "token_drip", claimable: true, reason: `pays ${drip.pays} common key${drip.pays === 1 ? "" : "s"}` }
              : { family: "token_drip", claimable: false, reason: drip.reason },
          ),
        );
        for (const [family, fn] of [
          ["graduation", "claimGraduationKey"],
          ["knife", "claimKnifeKey"],
          ["referral", "claimReferralKeys"],
        ] as const) {
          claimSims.push(
            simulateClaim(ctx, wallet, family, encodeFunctionData({ abi: LEDGER_ABI, functionName: fn, args: [token] })),
          );
        }
      }

      const families = await Promise.all(claimSims);
      return {
        wallet,
        eth_balance_wei: balance.toString(),
        eth_balance: formatEther(balance),
        keys_universal: {
          common: keys[0].toString(),
          rare: keys[1].toString(),
          epic: keys[2].toString(),
          legendary: keys[3].toString(),
        },
        welcomed,
        token_position: tokenPosition,
        claimable_key_families: families,
      };
    },
  };

  const standings: ToolDef = {
    name: "loot_standings",
    description:
      "Season clock and the live daily prize board from the public tRPC lanes. Pass wallet for that wallet's season rank and daily standing. Pass day (YYYY-MM-DD) for a past day's final board. Needs LOOT_API_URL.",
    inputSchema: {
      day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      wallet: addressInput.optional(),
    },
    handler: async (input) => {
      const api = requireApi(ctx, "loot_standings");
      const [season, daily] = await Promise.all([
        api.query("v3.season"),
        api.query("v3.dailyStandings", input.day ? { day: input.day } : undefined),
      ]);
      let walletLanes: Record<string, unknown> | undefined;
      if (input.wallet) {
        const wallet = assertAddress(input.wallet, "wallet");
        const [seasonWallet, dailyWallet] = await Promise.all([
          api.query("v3.seasonWallet", { wallet }),
          api.query("v3.dailyWallet", { wallet }),
        ]);
        walletLanes = { season: seasonWallet, daily: dailyWallet };
      }
      return { season, daily, wallet: walletLanes };
    },
  };

  return [status, listTokens, tokenState, quote, walletStatus, standings];
}
