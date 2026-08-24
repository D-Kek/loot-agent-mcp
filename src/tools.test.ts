import { describe, expect, it } from "vitest";
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { encodeFunctionResult, parseEther, toFunctionSelector } from "viem";
import { ERC20_ABI, LEDGER_ABI, RAILS_ABI, ROUTER_ABI, SLOT0_ABI, TOKEN_POOL_ABI } from "./abi";
import { loadConfig } from "./config";
import { createToolContext } from "./context";
import { buildTools } from "./tools/registry";
import { mockFetch, mockRpc } from "./test-helpers";

const KEY = `0x${"11".repeat(32)}` as const;
const TOKEN = "0x1111111111111111111111111111111111111111";
const POOL = "0x3333333333333333333333333333333333333333";
const WALLET = "0x4444444444444444444444444444444444444444";
const Q96 = 1n << 96n;

const sel = (sig: string) => toFunctionSelector(sig);

function ctxWith(opts: { rpc?: Parameters<typeof mockRpc>[0]; api?: boolean; key?: boolean; fetchRoutes?: Parameters<typeof mockFetch>[0] }) {
  const rpc = mockRpc(opts.rpc ?? {});
  const fetched = mockFetch(opts.fetchRoutes ?? []);
  const config = loadConfig({
    LOOT_CHAIN_ID: "46630",
    LOOT_RPC: "http://mock.invalid",
    ...(opts.key ? { LOOT_AGENT_PRIVATE_KEY: KEY } : {}),
    ...(opts.api ? { LOOT_API_URL: "http://mock-api.invalid" } : {}),
  });
  const ctx = createToolContext(config, { transport: rpc.transport, fetchFn: fetched.fetchFn });
  return { ctx, rpc, fetched };
}

const toolOf = (ctx: any, name: string) => {
  const t = buildTools(ctx).find((x: any) => x.name === name);
  if (!t) throw new Error(`tool ${name} not registered`);
  return t;
};

describe("tool registry", () => {
  it("registers exactly the stage-1 + stage-2 + stage-3 tool set, snake_case, plain-voice descriptions", () => {
    const { ctx } = ctxWith({});
    const tools = buildTools(ctx);
    expect(tools.length).toBeGreaterThan(0); // zero-measurement guard
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        "loot_buy",
        "loot_claim_keys",
        "loot_claim_loot",
        "loot_claim_rails",
        "loot_launch",
        "loot_list_tokens",
        "loot_open_box",
        "loot_quote",
        "loot_sell",
        "loot_settle_opens",
        "loot_standings",
        "loot_status",
        "loot_token_state",
        "loot_wallet_status",
      ].sort(),
    );
    for (const t of tools) {
      expect(t.name).toMatch(/^loot_[a-z0-9_]+$/);
      expect(t.description.length).toBeGreaterThan(10);
      // copy law: no em dash, no en dash, anywhere a user/agent reads
      expect(t.description).not.toMatch(/[–—]/);
      expect(t.inputSchema).toBeTypeOf("object");
    }
  });

  it("copy law binds on ERROR strings too: no em or en dash outside comments in any source file", () => {
    // Comments are exempt (docs/COPY-LAW.md); everything else in a source
    // file is potentially agent-visible (thrown messages, tool output). Strip
    // comments, then scan what remains. This is deliberately a whole-file
    // scan, not a string-literal parse: a dash that survives comment
    // stripping has no legitimate home in this package.
    const files = globSync("**/*.ts", {
      cwd: join(__dirname),
      exclude: (f: string) => f.endsWith(".test.ts"),
    });
    expect(files.length).toBeGreaterThan(10); // zero-measurement guard
    const offenders: string[] = [];
    for (const f of files) {
      const src = readFileSync(join(__dirname, f), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "") // block comments
        .replace(/^\s*\/\/.*$/gm, "") // whole-line comments
        .replace(/\s\/\/[^"'`\n]*$/gm, ""); // trailing comments without quotes
      const lines = src.split("\n");
      for (let i = 0; i < lines.length; i++) {
        if (/[–—]/.test(lines[i]!)) offenders.push(`${f}:${i + 1}`);
      }
    }
    expect(offenders, `em or en dash outside a comment in: ${offenders.join(", ")}`).toEqual([]);
  });
});

describe("loot_status", () => {
  it("read-only mode reports itself honestly with the chain check", async () => {
    const { ctx } = ctxWith({});
    const s = (await toolOf(ctx, "loot_status").handler({})) as any;
    expect(s.mode).toBe("read-only");
    expect(s.wallet).toBeNull();
    expect(s.chain_id).toBe(46630);
    expect(s.chain_check.ok).toBe(true);
    expect(s.chain_check.observed).toBe(46630);
    expect(s.api.configured).toBe(false);
    expect(s.addresses.router).toMatch(/^0x[0-9a-fA-F]{40}$/);
  });

  it("armed mode reports the wallet and API reachability", async () => {
    const { ctx } = ctxWith({ key: true, api: true, fetchRoutes: [{ match: "/health", payload: { ok: true } }] });
    const s = (await toolOf(ctx, "loot_status").handler({})) as any;
    expect(s.mode).toBe("armed");
    expect(s.wallet).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(s.eth_balance_wei).toBe("1000000000000000000");
    expect(s.api.configured).toBe(true);
    expect(s.api.reachable).toBe(true);
  });
});

describe("loot_token_state (pure chain reads)", () => {
  it("reads name/supply/pool/spot/ledger state and derives the price from the v4 spot", async () => {
    const supply = parseEther("1000000000");
    const dispatch: Record<string, string> = {};
    const put = (s: string, out: string) => (dispatch[s] = out);
    put(sel("name()"), encodeFunctionResult({ abi: ERC20_ABI, functionName: "name", result: "Probe" }));
    put(sel("symbol()"), encodeFunctionResult({ abi: ERC20_ABI, functionName: "symbol", result: "PRB" }));
    put(sel("totalSupply()"), encodeFunctionResult({ abi: ERC20_ABI, functionName: "totalSupply", result: supply }));
    put(sel("pool()"), encodeFunctionResult({ abi: TOKEN_POOL_ABI, functionName: "pool", result: POOL }));
    put(
      sel("slot0()"),
      encodeFunctionResult({ abi: SLOT0_ABI, functionName: "slot0", result: [Q96, 0, 0, 0, 0, 0, true] }),
    );
    put(sel("zoneX100(address)"), encodeFunctionResult({ abi: LEDGER_ABI, functionName: "zoneX100", result: 300n }));
    put(sel("totalLoot(address)"), encodeFunctionResult({ abi: LEDGER_ABI, functionName: "totalLoot", result: 1234n }));
    put(
      sel("potReceived(address)"),
      encodeFunctionResult({ abi: LEDGER_ABI, functionName: "potReceived", result: parseEther("5") }),
    );
    put(
      sel("accWeiPerLoot(address)"),
      encodeFunctionResult({ abi: LEDGER_ABI, functionName: "accWeiPerLoot", result: 0n }),
    );
    put(sel("graduatedAt(address)"), encodeFunctionResult({ abi: LEDGER_ABI, functionName: "graduatedAt", result: 0n }));
    put(
      sel("isRegistered(address)"),
      encodeFunctionResult({ abi: LEDGER_ABI, functionName: "isRegistered", result: true }),
    );
    const { ctx } = ctxWith({ rpc: { call: (tx) => {
      const out = dispatch[String(tx.data).slice(0, 10)];
      if (out === undefined) throw new Error(`unmocked selector ${String(tx.data).slice(0, 10)}`);
      return out;
    } } });

    const st = (await toolOf(ctx, "loot_token_state").handler({ token: TOKEN })) as any;
    expect(st.name).toBe("Probe");
    expect(st.symbol).toBe("PRB");
    expect(st.pool.toLowerCase()).toBe(POOL.toLowerCase());
    // spot = 2^96 means 1 token-wei buys 1 wei: price is exactly 1 ETH per token
    expect(st.price_wei_per_token).toBe(parseEther("1").toString());
    expect(st.total_supply_wei).toBe(supply.toString());
    expect(st.game.zone_x100).toBe("300");
    expect(st.game.total_loot).toBe("1234");
    expect(st.game.registered).toBe(true);
    expect(st.game.graduated).toBe(false);
  });
});

describe("loot_quote", () => {
  it("buy quote returns the router's own eth_call answer", async () => {
    const { ctx } = ctxWith({ rpc: { call: (tx) => {
      const s = String(tx.data).slice(0, 10);
      if (s === sel("buy(address,uint256,uint256)"))
        return encodeFunctionResult({ abi: ROUTER_ABI, functionName: "buy", result: [12345n, 67n] });
      throw new Error(`unmocked ${s}`);
    } } });
    const q = (await toolOf(ctx, "loot_quote").handler({ token: TOKEN, side: "buy", amount_eth: "0.5" })) as any;
    expect(q.tokens_out_wei).toBe("12345");
    expect(q.eth_refunded_wei).toBe("67");
    expect(q.eth_in_wei).toBe(parseEther("0.5").toString());
  });

  it("sell quote returns ethOut", async () => {
    const { ctx } = ctxWith({ rpc: { call: (tx) => {
      const s = String(tx.data).slice(0, 10);
      if (s === sel("sell(address,uint256,uint256,uint256)"))
        return encodeFunctionResult({ abi: ROUTER_ABI, functionName: "sell", result: 999n });
      throw new Error(`unmocked ${s}`);
    } } });
    const q = (await toolOf(ctx, "loot_quote").handler({ token: TOKEN, side: "sell", amount_tokens: "10" })) as any;
    expect(q.eth_out_wei).toBe("999");
    expect(q.tokens_in_wei).toBe(parseEther("10").toString());
  });
});

describe("loot_wallet_status", () => {
  it("reports balances, keys, game position and per-family claimability from chain reads", async () => {
    const player = {
      unopenedBoxes: 7n,
      accrualStart: 1000n,
      zoneX100: 300n,
      qualifying: true,
      lastOutgoingAt: 0n,
      qualifyingSince: 1000n,
      // banked 1h ago: token drip must read as a countdown, not claimable
      lastDrip4h: BigInt(Math.floor(Date.now() / 1000) - 3600),
      rareBuyDay: 0n,
      deepBuyAt: 0n,
      streakRungs: 0n,
      gradClaimed: false,
      knifeClaimed: false,
      minnowIn: false,
      dropIndex: 1n,
      minnowIndex: 0n,
    };
    const { ctx } = ctxWith({ rpc: { call: (tx) => {
      const s = String(tx.data).slice(0, 10);
      if (s === sel("keysOf(address,address)"))
        return encodeFunctionResult({ abi: LEDGER_ABI, functionName: "keysOf", result: [1n, 2n, 3n, 4n] });
      if (s === sel("balanceOf(address)"))
        return encodeFunctionResult({ abi: ERC20_ABI, functionName: "balanceOf", result: parseEther("42") });
      if (s === sel("unopenedBoxesOf(address,address)"))
        return encodeFunctionResult({ abi: LEDGER_ABI, functionName: "unopenedBoxesOf", result: 7n });
      if (s === sel("lootOf(address,address)"))
        return encodeFunctionResult({ abi: LEDGER_ABI, functionName: "lootOf", result: 100n });
      if (s === sel("pendingWeth(address,address)"))
        return encodeFunctionResult({ abi: LEDGER_ABI, functionName: "pendingWeth", result: 55n });
      if (s === sel("playerOf(address,address)"))
        return encodeFunctionResult({ abi: LEDGER_ABI, functionName: "playerOf", result: player });
      if (s === sel("welcomed(address)"))
        return encodeFunctionResult({ abi: RAILS_ABI, functionName: "welcomed", result: true });
      if (s === sel("claimStreakKeys(address)")) return "0x";
      if (s === sel("claimUniversalDrip()")) return "0x";
      if (s === sel("lastUniversalDrip(address)"))
        return encodeFunctionResult({ abi: LEDGER_ABI, functionName: "lastUniversalDrip", result: 1000 });
      if (s === sel("claimTokenDrip(address)")) throw new Error("execution reverted: DripNotReady");
      if (s === sel("claimGraduationKey(address)")) throw new Error("execution reverted: NotGraduated");
      if (s === sel("claimKnifeKey(address)")) throw new Error("execution reverted: NoKnife");
      if (s === sel("claimReferralKeys(address)")) throw new Error("execution reverted: NothingToClaim");
      throw new Error(`unmocked ${s}`);
    } } });

    const w = (await toolOf(ctx, "loot_wallet_status").handler({ wallet: WALLET, token: TOKEN })) as any;
    expect(w.wallet.toLowerCase()).toBe(WALLET.toLowerCase());
    expect(w.eth_balance_wei).toBe("1000000000000000000");
    expect(w.keys_universal).toEqual({ common: "1", rare: "2", epic: "3", legendary: "4" });
    expect(w.token_position.balance_wei).toBe(parseEther("42").toString());
    expect(w.token_position.unopened_boxes).toBe("7");
    expect(w.token_position.loot).toBe("100");
    expect(w.token_position.pending_weth_wei).toBe("55");
    expect(w.token_position.player.qualifying).toBe(true);
    expect(w.welcomed).toBe(true);

    const families = w.claimable_key_families as Array<{ family: string; claimable: boolean }>;
    expect(families.length).toBeGreaterThan(0); // zero-measurement guard
    const byName = Object.fromEntries(families.map((f) => [f.family, f]));
    expect(byName.streak.claimable).toBe(true);
    expect(byName.universal_drip.claimable).toBe(true); // ancient stamp: 12h clock long overdue
    expect(byName.token_drip.claimable).toBe(false);
    expect((byName.token_drip as any).reason).toMatch(/banked.*pays in about/);
    expect(byName.graduation.claimable).toBe(false);
  });

  it("read-only with no wallet argument is an honest error, not a crash", async () => {
    const { ctx } = ctxWith({});
    await expect(toolOf(ctx, "loot_wallet_status").handler({})).rejects.toThrow(/wallet/i);
  });
});

describe("API-backed tools", () => {
  it("loot_list_tokens maps the token.list wire rows", async () => {
    const rows = [
      { address: "0xaaa1", name: "Alpha", ticker: "ALPHA", fdvEth: 1.5, volume24hEth: 2, holderCount: 3, graduated: false, createdAt: "2026-01-01T00:00:00.000Z", poolEth: 0.5, progress: 0.1, boosted: false, imageUrl: "" },
      { address: "0xbbb2", name: "Beta", ticker: "BETA", fdvEth: 9, volume24hEth: 1, holderCount: 8, graduated: true, createdAt: "2026-01-02T00:00:00.000Z", poolEth: 4.663, progress: 1, boosted: true, imageUrl: "" },
    ];
    const { ctx, fetched } = ctxWith({
      api: true,
      fetchRoutes: [{ match: "token.list", payload: { items: rows, nextCursor: null } }],
    });
    const out = (await toolOf(ctx, "loot_list_tokens").handler({ filter: "new", limit: 10 })) as any;
    expect(out.items.length).toBe(2); // zero-measurement guard: mocked 2, got 2
    expect(out.items[0].ticker).toBe("ALPHA");
    expect(out.items[1].graduated).toBe(true);
    expect(fetched.seen.length).toBeGreaterThan(0);
    expect(fetched.seen[0]).toContain("/trpc/token.list?input=");
    const input = JSON.parse(decodeURIComponent(fetched.seen[0]!.split("input=")[1]!));
    expect(input.json.filter).toBe("new");
    expect(input.json.limit).toBe(10);
  });

  it("loot_list_tokens without LOOT_API_URL is an honest configuration error", async () => {
    const { ctx } = ctxWith({});
    await expect(toolOf(ctx, "loot_list_tokens").handler({})).rejects.toThrow(/LOOT_API_URL/);
  });

  it("loot_standings serves season + daily, and the wallet lane when asked", async () => {
    const { ctx, fetched } = ctxWith({
      api: true,
      fetchRoutes: [
        { match: "v3.seasonWallet", payload: { rank: "Bronze" } },
        { match: "v3.dailyWallet", payload: { rank: 5 } },
        { match: "v3.dailyStandings", payload: { entries: [{ rank: 1 }], dayKey: 20000 } },
        { match: "v3.season", payload: { index: 1 } },
      ],
    });
    const out = (await toolOf(ctx, "loot_standings").handler({ wallet: WALLET })) as any;
    expect(out.season.index).toBe(1);
    expect(out.daily.entries.length).toBeGreaterThan(0);
    expect(out.wallet.season.rank).toBe("Bronze");
    expect(out.wallet.daily.rank).toBe(5);
    expect(fetched.seen.length).toBe(4);
  });
});
