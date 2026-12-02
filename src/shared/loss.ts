// Integration point for packages/losscap once its API is available.
export function calculateLoss(amountIn: bigint, expected: bigint, minimum: bigint) {
  if (expected <= 0n) throw new Error('Expected amount must be positive');
  const loss = expected > minimum ? expected - minimum : 0n;
  return {
    loss,
    inputEquivalent: amountIn * loss / expected,
    ratioBps: Number(loss * 10_000n / expected),
  };
}

export function exceedsWarningThreshold(loss: bigint, expected: bigint, thresholdBps: number) {
  return loss * 10_000n > expected * BigInt(thresholdBps);
}
