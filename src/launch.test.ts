/**
 * loot_launch + agent-session suite (W2 stage 3).
 *
 * Mock API speaks the REAL wire: the challenge message is built in the exact
 * W1 format (the shared challenge-fixture.ts, pinned byte-for-byte against
 * apps/api/src/agent-session.ts by server-parity.test.ts) and agentVerify runs
 * REAL signature recovery (viem verifyMessage) against the issued message, so
 * a client that signs anything but the server's exact string fails here the
 * same way it would in production. Mock chain echoes receipt events from the
 * decoded raw tx bytes, so every asserted amount comes from the wire, never
 * from the implementation's own bookkeeping.
 *
 * Tx shapes under test are the FactoryV31 ceremony re-derived from
 * apps/web/src/lib/v3/launch-real.ts + apps/api/src/v3/launch-signer.ts +
 * packages/contracts/src/v3/FactoryV31.sol (submit / launch / cancel).
 */
import { describe, expect, it } from "vitest";
import {
  decodeFunctionData,
  encodeFunctionResult,
  getAbiItem,
  parseEther,
  parseTransaction,
  toFunctionSelector,
  verifyMessage,
  type Abi,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { FACTORY_LAUNCH_ABI, GATE_QUOTE_ABI } from "./abi";
import { buildAddressBook, loadManifest } from "./addresses";
import { CHALLENGE_SHAPE, challengeMessage } from "./challenge-fixture";
import { loadConfig } from "./config";
import { createToolContext, type ToolContext } from "./context";
import { LAUNCH_CANCEL_GAS, LAUNCH_EXECUTE_GAS, LAUNCH_SUBMIT_GAS } from "./gas";
import { buildTools } from "./tools/registry";
import { evLog, mockRpc } from "./test-helpers";

const KEY = `0x${"11".repeat(32)}` as const;
const AGENT = privateKeyToAccount(KEY).address;
const BOOK = buildAddressBook(loadManifest(46630), 46630);

const ESCROW = 10_000_000_000_000_000n; // LootConstantsV3.LAUNCH_ESCROW (0.01)
const CANCEL_REFUND = 9_000_000_000_000_000n; // 0.009 back on cancel
const MH = `0x${"aa".repeat(32)}` as const;
const SALT = `0x${"bb".repeat(32)}` as const;
const PREDICTED = "0x5555555555555555555555555555555555551007";
const ROOT = `0x${"77".repeat(20)}`;
const POOL_ID = `0x${"cd".repeat(32)}` as const;
const ZERO = `0x${"00".repeat(20)}`;
const TICKET_SUBMITTER = `0x${"44".repeat(20)}`;

const META = {
  tokenURI: "ipfs://meta1007",
  logoURI: "ipfs://logo1007",
  description: "probe token",
  website: "",
  telegram: "",
  twitter: "",
};

// ---- selectors derived from the SAME vendored ABI the implementation encodes with ----
const selOf = (name: string) =>
  toFunctionSelector(getAbiItem({ abi: FACTORY_LAUNCH_ABI, name } as never) as never);
const SEL_SUBMIT = selOf("submit");
const SEL_LAUNCH = selOf("launch");
const SEL_CANCEL = selOf("cancel");
const SEL_QUOTE = toFunctionSelector(getAbiItem({ abi: GATE_QUOTE_ABI, name: "quoteBuyout" } as never) as never);

// ---- mock loot API (agent lane + launch lane) ----
// The W1 challenge format comes from the shared fixture (challenge-fixture.ts),
// which server-parity.test.ts pins byte-for-byte against the real server module.

interface LaunchApiOpts {
  chainId?: number;
  factory?: string;
  gate?: string;
  matched?: null | { root: string; buyoutWei: string };
  ticketDeadlineSec?: number;
  /** HTTP status to serve for v3.launchTicket instead of a payload. */
  ticketStatus?: number;
  /** Session TTL the mock reports; default 60 min. */
  sessionExpiresInMs?: number;
  /** Serve ONE 401 for the first issued token, then require a fresh one. */
  revokeFirstToken?: boolean;
  /** Clock the mock stamps expiresAt from (shared with ctx.now in tests). */
  now?: () => number;
}

function launchApi(opts: LaunchApiOpts = {}) {
  const chainId = opts.chainId ?? 46630;
  const factory = opts.factory ?? BOOK.factory;
  const gate = opts.gate ?? BOOK.gate;
  const issued = new Map<string, string>(); // message -> wallet
  const valid = new Set<string>();
  let tokenN = 0;
  let revoked = false;
  const counts = { challenge: 0, verify: 0, pin: 0, ticket: 0, executed: 0, cancelled: 0 };
  const requests: Array<{ path: string; body: Record<string, unknown>; token: string | undefined }> = [];

  const fetchFn = (async (url: string | URL, init?: { body?: unknown; headers?: Record<string, string> }) => {
    const u = String(url);
    const reply = (payload: unknown, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () =>
        status < 300 ? { result: { data: { json: payload } } } : { error: { json: { message: `mock HTTP ${status}` } } },
      text: async () => "",
    });
    if (u.endsWith("/health")) return reply({ ok: true });
    const path = u.split("/trpc/")[1]?.split("?")[0] ?? "";
    const body = (init?.body ? JSON.parse(String(init.body)).json : {}) as Record<string, unknown>;
    const token = init?.headers?.["x-loot-agent-session"];
    requests.push({ path, body, token });

    if (path === "v3.agentChallenge") {
      counts.challenge += 1;
      const wallet = String(body.wallet).toLowerCase();
      const now = (opts.now ?? Date.now)();
      const message = challengeMessage(wallet, chainId, `nonce${counts.challenge}`, now, now + 300_000);
      issued.set(message, wallet);
      return reply({ message, expiresAt: now + 300_000 });
    }
    if (path === "v3.agentVerify") {
      counts.verify += 1;
      const wallet = issued.get(String(body.message));
      if (!wallet) return reply(null, 401);
      const ok = await verifyMessage({
        address: wallet as `0x${string}`,
        message: String(body.message),
        signature: body.signature as `0x${string}`,
      });
      if (!ok) return reply(null, 401);
      tokenN += 1;
      const t = `tok-${tokenN}`;
      valid.add(t);
      return reply({ token: t, wallet, expiresAt: (opts.now ?? Date.now)() + (opts.sessionExpiresInMs ?? 3_600_000) });
    }

    // every remaining lane is walletProcedure: the agent session header gates it
    if (opts.revokeFirstToken && !revoked && token === "tok-1") {
      revoked = true;
      valid.delete("tok-1");
      return reply(null, 401);
    }
    if (!token || !valid.has(token)) return reply(null, 401);

    if (path === "v3.launchPinAssets") {
      counts.pin += 1;
      return reply({
        chainId,
        factory,
        gate,
        escrowWei: ESCROW.toString(),
        cancelRefundWei: CANCEL_REFUND.toString(),
        devBuyCapWei: "23000000000000000",
        meta: META,
        metadataHash: MH,
        logoHttp: "https://img.example/logo",
        bannerUri: null,
      });
    }
    if (path === "v3.launchTicket") {
      counts.ticket += 1;
      if (opts.ticketStatus) return reply(null, opts.ticketStatus);
      const deadline = opts.ticketDeadlineSec ?? Math.floor((opts.now ?? Date.now)() / 1000) + 300;
      return reply({
        quoteId: "q-1",
        chainId,
        factory,
        gate,
        escrowWei: ESCROW.toString(),
        cancelRefundWei: CANCEL_REFUND.toString(),
        devBuyCapWei: "23000000000000000",
        meta: META,
        metadataHash: MH,
        logoHttp: "https://img.example/logo",
        salt: SALT,
        predictedToken: PREDICTED,
        ticket: {
          submitter: TICKET_SUBMITTER,
          token: PREDICTED,
          nameHash: `0x${"12".repeat(32)}`,
          tickerHash: `0x${"34".repeat(32)}`,
          matchedRoot: opts.matched ? opts.matched.root : ZERO,
          metadataHash: MH,
          deadline: String(deadline),
          nonce: "777",
        },
        signature: `0x${"ab".repeat(65)}`,
        matched: opts.matched
          ? {
              root: opts.matched.root,
              name: "Root Token",
              symbol: "$ROOT",
              protectionRemainingSec: 3600,
              poolLiquidityEth: 1,
              buyoutWei: opts.matched.buyoutWei,
              buyoutEth: Number(opts.matched.buyoutWei) / 1e18,
            }
          : null,
      });
    }
    if (path === "v3.launchExecuted") {
      counts.executed += 1;
      return reply({ token: PREDICTED, pool: ZERO, choice: "clean", tributeRoot: null, buyoutPaidWei: "0" });
    }
    if (path === "v3.launchCancelled") {
      counts.cancelled += 1;
      return reply({ refundedWei: CANCEL_REFUND.toString() });
    }
    throw new Error(`unmocked api path ${path}`);
  }) as unknown as typeof fetch;

  return { fetchFn, counts, requests };
}

// ---- mock chain: echo receipt events from the decoded raw tx bytes ----

interface LaunchRpcOpts {
  chainIdHex?: string;
  quoteWei?: bigint;
  code?: string;
  revertLaunch?: boolean;
  revertCancel?: boolean;
  revertSubmit?: boolean;
  matchedRoot?: string;
  /** Selector-keyed receipt absence: true = "not mined yet" for this ask. */
  absent?: (sel: string, ask: number) => boolean;
}

const rawSel = (raw: string) => String(parseTransaction(raw as `0x${string}`).data ?? "").slice(0, 10);

function launchRpc(o: LaunchRpcOpts = {}) {
  const selFromRaw = rawSel;
  return mockRpc({
    chainIdHex: o.chainIdHex,
    receiptAbsent: o.absent ? (_i, ask, raw) => o.absent!(selFromRaw(raw), ask) : undefined,
    getCode: o.code !== undefined ? () => o.code! : undefined,
    call: (tx) => {
      const s = String(tx.data).slice(0, 10);
      if (s === SEL_QUOTE) {
        return encodeFunctionResult({ abi: GATE_QUOTE_ABI, functionName: "quoteBuyout", result: o.quoteWei ?? 0n });
      }
      throw new Error(`unmocked eth_call selector ${s}`);
    },
    receiptStatus: (_i, raw) => {
      const s = selFromRaw(raw);
      if (o.revertSubmit && s === SEL_SUBMIT) return "0x0";
      if (o.revertLaunch && s === SEL_LAUNCH) return "0x0";
      if (o.revertCancel && s === SEL_CANCEL) return "0x0";
      return "0x1";
    },
    receiptLogs: (_i, raw) => {
      const data = parseTransaction(raw as `0x${string}`).data as `0x${string}`;
      const s = String(data).slice(0, 10);
      if (s === SEL_SUBMIT) {
        const dec = decodeFunctionData({ abi: FACTORY_LAUNCH_ABI, data });
        const [name, ticker, metadataHash, devBuyWei] = dec.args as readonly [string, string, `0x${string}`, bigint];
        return [
          evLog(
            FACTORY_LAUNCH_ABI as Abi,
            "Submitted",
            { id: 7n, submitter: AGENT, name, ticker, metadataHash, devBuyWei },
            BOOK.factory,
          ),
        ];
      }
      if (s === SEL_LAUNCH && !o.revertLaunch) {
        const dec = decodeFunctionData({ abi: FACTORY_LAUNCH_ABI, data });
        const choice = Number((dec.args as readonly unknown[])[7]);
        return [
          evLog(
            FACTORY_LAUNCH_ABI as Abi,
            "TokenLaunchedV4",
            {
              token: PREDICTED,
              poolId: POOL_ID,
              submitter: AGENT,
              choice,
              tributeRoot: choice === 0 ? ZERO : (o.matchedRoot ?? ROOT),
              buyoutPaidWei: choice === 2 ? (o.quoteWei ?? 0n) : 0n,
              devBuyEth: 0n,
            },
            BOOK.factory,
          ),
        ];
      }
      if (s === SEL_CANCEL && !o.revertCancel) {
        return [evLog(FACTORY_LAUNCH_ABI as Abi, "Cancelled", { id: 7n, refunded: CANCEL_REFUND }, BOOK.factory)];
      }
      return [];
    },
  });
}

// ---- harness ----

function launchCtx(o: {
  rpc?: ReturnType<typeof launchRpc>;
  api?: ReturnType<typeof launchApi> | null;
  key?: boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  receiptTimeoutMs?: number;
}) {
  const rpc = o.rpc ?? launchRpc();
  const api = o.api === undefined ? launchApi() : o.api;
  const config = loadConfig({
    LOOT_CHAIN_ID: "46630",
    LOOT_RPC: "http://mock.invalid",
    ...(o.key === false ? {} : { LOOT_AGENT_PRIVATE_KEY: KEY }),
    ...(api ? { LOOT_API_URL: "http://mock-api.invalid" } : {}),
  });
  const ctx: ToolContext = createToolContext(config, {
    transport: rpc.transport,
    ...(api ? { fetchFn: api.fetchFn } : {}),
    ...(o.now ? { now: o.now } : {}),
    ...(o.sleep ? { sleep: o.sleep } : {}),
    ...(o.receiptTimeoutMs !== undefined ? { receiptTimeoutMs: o.receiptTimeoutMs } : {}),
  });
  const tool = buildTools(ctx).find((t) => t.name === "loot_launch");
  if (!tool) throw new Error("loot_launch not registered");
  return { ctx, rpc, api, tool };
}

const DRAFT = { name: "Agent Probe", ticker: "AGP", description: "probe token" };
const clean = { ...DRAFT, policy: { mode: "clean_only" } };

function decodeRaw(raw: string) {
  const tx = parseTransaction(raw as `0x${string}`);
  return { tx, dec: decodeFunctionData({ abi: FACTORY_LAUNCH_ABI, data: tx.data as `0x${string}` }) };
}

// =========================================================================

describe("agent session", () => {
  it("challenge template matches the W1 message shape exactly", () => {
    const msg = challengeMessage(AGENT, 46630, "abc-123", Date.now(), Date.now() + 300_000);
    const m = CHALLENGE_SHAPE.exec(msg);
    expect(m).not.toBeNull();
    expect(m![1]).toBe(AGENT.toLowerCase());
    expect(m![2]).toBe("46630");
  });

  it("authenticates once and reuses the cached token across launches", async () => {
    const api = launchApi();
    const { api: a, tool, rpc } = launchCtx({ api });
    const r1 = (await tool.handler(clean)) as { status: string };
    const r2 = (await tool.handler(clean)) as { status: string };
    expect(r1.status).toBe("launched");
    expect(r2.status).toBe("launched");
    expect(a!.counts.challenge).toBe(1);
    expect(a!.counts.verify).toBe(1);
    const authed = a!.requests.filter((r) => !r.path.startsWith("v3.agent"));
    expect(authed.length).toBeGreaterThan(0); // zero-measurement guard
    for (const r of authed) expect(r.token).toBe("tok-1");
    expect(rpc.calls.filter((c) => c.method === "eth_estimateGas").length).toBe(0);
  });

  it("re-authenticates when the cached token expires between launches", async () => {
    // Shared offset clock: launch 1 runs on a fresh 60-min token; the clock
    // then jumps past its expiry, so launch 2 must re-auth exactly once.
    let offset = 0;
    const now = () => Date.now() + offset;
    const api = launchApi({ now });
    const { api: a, tool } = launchCtx({ api, now });
    const r1 = (await tool.handler(clean)) as { status: string };
    expect(r1.status).toBe("launched");
    expect(a!.counts.challenge).toBe(1);
    offset += 2 * 3_600_000;
    const r2 = (await tool.handler(clean)) as { status: string };
    expect(r2.status).toBe("launched");
    expect(a!.counts.challenge).toBe(2);
    expect(a!.counts.verify).toBe(2);
    // launch 1's authed calls all rode tok-1; launch 2's all rode tok-2
    const authed = a!.requests.filter((r) => !r.path.startsWith("v3.agent"));
    expect(authed.length).toBeGreaterThan(0); // zero-measurement guard
    const tokens = [...new Set(authed.map((r) => r.token))];
    expect(tokens).toEqual(["tok-1", "tok-2"]);
  });

  it("a 401 on an authed call re-authenticates once and retries transparently", async () => {
    const api = launchApi({ revokeFirstToken: true });
    const { api: a, tool } = launchCtx({ api });
    const r = (await tool.handler(clean)) as { status: string };
    expect(r.status).toBe("launched");
    expect(a!.counts.challenge).toBe(2);
    const lastPin = a!.requests.filter((r2) => r2.path === "v3.launchPinAssets").pop();
    expect(lastPin?.token).toBe("tok-2");
  });
});

describe("loot_launch preflight refusals (nothing sent, nothing escrowed)", () => {
  it("read-only mode refuses before any traffic", async () => {
    const api = launchApi();
    const { tool, rpc } = launchCtx({ api, key: false });
    await expect(tool.handler(clean)).rejects.toThrow(/LOOT_AGENT_PRIVATE_KEY/);
    expect(rpc.rawTxs.length).toBe(0);
    expect(api.counts.challenge).toBe(0);
  });

  it("missing LOOT_API_URL refuses honestly", async () => {
    const { tool, rpc } = launchCtx({ api: null });
    await expect(tool.handler(clean)).rejects.toThrow(/LOOT_API_URL/);
    expect(rpc.rawTxs.length).toBe(0);
  });

  it("wrong-chain RPC refuses before any api call or broadcast", async () => {
    const api = launchApi();
    const { tool, rpc } = launchCtx({ api, rpc: launchRpc({ chainIdHex: "0x1235" }) });
    await expect(tool.handler(clean)).rejects.toThrow(/chain id guard/);
    expect(rpc.rawTxs.length).toBe(0);
    expect(api.counts.challenge).toBe(0);
  });

  it("buyout policy without max_buyout_wei refuses before any traffic", async () => {
    const api = launchApi();
    const { tool, rpc } = launchCtx({ api });
    await expect(tool.handler({ ...DRAFT, policy: { mode: "buyout" } })).rejects.toThrow(/max_buyout_wei/);
    expect(rpc.rawTxs.length).toBe(0);
    expect(api.counts.challenge).toBe(0);
  });

  it("a dev buy above the server cap refuses before the escrow submit", async () => {
    const api = launchApi();
    const { tool, rpc } = launchCtx({ api });
    await expect(tool.handler({ ...clean, dev_buy_eth: "0.05" })).rejects.toThrow(/cap/i);
    expect(rpc.rawTxs.length).toBe(0);
  });

  it("a pinned response for another chain refuses before funds move", async () => {
    const api = launchApi({ chainId: 4663 });
    const { tool, rpc } = launchCtx({ api });
    await expect(tool.handler(clean)).rejects.toThrow(/chain/);
    expect(rpc.rawTxs.length).toBe(0);
  });

  it("a pinned factory the manifest does not know refuses before funds move", async () => {
    const api = launchApi({ factory: `0x${"99".repeat(20)}` });
    const { tool, rpc } = launchCtx({ api });
    await expect(tool.handler(clean)).rejects.toThrow(/manifest/);
    expect(rpc.rawTxs.length).toBe(0);
  });

  it("a factory address with no code on this chain refuses before funds move", async () => {
    const api = launchApi();
    const { tool, rpc } = launchCtx({ api, rpc: launchRpc({ code: "0x" }) });
    await expect(tool.handler(clean)).rejects.toThrow(/no contract code/i);
    expect(rpc.rawTxs.length).toBe(0);
  });

  it("an image path with an unknown extension refuses before any traffic", async () => {
    const api = launchApi();
    const { tool, rpc } = launchCtx({ api });
    await expect(tool.handler({ ...clean, image: "C:/nope/art.tiff" })).rejects.toThrow(/image/);
    expect(rpc.rawTxs.length).toBe(0);
    expect(api.counts.challenge).toBe(0);
  });
});

describe("loot_launch happy paths (tx-shape parity against the web lane)", () => {
  it("clean: submit then launch with CHOICE 0, exact calldata, fixed gas, no estimation", async () => {
    const api = launchApi();
    const png = `data:image/png;base64,${Buffer.from("png-bytes").toString("base64")}`;
    const { tool, rpc } = launchCtx({ api });
    const r = (await tool.handler({ ...clean, image: png })) as Record<string, unknown>;

    expect(rpc.rawTxs.length).toBe(2);
    const submit = decodeRaw(rpc.rawTxs[0]!);
    expect(submit.dec.functionName).toBe("submit");
    expect(String(submit.tx.to).toLowerCase()).toBe(BOOK.factory.toLowerCase());
    expect(submit.tx.gas).toBe(LAUNCH_SUBMIT_GAS);
    expect(submit.tx.value).toBe(ESCROW);
    const [sName, sTicker, sHash, sDev] = submit.dec.args as readonly [string, string, string, bigint];
    expect(sName).toBe(DRAFT.name);
    expect(sTicker).toBe(DRAFT.ticker);
    expect(sHash).toBe(MH);
    expect(sDev).toBe(0n);

    const launch = decodeRaw(rpc.rawTxs[1]!);
    expect(launch.dec.functionName).toBe("launch");
    expect(launch.tx.gas).toBe(LAUNCH_EXECUTE_GAS);
    expect(launch.tx.value ?? 0n).toBe(0n);
    const args = launch.dec.args as readonly unknown[];
    expect(args[0]).toBe(7n); // submission id from the Submitted receipt event
    const ticket = args[1] as { submitter: string; token: string; deadline: bigint; nonce: bigint };
    expect(ticket.submitter.toLowerCase()).toBe(TICKET_SUBMITTER.toLowerCase());
    expect(ticket.token.toLowerCase()).toBe(PREDICTED.toLowerCase());
    expect(ticket.nonce).toBe(777n);
    expect(args[3]).toBe(DRAFT.name);
    expect(args[4]).toBe(DRAFT.ticker);
    expect(args[5]).toBe(SALT);
    expect((args[6] as { tokenURI: string }).tokenURI).toBe(META.tokenURI);
    expect(Number(args[7])).toBe(0); // CHOICE_CLEAN

    expect(r.status).toBe("launched");
    expect(r.choice).toBe("clean");
    expect(String(r.token).toLowerCase()).toBe(PREDICTED.toLowerCase());
    expect(r.pool_id).toBe(POOL_ID);
    expect(r.submission_id).toBe("7");
    expect(api.counts.executed).toBe(1); // receipt journaled

    // the pin carried the parsed data: image, not a pass-through string
    const pin = api.requests.find((q) => q.path === "v3.launchPinAssets")!;
    expect(pin.body.imageBytesBase64).toBe(Buffer.from("png-bytes").toString("base64"));
    expect(pin.body.imageContentType).toBe("image/png");
    expect(rpc.calls.filter((c) => c.method === "eth_estimateGas").length).toBe(0);
  });

  it("clean with a dev buy: submit value is escrow plus dev buy, arg matches", async () => {
    const api = launchApi();
    const { tool, rpc } = launchCtx({ api });
    const r = (await tool.handler({ ...clean, dev_buy_eth: "0.01" })) as Record<string, unknown>;
    const submit = decodeRaw(rpc.rawTxs[0]!);
    expect(submit.tx.value).toBe(ESCROW + parseEther("0.01"));
    expect((submit.dec.args as readonly unknown[])[3]).toBe(parseEther("0.01"));
    expect(r.dev_buy_wei).toBe(parseEther("0.01").toString());
  });

  it("tribute_ok on a matched draft launches with CHOICE 1 and zero value", async () => {
    const api = launchApi({ matched: { root: ROOT, buyoutWei: parseEther("0.1").toString() } });
    const { tool, rpc } = launchCtx({ api });
    const r = (await tool.handler({ ...DRAFT, policy: { mode: "tribute_ok" } })) as Record<string, unknown>;
    expect(r.status).toBe("launched");
    expect(r.choice).toBe("tribute");
    expect(String(r.tribute_root).toLowerCase()).toBe(ROOT.toLowerCase());
    const launch = decodeRaw(rpc.rawTxs[1]!);
    expect(Number((launch.dec.args as readonly unknown[])[7])).toBe(1); // CHOICE_TRIBUTE
    expect(launch.tx.value ?? 0n).toBe(0n);
  });

  it("buyout under max: value is the LIVE quote plus 5 percent headroom", async () => {
    const quote = parseEther("0.1");
    const api = launchApi({ matched: { root: ROOT, buyoutWei: quote.toString() } });
    const { tool, rpc } = launchCtx({ api, rpc: launchRpc({ quoteWei: quote, matchedRoot: ROOT }) });
    const r = (await tool.handler({
      ...DRAFT,
      policy: { mode: "buyout", max_buyout_wei: parseEther("1").toString() },
    })) as Record<string, unknown>;
    expect(r.status).toBe("launched");
    expect(r.choice).toBe("buyout");
    expect(r.buyout_paid_wei).toBe(quote.toString()); // from the receipt event
    const launch = decodeRaw(rpc.rawTxs[1]!);
    expect(Number((launch.dec.args as readonly unknown[])[7])).toBe(2); // CHOICE_BUYOUT
    expect(launch.tx.value).toBe(quote + quote / 20n);
  });

  it("buyout headroom never exceeds max_buyout_wei", async () => {
    const quote = parseEther("1");
    const max = parseEther("1.02"); // quote fits, quote+5% would not
    const api = launchApi({ matched: { root: ROOT, buyoutWei: quote.toString() } });
    const { tool, rpc } = launchCtx({ api, rpc: launchRpc({ quoteWei: quote, matchedRoot: ROOT }) });
    const r = (await tool.handler({
      ...DRAFT,
      policy: { mode: "buyout", max_buyout_wei: max.toString() },
    })) as Record<string, unknown>;
    expect(r.status).toBe("launched");
    const launch = decodeRaw(rpc.rawTxs[1]!);
    expect(launch.tx.value).toBe(max); // capped at the policy budget, never above
  });
});

describe("loot_launch cancel paths (escrow never stranded)", () => {
  it("matched draft under clean_only cancels instead of launching", async () => {
    const api = launchApi({ matched: { root: ROOT, buyoutWei: parseEther("0.1").toString() } });
    const { tool, rpc } = launchCtx({ api });
    const r = (await tool.handler(clean)) as Record<string, unknown>;
    expect(r.status).toBe("cancelled");
    expect(r.reason_code).toBe("policy_clean_only_matched");
    expect(String(r.reason)).toContain(ROOT);
    expect(r.refunded_wei).toBe(CANCEL_REFUND.toString());
    expect(rpc.rawTxs.length).toBe(2); // submit + cancel, NO launch
    const cancel = decodeRaw(rpc.rawTxs[1]!);
    expect(cancel.dec.functionName).toBe("cancel");
    expect((cancel.dec.args as readonly unknown[])[0]).toBe(7n);
    expect(cancel.tx.gas).toBe(LAUNCH_CANCEL_GAS);
    expect(api.counts.cancelled).toBe(1); // cancel receipt journaled
  });

  it("buyout over max cancels and reports both numbers", async () => {
    const quote = parseEther("2");
    const max = parseEther("1");
    const api = launchApi({ matched: { root: ROOT, buyoutWei: quote.toString() } });
    const { tool, rpc } = launchCtx({ api, rpc: launchRpc({ quoteWei: quote, matchedRoot: ROOT }) });
    const r = (await tool.handler({
      ...DRAFT,
      policy: { mode: "buyout", max_buyout_wei: max.toString() },
    })) as Record<string, unknown>;
    expect(r.status).toBe("cancelled");
    expect(r.reason_code).toBe("buyout_over_max");
    expect(String(r.reason)).toContain(quote.toString());
    expect(String(r.reason)).toContain(max.toString());
    expect(rpc.rawTxs.length).toBe(2);
    expect(decodeRaw(rpc.rawTxs[1]!).dec.functionName).toBe("cancel");
  });

  it("an expired ticket cancels instead of sending a doomed launch", async () => {
    const api = launchApi({ ticketDeadlineSec: Math.floor(Date.now() / 1000) - 10 });
    const { tool, rpc } = launchCtx({ api });
    const r = (await tool.handler(clean)) as Record<string, unknown>;
    expect(r.status).toBe("cancelled");
    expect(r.reason_code).toBe("ticket_expired");
    expect(rpc.rawTxs.length).toBe(2);
    expect(decodeRaw(rpc.rawTxs[1]!).dec.functionName).toBe("cancel");
  });

  it("a launchTicket API failure after the escrow submit cancels", async () => {
    const api = launchApi({ ticketStatus: 500 });
    const { tool, rpc } = launchCtx({ api });
    const r = (await tool.handler(clean)) as Record<string, unknown>;
    expect(r.status).toBe("cancelled");
    expect(r.reason_code).toBe("failed_after_submit");
    expect(String(r.reason)).toContain("HTTP 500");
    expect(r.refunded_wei).toBe(CANCEL_REFUND.toString());
    expect(rpc.rawTxs.length).toBe(2);
  });

  it("a reverted launch tx cancels and recovers the escrow", async () => {
    const api = launchApi();
    const { tool, rpc } = launchCtx({ api, rpc: launchRpc({ revertLaunch: true }) });
    const r = (await tool.handler(clean)) as Record<string, unknown>;
    expect(r.status).toBe("cancelled");
    expect(r.reason_code).toBe("failed_after_submit");
    expect(String(r.reason)).toMatch(/revert/i);
    expect(rpc.rawTxs.length).toBe(3); // submit, launch (reverted), cancel
    expect(decodeRaw(rpc.rawTxs[2]!).dec.functionName).toBe("cancel");
    expect(r.refunded_wei).toBe(CANCEL_REFUND.toString());
  });

  it("a failed cancel throws LOUDLY with the submission id and recovery path", async () => {
    const api = launchApi({ matched: { root: ROOT, buyoutWei: parseEther("0.1").toString() } });
    const { tool, rpc } = launchCtx({ api, rpc: launchRpc({ revertCancel: true }) });
    await expect(tool.handler(clean)).rejects.toThrow(/submission #7/);
    await expect(tool.handler(clean)).rejects.toThrow(/cancel/i);
    expect(rpc.rawTxs.length).toBeGreaterThan(0); // zero-measurement guard
  });
});

describe("loot_launch receipt timeout recovery (module header law)", () => {
  /** Offset clock: sleeps advance time instantly, so the recovery poll
   *  windows close without real waiting. */
  function offsetClock(start = 1_770_000_000_000) {
    let t = start;
    return { now: () => t, sleep: async (ms: number) => void (t += ms) };
  }
  const timeoutCtx = (rpc: ReturnType<typeof launchRpc>, apiOpts: Parameters<typeof launchApi>[0] = {}) => {
    const clock = offsetClock();
    const api = launchApi({ ...apiOpts, now: clock.now });
    return { ...launchCtx({ api, rpc, now: clock.now, sleep: clock.sleep, receiptTimeoutMs: 60 }), api };
  };

  it("submit receipt arriving AFTER the wait window continues the ceremony to launched", async () => {
    const rpc = launchRpc({ absent: (sel, ask) => sel === SEL_SUBMIT && ask <= 2 });
    const { tool } = timeoutCtx(rpc);
    const r = (await tool.handler(clean)) as Record<string, unknown>;
    expect(r.status).toBe("launched");
    expect(rpc.rawTxs.length).toBe(2); // submit + launch, no cancel, no re-submit
    expect(rpc.rawTxs.map(rawSel)).toEqual([SEL_SUBMIT, SEL_LAUNCH]);
  });

  it("a submit that never mines reports the hash and the manual cancel path, broadcasting nothing else", async () => {
    const rpc = launchRpc({ absent: (sel) => sel === SEL_SUBMIT });
    const { tool } = timeoutCtx(rpc);
    await expect(tool.handler(clean)).rejects.toThrow(/never mined/);
    await expect(tool.handler(clean)).rejects.toThrow(/cancel\(id\)/);
    // Two handler calls above, each broadcasting exactly its own submit: the
    // recovery path never fires a blind cancel or a second escrow.
    expect(rpc.rawTxs.length).toBe(2);
    expect(rpc.rawTxs.map(rawSel)).toEqual([SEL_SUBMIT, SEL_SUBMIT]);
  });

  it("a submit that lands REVERTED after the window reports no escrow taken", async () => {
    const rpc = launchRpc({ revertSubmit: true, absent: (sel, ask) => sel === SEL_SUBMIT && ask <= 2 });
    const { tool } = timeoutCtx(rpc);
    await expect(tool.handler(clean)).rejects.toThrow(/no escrow was taken/);
    expect(rpc.rawTxs.length).toBe(1);
  });

  it("a launch receipt arriving AFTER the wait window reports launched with a note, no cancel", async () => {
    const rpc = launchRpc({ absent: (sel, ask) => sel === SEL_LAUNCH && ask <= 2 });
    const { tool } = timeoutCtx(rpc);
    const r = (await tool.handler(clean)) as Record<string, unknown>;
    expect(r.status).toBe("launched");
    expect(String(r.note)).toMatch(/after the standard wait window/);
    expect(rpc.rawTxs.map(rawSel)).toEqual([SEL_SUBMIT, SEL_LAUNCH]);
  });

  it("a launch that never mines cancels and reports the launch hash honestly", async () => {
    const rpc = launchRpc({ absent: (sel) => sel === SEL_LAUNCH });
    const { tool } = timeoutCtx(rpc);
    const r = (await tool.handler(clean)) as Record<string, unknown>;
    expect(r.status).toBe("cancelled");
    expect(r.reason_code).toBe("launch_receipt_timeout");
    expect(String(r.launch_tx_hash)).toMatch(/^0x/);
    expect(rpc.rawTxs.map(rawSel)).toEqual([SEL_SUBMIT, SEL_LAUNCH, SEL_CANCEL]);
  });

  it("a cancel reverting UNDER a pending launch that then lands reports LAUNCHED, never stranded escrow", async () => {
    const holder: { rpc?: ReturnType<typeof launchRpc> } = {};
    const rpc = launchRpc({
      revertCancel: true,
      // The launch receipt is invisible until the cancel is broadcast: the
      // exact race the finding described (launch wins, cancel reverts).
      absent: (sel) => sel === SEL_LAUNCH && !holder.rpc!.rawTxs.some((r) => rawSel(r) === SEL_CANCEL),
    });
    holder.rpc = rpc;
    const { tool } = timeoutCtx(rpc);
    const r = (await tool.handler(clean)) as Record<string, unknown>;
    expect(r.status).toBe("launched");
    expect(String(r.note)).toMatch(/cancel revert is expected/);
    expect(rpc.rawTxs.map(rawSel)).toEqual([SEL_SUBMIT, SEL_LAUNCH, SEL_CANCEL]);
  });
});
