/**
 * loot_launch: the full FactoryV31/FactoryV4 launch ceremony for an agent
 * wallet, in the ESCROW-FIRST order (owner ruling 2026-07-23), re-derived
 * from the proven lanes (read from source):
 *
 *   apps/web/src/lib/v3/launch-real.ts   the web half: pin -> submit (0.01
 *     escrow + devBuy, exact value or BadEscrow) -> ticket -> launch/cancel;
 *     buyout value = LIVE on-chain quote + 5% drift headroom (the gate
 *     refunds every excess wei on-chain); launch gas pinned 9M.
 *   apps/api/src/v3/launch-signer.ts     the server half: escrow constants,
 *     choice codes (CHOICE_CLEAN 0 / CHOICE_TRIBUTE 1 / CHOICE_BUYOUT 2),
 *     ticket TTL 300s, LAUNCH_* error grammar.
 *   packages/contracts/src/v3/FactoryV31.sol  submit/launch/cancel shapes;
 *     cancel needs NO ticket and refunds 0.009 ETH + the dev-buy escrow.
 *
 * POLICY STATE MACHINE (the agent's spending contract):
 *   clean_only  launch only when the match lane came back clean; a matched
 *               draft cancels.
 *   tribute_ok  clean launches clean; matched launches CHOICE_TRIBUTE
 *               (tribute costs no launch-time value; 60% of the token's fee
 *               stream routes to the root's pot forever).
 *   buyout      requires max_buyout_wei, a HARD budget: the live on-chain
 *               quote over it cancels; the tx value is min(quote + 5%,
 *               max_buyout_wei) so no drift can ever spend past the budget.
 *
 * ESCROW LAW: after submit lands, EVERY exit except a successful launch runs
 * Factory.cancel(id) — policy mismatch, expired ticket, API failure, launch
 * revert. A failed cancel throws loudly with the submission id and the
 * manual recovery path; escrow is never silently stranded.
 *
 * RECEIPT TIMEOUTS (the two slow-RPC races, both fund-safe by nonce order):
 *   submit: on a receipt timeout the tool polls the known tx hash for a
 *     second window before deciding. Landed = the ceremony continues; still
 *     absent = an honest report carrying the hash and the manual cancel path
 *     (nothing is spent unless the tx lands, and then cancel recovers it).
 *   launch: on a receipt timeout the tool polls the same way. If the launch
 *     cannot be found it cancels; a cancel that then reverts is re-checked
 *     against the launch receipt, because exactly one of launch/cancel can
 *     execute — "cancel reverted" after a launch landed means the token IS
 *     live and is reported as launched, never as stranded escrow.
 *
 * FUND-SAFETY on server-supplied targets (web F3 parity, tightened): the
 * pinned/prepared chainId must equal the configured chain, the factory must
 * equal the MANIFEST factory (this package holds the per-generation manifest
 * the web does not), and the factory must have code on this chain. All value
 * flows to manifest addresses only.
 */
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { encodeFunctionData, parseEther, parseEventLogs } from "viem";
import { z } from "zod";
import { FACTORY_LAUNCH_ABI, GATE_QUOTE_ABI, ZERO_ADDRESS } from "../abi";
import type { ToolContext } from "../context";
import { weiToEth } from "../format";
import { LAUNCH_CANCEL_GAS, LAUNCH_EXECUTE_GAS, LAUNCH_SUBMIT_GAS } from "../gas";
import { AgentSession } from "../session";
import { assertAddress, requireApi } from "./reads";
import { ReceiptTimeoutError, requireArmed, sendAndConfirm } from "./send";
import type { ToolDef } from "./types";

/** How long past sendAndConfirm's own window a money tx is polled by hash
 *  before this tool decides anything (~2s blocks: generous). */
const RECOVERY_POLL_MS = 120_000;
const RECOVERY_POLL_STEP_MS = 4_000;
/** One last look for the launch receipt after a cancel reverts under it. */
const POST_CANCEL_LOOK_MS = 30_000;

type Receipt = Awaited<ReturnType<ToolContext["publicClient"]["waitForTransactionReceipt"]>>;

/** Poll a known hash until the window closes. Returns the receipt (any
 *  status) or null if it never appeared. */
async function pollReceipt(ctx: ToolContext, hash: `0x${string}`, windowMs: number): Promise<Receipt | null> {
  const until = ctx.now() + windowMs;
  for (;;) {
    try {
      return (await ctx.publicClient.getTransactionReceipt({ hash })) as Receipt;
    } catch {
      /* not found yet */
    }
    if (ctx.now() >= until) return null;
    await ctx.sleep(RECOVERY_POLL_STEP_MS);
  }
}

/** LaunchGateV31 choice codes (launch-signer.ts CHOICE_* constants). */
const CHOICE_CODE = { clean: 0, tribute: 1, buyout: 2 } as const;

const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
};

/** Cancel failed after escrow landed — the one error class that must never be
 *  swallowed or retried into a second mistake. */
class EscrowCancelError extends Error {}

// ---- server response seams (typed locally per the documented-seam pattern,
// launch-real.ts LaunchProcedures; the API halves are the source of truth) ----

interface LaunchMeta {
  tokenURI: string;
  logoURI: string;
  description: string;
  website: string;
  telegram: string;
  twitter: string;
}

export interface PinnedAssets {
  chainId: number;
  factory: string;
  gate: string;
  escrowWei: string;
  cancelRefundWei: string;
  devBuyCapWei: string;
  meta: LaunchMeta;
  metadataHash: `0x${string}`;
  logoHttp: string;
  bannerUri: string | null;
}

export interface PreparedLaunch extends Omit<PinnedAssets, "bannerUri"> {
  quoteId: string;
  salt: `0x${string}`;
  predictedToken: string;
  ticket: {
    submitter: string;
    token: string;
    nameHash: `0x${string}`;
    tickerHash: `0x${string}`;
    matchedRoot: string;
    metadataHash: `0x${string}`;
    deadline: string;
    nonce: string;
  };
  signature: `0x${string}`;
  matched: null | { root: string; name: string; symbol: string; buyoutWei: string };
}

// ---- input plumbing ----

interface Policy {
  mode: "clean_only" | "tribute_ok" | "buyout";
  maxBuyoutWei: bigint | null;
}

function parsePolicy(raw: unknown): Policy {
  const p = (raw ?? {}) as { mode?: unknown; max_buyout_wei?: unknown };
  const mode = p.mode;
  if (mode !== "clean_only" && mode !== "tribute_ok" && mode !== "buyout") {
    throw new Error('policy.mode must be "clean_only", "tribute_ok" or "buyout"');
  }
  if (mode !== "buyout") return { mode, maxBuyoutWei: null };
  const rawMax = p.max_buyout_wei;
  if (typeof rawMax !== "string" || !/^\d+$/.test(rawMax) || BigInt(rawMax) <= 0n) {
    throw new Error(
      "policy.max_buyout_wei is required for buyout mode: a positive wei amount (digits string), the hard budget this tool may pay for a crown",
    );
  }
  return { mode, maxBuyoutWei: BigInt(rawMax) };
}

function strField(value: unknown, name: string, max: number): string {
  if (typeof value !== "string" || value.length === 0 || value.length > max) {
    throw new Error(`${name} must be a non-empty string of at most ${max} characters`);
  }
  return value;
}

function optStr(value: unknown, name: string, max: number): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return strField(value, name, max);
}

/** image param -> launchPinAssets payload. Accepts an https/ipfs url, a
 *  data: url, or a local file path (png/jpg/jpeg/gif/webp/svg).
 *  Ported from launch-real.ts imagePayload (data: urls parsed by hand). */
function imagePayload(image: unknown): {
  imageBytesBase64?: string;
  imageContentType?: string;
  imageUri?: string;
} {
  if (image === undefined || image === null || image === "") return {};
  const s = String(image);
  if (/^(https:\/\/|ipfs:\/\/)/.test(s)) return { imageUri: s };
  if (s.startsWith("data:")) {
    const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(s);
    if (!m) throw new Error("image data: url could not be parsed");
    const contentType = m[1] || "image/png";
    const base64 = m[2] ? m[3]! : Buffer.from(decodeURIComponent(m[3]!), "utf8").toString("base64");
    return { imageBytesBase64: base64, imageContentType: contentType };
  }
  const ext = extname(s).toLowerCase().replace(".", "");
  const contentType = IMAGE_TYPES[ext];
  if (!contentType) {
    throw new Error(
      `image must be an https or ipfs url, a data: url, or a local file path ending in ${Object.keys(IMAGE_TYPES).join("/")}. Got ${JSON.stringify(s.slice(0, 80))}`,
    );
  }
  let buf: Buffer;
  try {
    buf = readFileSync(s);
  } catch (e) {
    throw new Error(`could not read image file ${s}: ${e instanceof Error ? e.message : String(e)}`);
  }
  return { imageBytesBase64: buf.toString("base64"), imageContentType: contentType };
}

export function launchTools(ctx: ToolContext): ToolDef[] {
  // One session per server process: the token caches across launches and
  // re-auths transparently (session.ts).
  let session: AgentSession | null = null;
  const getSession = (): AgentSession => {
    const api = requireApi(ctx, "loot_launch");
    const { account } = requireArmed(ctx);
    session ??= new AgentSession(api, account, ctx.now);
    return session;
  };

  /** Server-supplied launch targets are verified against the LOCAL manifest
   *  before any value moves (see the module header). */
  function assertServerTarget(resp: { chainId: number; factory: string }, step: string): void {
    if (resp.chainId !== ctx.config.chainId) {
      throw new Error(
        `${step} answered for chain ${resp.chainId} but this server is configured for chain ${ctx.config.chainId}. Refusing; nothing was sent`,
      );
    }
    if (resp.factory.toLowerCase() !== ctx.book.factory.toLowerCase()) {
      throw new Error(
        `${step} names factory ${resp.factory} but the deployments manifest for chain ${ctx.config.chainId} pins ${ctx.book.factory}. Refusing to send funds to an address the manifest does not know; update the checkout or the API and retry`,
      );
    }
  }

  /** The escrow exit. Throws EscrowCancelError on failure — never swallowed. */
  async function cancelSubmission(
    submissionId: bigint,
    quoteId: string | null,
    why: string,
  ): Promise<{ hash: `0x${string}`; refundedWei: bigint | null }> {
    try {
      const { hash, receipt } = await sendAndConfirm(
        ctx,
        {
          to: ctx.book.factory,
          data: encodeFunctionData({ abi: FACTORY_LAUNCH_ABI, functionName: "cancel", args: [submissionId] }),
          gas: LAUNCH_CANCEL_GAS,
        },
        "cancel",
      );
      let refundedWei: bigint | null = null;
      for (const ev of parseEventLogs({ abi: FACTORY_LAUNCH_ABI, eventName: "Cancelled", logs: receipt.logs })) {
        refundedWei = (ev.args as { refunded: bigint }).refunded;
      }
      // best-effort journal (display fold only; chain state is the truth)
      try {
        await getSession().mutate("v3.launchCancelled", { txHash: hash, ...(quoteId ? { quoteId } : {}) });
      } catch {
        /* journal failure never un-cancels anything */
      }
      return { hash, refundedWei };
    } catch (e) {
      throw new EscrowCancelError(
        `cancel FAILED for submission #${submissionId}: ${e instanceof Error ? e.message : String(e)}. ` +
          `The 0.01 ETH escrow plus any dev buy may still sit at factory ${ctx.book.factory} on chain ${ctx.config.chainId}. ` +
          `Reason for cancelling: ${why}. ` +
          `Recovery: call cancel(${submissionId}) on the factory from this agent wallet; it needs no ticket and refunds 0.009 ETH plus the dev buy.`,
      );
    }
  }

  const launch: ToolDef = {
    name: "loot_launch",
    description:
      "Launch a new LOOT token through the factory ceremony. Pins metadata via the loot API, escrows 0.01 ETH plus any dev buy on-chain with submit, gets the signed launch ticket, then acts by policy: clean_only cancels if the draft matches a live protected root, tribute_ok accepts launching as a tribute copy, buyout pays the live on-chain quote up to max_buyout_wei (a hard budget) to take the name over. Any mismatch, ticket expiry or failure after submit auto-cancels for the 0.009 ETH refund plus the dev buy; the factory keeps 0.001 ETH for the check. Needs LOOT_AGENT_PRIVATE_KEY and LOOT_API_URL.",
    inputSchema: {
      name: z.string().min(1).max(60),
      ticker: z.string().min(1).max(20),
      description: z.string().max(500).optional(),
      image: z
        .string()
        .optional()
        .describe("token art: https or ipfs url, data: url, or a local file path (png/jpg/gif/webp/svg)"),
      socials: z
        .object({
          website: z.string().max(200).optional(),
          telegram: z.string().max(200).optional(),
          twitter: z.string().max(200).optional(),
        })
        .optional(),
      dev_buy_eth: z.string().optional().describe("optional first buy, decimal ETH string, capped at 0.023"),
      policy: z.object({
        mode: z.enum(["clean_only", "tribute_ok", "buyout"]),
        max_buyout_wei: z.string().optional().describe("required for buyout mode: hard wei budget for the buyout"),
      }),
    },
    handler: async (input) => {
      const { account } = requireArmed(ctx);
      requireApi(ctx, "loot_launch");

      // 1) validate EVERYTHING local before any traffic
      const name = strField(input.name, "name", 60);
      const ticker = strField(input.ticker, "ticker", 20);
      const description = optStr(input.description, "description", 500);
      const socials = (input.socials ?? {}) as { website?: unknown; telegram?: unknown; twitter?: unknown };
      const policy = parsePolicy(input.policy);
      const devBuyWei = input.dev_buy_eth === undefined ? 0n : parseEther(String(input.dev_buy_eth));
      if (devBuyWei < 0n) throw new Error("dev_buy_eth must not be negative");
      const img = imagePayload(input.image);

      // 2) the chain rail before anything else network-shaped
      await ctx.guard.assertBeforeSend(ctx.publicClient);
      const agentSession = getSession();

      // 3) pin (cheap lane, nothing at stake yet)
      const pinned = await agentSession.mutate<PinnedAssets>("v3.launchPinAssets", {
        name,
        ticker,
        ...(description ? { description } : {}),
        ...(typeof socials.website === "string" && socials.website ? { website: socials.website } : {}),
        ...(typeof socials.telegram === "string" && socials.telegram ? { telegram: socials.telegram } : {}),
        ...(typeof socials.twitter === "string" && socials.twitter ? { twitter: socials.twitter } : {}),
        ...img,
      });
      assertServerTarget(pinned, "launchPinAssets");
      const escrowWei = BigInt(pinned.escrowWei);
      const devBuyCapWei = BigInt(pinned.devBuyCapWei);
      if (devBuyWei > devBuyCapWei) {
        throw new Error(
          `dev_buy_eth is above the launch buy cap of ${weiToEth(devBuyCapWei)} ETH (2 percent of supply). Nothing was sent`,
        );
      }
      // F3 parity: a value-call to a codeless address SUCCEEDS and the ETH is
      // gone — prove the factory exists on THIS chain before escrowing.
      const code = await ctx.publicClient.getCode({ address: ctx.book.factory });
      if (!code || code === "0x") {
        throw new Error(
          `no contract code at factory ${ctx.book.factory} on chain ${ctx.config.chainId}. Refusing before any funds move`,
        );
      }

      // 4) submit: the escrow lands on-chain (exact value or BadEscrow)
      let submitHash: `0x${string}`;
      let submitReceipt: Receipt;
      try {
        ({ hash: submitHash, receipt: submitReceipt } = await sendAndConfirm(
          ctx,
          {
            to: ctx.book.factory,
            data: encodeFunctionData({
              abi: FACTORY_LAUNCH_ABI,
              functionName: "submit",
              args: [name, ticker, pinned.metadataHash, devBuyWei],
            }),
            value: escrowWei + devBuyWei,
            gas: LAUNCH_SUBMIT_GAS,
          },
          "submit",
        ));
      } catch (e) {
        if (!(e instanceof ReceiptTimeoutError)) throw e;
        // The escrow tx is in flight with an unknown fate. Poll the hash for
        // a second window before deciding anything (module header law).
        const late = await pollReceipt(ctx, e.hash, RECOVERY_POLL_MS);
        if (late === null) {
          throw new Error(
            `submit tx ${e.hash} was broadcast but never mined within ${Math.round((e.timeoutMs + RECOVERY_POLL_MS) / 1000)}s. ` +
              `Nothing is spent unless it lands. If it lands later the escrow sits at factory ${ctx.book.factory}: ` +
              `find the Submitted event id in the tx receipt and call cancel(id) from this agent wallet to refund 0.009 ETH plus the dev buy. Do not launch again until the fate of this tx is known`,
          );
        }
        if (late.status !== "success") {
          throw new Error(`submit reverted on-chain (tx ${e.hash}); no escrow was taken. Safe to retry`);
        }
        submitHash = e.hash;
        submitReceipt = late;
      }
      const submittedEv = parseEventLogs({
        abi: FACTORY_LAUNCH_ABI,
        eventName: "Submitted",
        logs: submitReceipt.logs,
      })[0];
      if (!submittedEv) {
        throw new Error(
          `submit landed (tx ${submitHash}) but no Submitted event was found in the receipt, so the submission id is unknown and cancel cannot be encoded. Investigate the receipt before retrying; do not launch again blind`,
        );
      }
      const submissionId = (submittedEv.args as { id: bigint }).id;
      const escrowedDevBuy = (submittedEv.args as { devBuyWei: bigint }).devBuyWei;

      // ---- from here on: NEVER strand the escrow ----
      const base = {
        submission_id: submissionId.toString(),
        submit_tx_hash: submitHash,
        name,
        ticker,
        dev_buy_wei: escrowedDevBuy.toString(),
        escrow_wei: escrowWei.toString(),
      };
      const cancelNow = async (
        reasonCode: string,
        reason: string,
        quoteId: string | null,
        extra: Record<string, unknown> = {},
      ) => {
        const c = await cancelSubmission(submissionId, quoteId, reason);
        return {
          status: "cancelled",
          reason_code: reasonCode,
          reason,
          ...base,
          cancel_tx_hash: c.hash,
          refunded_wei: c.refundedWei !== null ? c.refundedWei.toString() : null,
          kept_by_factory_wei:
            c.refundedWei !== null ? (escrowWei + escrowedDevBuy - c.refundedWei).toString() : null,
          ...extra,
        };
      };

      try {
        // 5) the signed ticket (match lane + salt run server-side, behind escrow)
        const prepared = await agentSession.mutate<PreparedLaunch>("v3.launchTicket", {
          submissionId: submissionId.toString(),
          name,
          ticker,
          meta: pinned.meta,
          ...(pinned.bannerUri ? { bannerUri: pinned.bannerUri } : {}),
        });
        assertServerTarget(prepared, "launchTicket");

        // 6) the policy state machine
        let choice: keyof typeof CHOICE_CODE;
        let value = 0n;
        if (!prepared.matched) {
          choice = "clean";
        } else if (policy.mode === "clean_only") {
          return await cancelNow(
            "policy_clean_only_matched",
            `the draft matches live protected root ${prepared.matched.root} (${prepared.matched.name}) and policy is clean_only. Cancelled; 0.009 ETH plus the dev buy refunded, 0.001 ETH kept by the factory for the check`,
            prepared.quoteId,
            { matched_root: prepared.matched.root },
          );
        } else if (policy.mode === "tribute_ok") {
          choice = "tribute";
        } else {
          // buyout: the LIVE on-chain quote is the only money truth
          const root = assertAddress(prepared.matched.root, "matched root");
          const quote = (await ctx.publicClient.readContract({
            address: ctx.book.gate,
            abi: GATE_QUOTE_ABI,
            functionName: "quoteBuyout",
            args: [root],
          })) as bigint;
          if (quote > policy.maxBuyoutWei!) {
            return await cancelNow(
              "buyout_over_max",
              `the live buyout quote is ${quote.toString()} wei (${weiToEth(quote)} ETH) which exceeds policy.max_buyout_wei ${policy.maxBuyoutWei!.toString()} wei. Cancelled`,
              prepared.quoteId,
              { matched_root: root, buyout_quote_wei: quote.toString(), max_buyout_wei: policy.maxBuyoutWei!.toString() },
            );
          }
          // +5% drift headroom (the gate refunds excess on-chain), hard-capped
          // at the policy budget so drift can never spend past it.
          const headroom = quote + quote / 20n;
          value = headroom < policy.maxBuyoutWei! ? headroom : policy.maxBuyoutWei!;
          choice = "buyout";
        }

        // 7) ticket-expiry rail: a lapsed ticket is a doomed launch tx
        const deadlineSec = Number(prepared.ticket.deadline);
        if (!Number.isFinite(deadlineSec) || Math.floor(ctx.now() / 1000) >= deadlineSec) {
          return await cancelNow(
            "ticket_expired",
            "the launch ticket expired before the launch tx could be sent (tickets live 300 seconds). Cancelled; submit again to retry",
            prepared.quoteId,
          );
        }

        // 8) the launch tx (fixed 9M gas, launch-real.ts lockstep)
        const t = prepared.ticket;
        const launchedResult = async (launchHash: `0x${string}`, launchReceipt: Receipt, note: string | null) => {
          const launchedEv = parseEventLogs({ abi: FACTORY_LAUNCH_ABI, logs: launchReceipt.logs }).find(
            (ev) => ev.eventName === "TokenLaunchedV3" || ev.eventName === "TokenLaunchedV4",
          );
          if (!launchedEv) {
            throw new Error(`launch tx ${launchHash} succeeded but no launch event decoded from the receipt`);
          }

          // best-effort receipt journal (display read model; never money)
          try {
            await agentSession.mutate("v3.launchExecuted", { txHash: launchHash, quoteId: prepared.quoteId });
          } catch {
            /* chain state is the truth; a failed journal changes nothing */
          }

          const a = launchedEv.args as {
            token: string;
            pool?: string;
            poolId?: `0x${string}`;
            tributeRoot: string;
            buyoutPaidWei: bigint;
          };
          return {
            status: "launched",
            choice,
            token: a.token,
            ...(launchedEv.eventName === "TokenLaunchedV4" ? { pool_id: a.poolId } : { pool: a.pool }),
            tribute_root: a.tributeRoot && a.tributeRoot.toLowerCase() !== ZERO_ADDRESS ? a.tributeRoot : null,
            buyout_paid_wei: a.buyoutPaidWei.toString(),
            tx_hash: launchHash,
            predicted_token: prepared.predictedToken,
            quote_id: prepared.quoteId,
            agent_wallet: account.address,
            ...base,
            ...(note ? { note } : {}),
          };
        };

        let launchHash: `0x${string}`;
        let launchReceipt: Receipt;
        try {
          ({ hash: launchHash, receipt: launchReceipt } = await sendAndConfirm(
            ctx,
            {
              to: ctx.book.factory,
              data: encodeFunctionData({
                abi: FACTORY_LAUNCH_ABI,
                functionName: "launch",
                args: [
                  submissionId,
                  {
                    submitter: t.submitter as `0x${string}`,
                    token: t.token as `0x${string}`,
                    nameHash: t.nameHash,
                    tickerHash: t.tickerHash,
                    matchedRoot: t.matchedRoot as `0x${string}`,
                    metadataHash: t.metadataHash,
                    deadline: BigInt(t.deadline),
                    nonce: BigInt(t.nonce),
                  },
                  prepared.signature,
                  name,
                  ticker,
                  prepared.salt,
                  prepared.meta,
                  CHOICE_CODE[choice],
                ],
              }),
              ...(value > 0n ? { value } : {}),
              gas: LAUNCH_EXECUTE_GAS,
            },
            "launch",
          ));
        } catch (e) {
          if (!(e instanceof ReceiptTimeoutError)) throw e;
          // Slow-RPC race, module header law: poll the known hash before
          // deciding. Exactly one of launch/cancel can execute (nonce order),
          // so every branch below is fund-safe; the job here is to REPORT the
          // branch that actually happened.
          const late = await pollReceipt(ctx, e.hash, RECOVERY_POLL_MS);
          if (late !== null && late.status === "success") {
            return await launchedResult(e.hash, late, "the launch receipt arrived after the standard wait window");
          }
          if (late !== null) {
            throw new Error(`launch reverted on-chain (tx ${e.hash})`);
          }
          try {
            return await cancelNow(
              "launch_receipt_timeout",
              `the launch tx ${e.hash} was broadcast but not mined within the wait window. Cancelled so the escrow cannot strand; if the launch lands instead, the cancel reverts and the token is live`,
              prepared.quoteId,
              { launch_tx_hash: e.hash },
            );
          } catch (cancelErr) {
            if (!(cancelErr instanceof EscrowCancelError)) throw cancelErr;
            // A cancel reverting UNDER a pending launch usually means the
            // launch won the race. Look once more before reporting stranded
            // escrow that is not stranded.
            const raced = await pollReceipt(ctx, e.hash, POST_CANCEL_LOOK_MS);
            if (raced !== null && raced.status === "success") {
              return await launchedResult(
                e.hash,
                raced,
                "the launch landed while the recovery cancel was in flight; the cancel revert is expected and harmless",
              );
            }
            throw cancelErr;
          }
        }
        return await launchedResult(launchHash, launchReceipt, null);
      } catch (e) {
        // a failed CANCEL must surface, never loop into a second cancel
        if (e instanceof EscrowCancelError) throw e;
        const why = e instanceof Error ? e.message : String(e);
        return await cancelNow(
          "failed_after_submit",
          `launch failed after the escrow submit: ${why}. Cancelled; 0.009 ETH plus the dev buy refunded, 0.001 ETH kept by the factory`,
          null,
        );
      }
    },
  };

  return [launch];
}
