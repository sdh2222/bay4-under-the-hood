import type { OnTransactionResponse } from '@metamask/snaps-sdk';
import { SeverityLevel } from '@metamask/snaps-sdk';
import { Box, Heading, Row, Section, Text, Value } from '@metamask/snaps-sdk/jsx';
import type { SwapInsight } from '@bay4/losscap/src/insight';

import { formatAmount, formatBps } from './format';

/** Warn before signing when the loss cap reaches this share of the expected output (bps). */
export const WARN_BPS = 200;

export const HEADING_TEXT = 'Sandwich loss cap';
export const FOOTER_TEXT = 'Lower the slippage tolerance or use a private RPC to reduce exposure.';
export const HOOKS_TEXT = 'Pool has hooks; quote includes hook effects.';

export const OUT_OF_SCOPE_TEXT = 'Not a supported Uniswap swap. Loss cap not shown.';

export const READ_FAILED_TEXT = 'Supported swap, but pool data could not be read. Loss cap unavailable.';

export const HOOK_QUOTE_FAILED_TEXT = 'Quote failed on a pool with hooks. Loss cap unavailable.';

export const UR_UNSUPPORTED_TEXT =
  'Universal Router route not supported (exact output or unknown command). Loss cap not shown.';

export const unsupportedChainText = (caip2: string) => `Chain not supported (${caip2}).`;

export const wrongNetworkText = (name: string) =>
  `Could not switch the Snap's network to ${name}. Loss cap unavailable.`;

const Line = ({ text }: { text: string }) => (
  <Box>
    <Text>{text}</Text>
  </Box>
);

const OutOfScope = () => <Line text={OUT_OF_SCOPE_TEXT} />;

/** A swap in scope whose chain reads failed (unknown pool, RPC error, a hook that reverts under the quoter). */
export function readFailedResponse(reason: 'read-failed' | 'hook-quote-failed' = 'read-failed'): OnTransactionResponse {
  return { content: <Line text={reason === 'hook-quote-failed' ? HOOK_QUOTE_FAILED_TEXT : READ_FAILED_TEXT} /> };
}

/** A Universal Router call this tool cannot price (V4, exact output, an unknown command). */
export function universalUnsupportedResponse(): OnTransactionResponse {
  return { content: <Line text={UR_UNSUPPORTED_TEXT} /> };
}

/** A transaction on a chain outside the address table. */
export function unsupportedChainResponse(caip2: string): OnTransactionResponse {
  return { content: <Line text={unsupportedChainText(caip2)} /> };
}

/** The Snap's own network could not be pointed at the transaction's chain. */
export function wrongNetworkResponse(name: string): OnTransactionResponse {
  return { content: <Line text={wrongNetworkText(name)} /> };
}

const LossCapPanel = ({ insight }: { insight: SwapInsight }) => {
  const { tokenIn, tokenOut } = insight;
  const out = (amount: bigint) => `${formatAmount(amount, tokenOut.decimals)} ${tokenOut.symbol}`;
  const rows = (
    <Section>
      <Row label="Slippage tolerance">
        <Text>{formatBps(insight.capBps)}</Text>
      </Row>
      <Row label="Expected output">
        <Text>{out(insight.expectedOut)}</Text>
      </Row>
      <Row label="Minimum output">
        <Text>{out(insight.amountOutMin)}</Text>
      </Row>
      <Row label="Max loss">
        <Value
          value={out(insight.capOut)}
          extra={`≈ ${formatAmount(insight.capInInput, tokenIn.decimals)} ${tokenIn.symbol}`}
        />
      </Row>
    </Section>
  );
  // Two fixed layouts rather than a conditional child, so the tree has no empty slot.
  return insight.hooks ? (
    <Box>
      <Heading>{HEADING_TEXT}</Heading>
      {rows}
      <Text>{HOOKS_TEXT}</Text>
      <Text>{FOOTER_TEXT}</Text>
    </Box>
  ) : (
    <Box>
      <Heading>{HEADING_TEXT}</Heading>
      {rows}
      <Text>{FOOTER_TEXT}</Text>
    </Box>
  );
};

/** The insight panel, marked critical when the cap reaches WARN_BPS. */
export function insightResponse(insight: SwapInsight | null): OnTransactionResponse {
  if (!insight) return { content: <OutOfScope /> };
  const content = <LossCapPanel insight={insight} />;
  return insight.capBps >= WARN_BPS ? { content, severity: SeverityLevel.Critical } : { content };
}
