import type { OnTransactionHandler } from '@metamask/snaps-sdk';
import { Box, Heading, Text } from '@metamask/snaps-sdk/jsx';
import { formatUnits, isAddress, isHex } from 'viem';
import { createAnalyzer, type WalletRpc } from '../shared/analyzer';
import { WARNING_BPS } from '../shared/router';
import type { TokenAmount } from '../shared/types';
import { inspectTransaction } from './transaction';

declare const ethereum: { request: WalletRpc };
const analyzer = createAnalyzer((request) => ethereum.request(request));

function amount({ raw, decimals, symbol }: TokenAmount) {
  return formatUnits(BigInt(raw), decimals) + ' ' + symbol;
}

export const onTransaction: OnTransactionHandler = async ({ transaction, chainId }) => {
  const { to, from, data, value } = transaction;
  if (!chainId.startsWith('eip155:') || !to || !from || !data
      || !isAddress(to, { strict: false }) || !isAddress(from, { strict: false }) || !isHex(data)) {
    return null;
  }

  const { result, severity } = await inspectTransaction({
    chainId: Number(chainId.slice(7)), router: to, account: from, calldata: data, value: value ?? '0',
  }, analyzer, WARNING_BPS);
  if (!result.supported) {
    return result.reason === 'unsupported' ? null : {
      content: <Box><Heading>샌드위치 점검</Heading><Text>지갑 RPC에서 견적을 확인하지 못했습니다.</Text></Box>,
    };
  }

  const details = [
    <Heading>샌드위치 점검</Heading>,
    <Text>{'보내는 금액: ' + amount(result.amountIn)}</Text>,
    <Text>{'예상 수령량: ' + amount(result.amountOutExpected)}</Text>,
    <Text>{'최소 수령량: ' + amount(result.amountOutMin)}</Text>,
    <Text>{'현재 견적 기준 허용 범위: ' + result.lossRatioBps / 100 + '%'}</Text>,
    <Heading>{'손실 상한 ' + amount(result.lossCap)}</Heading>,
  ];
  if (result.lossCapInInputToken) {
    details.push(<Text>{'입력 토큰 환산: ' + amount(result.lossCapInInputToken)}</Text>);
  }
  if (BigInt(result.amountOutExpected.raw) < BigInt(result.amountOutMin.raw)) {
    details.push(<Text>현재 견적이 최소 수령량보다 낮아 거래가 실패할 수 있습니다.</Text>);
  }
  if (result.method.endsWith('SupportingFeeOnTransferTokens')) {
    details.push(<Text>견적에는 토큰 전송 수수료가 반영되지 않습니다.</Text>);
  }
  if (severity) {
    details.push(<Text>허용 범위를 줄이거나 비공개 경로를 사용하세요.</Text>);
  }
  return { content: <Box>{details}</Box>, ...(severity ? { severity } : {}) };
};
