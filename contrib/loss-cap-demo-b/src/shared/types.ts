export type Address = `0x${string}`;
export type Hex = `0x${string}`;

export type AnalyzeSwapInput = {
  chainId: number;
  router: Address;
  calldata: Hex;
  value: string;
  account: Address;
};

export type TokenAmount = {
  token: Address;
  symbol: string;
  decimals: number;
  raw: string;
};

export type AnalyzeSwapResult =
  | { supported: false; reason: string }
  | {
      supported: true;
      method: string;
      recipient: Address;
      path: Address[];
      amountIn: TokenAmount;
      amountOutMin: TokenAmount;
      amountOutExpected: TokenAmount;
      lossCap: TokenAmount;
      lossCapInInputToken?: TokenAmount;
      lossRatioBps: number;
      quoteBlock?: number;
    };

export interface LossCapAnalyzer {
  analyze(input: AnalyzeSwapInput): Promise<AnalyzeSwapResult>;
}
