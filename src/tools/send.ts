/**
 * Shared write-path plumbing for the trade and game tools: the armed-mode
 * gate and the fixed-gas send-and-confirm loop. Every broadcast in this
 * package flows through sendAndConfirm — fixed gas hint always attached,
 * never estimated (house law, gas.ts).
 */
import type { PrivateKeyAccount, WalletClient } from "viem";
import type { ToolContext } from "../context";

export function requireArmed(ctx: ToolContext): { account: PrivateKeyAccount; walletClient: WalletClient } {
  if (!ctx.account || !ctx.walletClient) {
    throw new Error(
      "write tools are disabled: LOOT_AGENT_PRIVATE_KEY is not set (read-only mode). Fund a dedicated agent wallet and set the key to arm trading.",
    );
  }
  return { account: ctx.account, walletClient: ctx.walletClient };
}

/** The receipt did not arrive inside the wait window. The tx may still land:
 *  callers that moved value MUST check the chain by `hash` before deciding
 *  anything (launch.ts does; a blind retry double-spends). */
export class ReceiptTimeoutError extends Error {
  constructor(
    readonly label: string,
    readonly hash: `0x${string}`,
    readonly timeoutMs: number,
  ) {
    super(
      `${label} tx ${hash} was broadcast but no receipt arrived within ${Math.round(timeoutMs / 1000)}s. ` +
        `The tx may still land later; check the hash on-chain before retrying`,
    );
  }
}

export async function sendAndConfirm(
  ctx: ToolContext,
  tx: { to: `0x${string}`; data: `0x${string}`; value?: bigint; gas: bigint },
  label: string,
): Promise<{ hash: `0x${string}`; receipt: Awaited<ReturnType<ToolContext["publicClient"]["waitForTransactionReceipt"]>> }> {
  const { account, walletClient } = requireArmed(ctx);
  const hash = await walletClient.sendTransaction({
    account,
    chain: walletClient.chain,
    to: tx.to,
    data: tx.data,
    value: tx.value,
    gas: tx.gas,
  });
  const timeoutMs = ctx.receiptTimeoutMs;
  let receipt: Awaited<ReturnType<ToolContext["publicClient"]["waitForTransactionReceipt"]>>;
  try {
    receipt = await ctx.publicClient.waitForTransactionReceipt({ hash, timeout: timeoutMs });
  } catch (e) {
    // viem throws WaitForTransactionReceiptTimeoutError; the hash would be
    // buried in its message. Surface it structurally so money paths can poll.
    if (e instanceof Error && e.name === "WaitForTransactionReceiptTimeoutError") {
      throw new ReceiptTimeoutError(label, hash, timeoutMs);
    }
    throw e;
  }
  if (receipt.status !== "success") {
    throw new Error(`${label} reverted on-chain (tx ${hash})`);
  }
  return { hash, receipt };
}
