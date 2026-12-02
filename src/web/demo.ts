import type { AnalyzeSwapInput, LossCapAnalyzer } from '../shared/types';

/** UI integration point: build Router02 calldata, request a quote, then request wallet signature. */
export async function previewSwap(input: AnalyzeSwapInput, analyzer: LossCapAnalyzer) {
  return analyzer.analyze(input);
}
