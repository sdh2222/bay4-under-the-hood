# B · 서명 전 스왑 손실 상한

MetaMask Flask의 거래 확인 화면에 Uniswap V2 Router02 스왑의 예상 손실 상한을 표시합니다. 시연 웹은 그림 4-3 오른쪽 패널의 디자인을 사용합니다. 영역 A의 LayerZero 검증자 등급 기능과 B의 `packages/losscap` 연동은 별개입니다.

## 실행

```sh
pnpm install
pnpm dev
```

브라우저에서 `http://localhost:5173`을 엽니다. 기본 모드에서는 지갑이나 RPC 없이 원고의 수수료 제외 예시를 재현합니다. 예상 수령량 10 ETH와 허용 범위 1%에서 최소 수령량은 9.9 ETH, 손실 상한은 0.1 ETH(300 USDC)입니다.

## Flask와 Anvil로 시연

이더리움 메인넷의 블록 26534800 상태를 제공하는 RPC URL이 필요합니다. 셸에서 `FORK_RPC_URL`을 설정하고 아래 명령을 각각 실행합니다.

```sh
anvil --host 127.0.0.1 --port 8545 --chain-id 31337 \
  --fork-url "$FORK_RPC_URL" --fork-block-number 26534800
```

```sh
pnpm snap:dev
```

1. Flask에 로컬 Anvil 개발 계정을 연결합니다. 네트워크 수동 등록이 필요하면 RPC `http://127.0.0.1:8545`, 체인 ID `31337`, 통화 기호 `ETH`를 사용합니다.
2. 웹에서 **Anvil 포크 거래**를 선택하고 **Snap 설치**를 누릅니다. 기본 Snap ID는 `local:http://localhost:8080`입니다.
3. **견적 확인 → 지갑에서 검토**를 눌러 Router02의 ETH → USDC 거래를 엽니다. 서명 화면의 Snap 탭에서 손실 상한과 최소 수령량을 확인합니다. 테스트 거래는 확인 화면에서 거절해도 됩니다.
4. 허용 범위를 **3%**로 바꾸고 다시 견적을 조회해 서명을 요청합니다. 현재 견적 기준 손실 비율이 **1% 초과**이면 Snap이 `critical`을 반환합니다. Flask에 경고 모달이 뜨는지 확인합니다.

포크 시연은 Anvil 계정의 ETH로 시작하므로 ERC-20 사전 승인이 필요 없습니다. 실제 화면에는 Router02의 수수료 포함 견적이 표시됩니다. 원고 예시는 고정 견적을 사용하므로 포크 수치와 다를 수 있습니다. 기본 포트와 Snap ID를 바꿀 때는 [.env.example](.env.example)을 참고하세요.

## 검증과 코어 연결

- `pnpm test` · 고정 예시, 함수 6종, Router02 견적 호출 횟수, 필터링, RPC 오류 및 1% 경계
- `pnpm typecheck` · TypeScript 검사
- `pnpm build` · 시연 웹 빌드
- `pnpm snap:build` · Snap 번들, manifest 해시 및 SES 평가

실행 스크립트는 경로의 공백을 처리할 수 있는 Snap CLI의 CommonJS 진입점을 사용합니다. B는 현재 [로컬 계산 어댑터](src/shared/loss.ts)를 사용합니다. 개발 저장소의 코어 API가 준비되면 [인터페이스 문서](docs/INTERFACE.md)를 기준으로 이 지점을 연결합니다.

MetaMask의 [Transaction insights 문서](https://docs.metamask.io/snaps/features/transaction-insights/)는 `critical` 모달을 Flask 기능으로 안내합니다. 발표 전 위 순서로 실제 브라우저에서 패널과 모달을 확인합니다.
