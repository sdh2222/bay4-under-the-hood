# B · 손실 상한 계산 코어 연결 계약

B의 `src/shared/loss.ts`가 계산 코어를 교체하는 지점입니다. 현재는 아래 인터페이스를 구현한 로컬 계산으로 Snap과 브라우저를 실행할 수 있습니다. 개발 저장소의 `packages/losscap` API가 확정되면 이 함수 안에서 입출력을 변환합니다.

```ts
function calculateLoss(
  amountIn: bigint,
  expected: bigint,
  minimum: bigint,
): { loss: bigint; inputEquivalent: bigint; ratioBps: number };
```

- 모든 수량은 토큰 최소 단위입니다. `amountIn`과 `inputEquivalent`는 입력 토큰 단위, `expected`, `minimum`, `loss`는 출력 토큰 단위입니다.
- 유효한 견적은 `expected > 0`입니다. 손실 상한은 `max(expected - minimum, 0)`입니다.
- 입력 토큰 환산액은 `amountIn × loss / expected`를 정수로 내림합니다. 표시용 비율은 `loss × 10000 / expected`를 내림한 bps이며 100 bps가 1%입니다.
- 경고는 반올림된 표시값 대신 `loss × 10000 > expected × thresholdBps`로 판단합니다. 기본 임계값은 100 bps이며 같은 비율에서는 경고하지 않습니다.

## Snap과 RPC 경계

[공유 타입](../src/shared/types.ts)의 `LossCapAnalyzer`는 체인 ID, 대상 주소, calldata, ETH value, 송신 주소를 받아 결과를 반환합니다. ETH value는 10진수 또는 16진수 정수 문자열로 받을 수 있습니다. 분석 결과의 토큰 수량은 10진 정수 문자열입니다.

[Router02 디코더](../src/shared/router.ts)는 이더리움 메인넷과 시연 포크의 Router02로 가는 입력 고정형 여섯 함수만 허용합니다. [분석 어댑터](../src/shared/analyzer.ts)는 선택된 네트워크를 확인하고 지갑 RPC의 `eth_call`로 `getAmountsOut`을 한 번 호출합니다. 경로 양 끝의 ERC-20 기호와 소수 자릿수는 같은 RPC에서 읽습니다. ETH는 기호와 소수 자릿수를 직접 지정합니다. 토큰 전송 수수료가 있는 경우 Router02 견적이 실제 수령량과 다를 수 있습니다.

지원하지 않는 거래는 Snap에서 표시를 생략합니다. 견적 또는 토큰 정보 조회 실패 시에는 분석할 수 없음을 표시합니다. 원고 계산기와 포크 웹 미리보기도 같은 순수 계산 함수를 호출합니다.
