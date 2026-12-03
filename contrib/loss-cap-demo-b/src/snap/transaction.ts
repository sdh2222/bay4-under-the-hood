import type { AnalyzeSwapInput, AnalyzeSwapResult, LossCapAnalyzer } from '../shared/types';
import { exceedsWarningThreshold } from '../shared/loss';

export type TransactionInsight = {
  result: AnalyzeSwapResult;
  severity?: 'critical';
};

export async function inspectTransaction(
  input: AnalyzeSwapInput,
  analyzer: LossCapAnalyzer,
  thresholdBps: number,
): Promise<TransactionInsight> {
  const result = await analyzer.analyze(input);
  if (!result.supported) return { result };
  const critical = exceedsWarningThreshold(
    BigInt(result.lossCap.raw), BigInt(result.amountOutExpected.raw), thresholdBps,
  );
  return {
    result,
    ...(critical ? { severity: 'critical' as const } : {}),
  };
}
