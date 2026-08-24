/**
 * TEST FIXTURE — the W1 agent-challenge message format, vendored VERBATIM
 * from apps/api/src/agent-session.ts (buildAgentChallenge's template and its
 * CHALLENGE_SHAPE regex). Two consumers keep it honest:
 *
 *   - launch.test.ts: its mock API issues challenges through this template,
 *     so the launch suite exercises the client against the production wire;
 *   - server-parity.test.ts: pins this template BYTE-FOR-BYTE against the
 *     real server module (imported from source), so any W1 format drift
 *     fails the suite loudly instead of silently diverging the mock.
 *
 * Test-only: excluded from the build alongside test-helpers.ts.
 */

export function challengeMessage(
  wallet: string,
  chainId: number,
  nonce: string,
  nowMs: number,
  expMs: number,
): string {
  return (
    `loot wants you to sign in with your Ethereum account:\n` +
    `${wallet.toLowerCase()}\n` +
    `\n` +
    `LOOT agent API session. Signing proves control of this wallet.\n` +
    `\n` +
    `Chain ID: ${chainId}\n` +
    `Nonce: ${nonce}\n` +
    `Issued At: ${new Date(nowMs).toISOString()}\n` +
    `Expiration Time: ${new Date(expMs).toISOString()}`
  );
}

export const CHALLENGE_SHAPE = new RegExp(
  `^loot wants you to sign in with your Ethereum account:\\n` +
    `(0x[0-9a-f]{40})\\n` +
    `\\n` +
    `LOOT agent API session\\. Signing proves control of this wallet\\.\\n` +
    `\\n` +
    `Chain ID: (\\d+)\\n` +
    `Nonce: ([A-Za-z0-9_-]+)\\n` +
    `Issued At: [^\\n]+\\n` +
    `Expiration Time: ([^\\n]+)$`,
);
