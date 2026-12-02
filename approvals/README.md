# @bay4/approvals

컨트랙트(또는 아무 주소)가 내준 ERC-20 승인 가운데 아직 0보다 큰 것을 모두 찾아 보여 주는 읽기 전용 점검 도구입니다. 지갑에 revoke.cash가 하는 일을 운영 중인 봇 같은 컨트랙트 주소에 대해 합니다. 남은 승인의 회수는 운영자가 직접 합니다.

체인 상태를 읽기만 합니다. 트랜잭션을 만들거나 보내지 않고, 점검 대상 주소로는 `eth_call`을 보내지 않습니다. 쓰는 RPC 메서드는 `eth_blockNumber`, `eth_getLogs`, `eth_getCode`, `eth_call`(토큰과 spender의 view 함수만), `eth_getBlockByNumber`입니다.

## 하는 일

1. topic1이 대상 주소인 `Approval` 로그를 모읍니다. Etherscan API v2 getLogs를 쪽 단위로 읽고, 키가 없거나 키가 그 체인을 받지 않으면 RPC `eth_getLogs`를 블록 구간으로 나눠 읽습니다.
2. ERC-20 로그를 (토큰, spender) 쌍으로 묶습니다. owner만 인덱싱하고 spender와 값을 data에 넣는 변형도 읽습니다. topic0이 같은 ERC-721 Approval(토픽 4개)은 뺍니다.
3. 각 쌍의 현재 `allowance(owner, spender)`를 Multicall3로 한 블록에서 읽고 0보다 큰 것만 남깁니다. 읽지 못한 쌍은 따로 보여 줍니다.
4. 남은 쌍마다 토큰 심볼과 소수 자릿수, 토큰 소스 검증 여부, spender 종류(EOA 또는 컨트랙트)와 검증 여부, spender 배포 시점, 마지막 Approval 트랜잭션과 시각을 붙입니다.
5. 아래 표시를 달고 위험 점수가 높은 순으로 정렬합니다. 괄호 안은 표에 나오는 이름과 점수입니다.

- `spender_is_token_contract` (Spender is a token contract, 40): spender 자체가 토큰 컨트랙트입니다. `totalSupply()`, `balanceOf(owner)`, `decimals()`가 모두 32바이트 값을 돌려주면 토큰으로 봅니다. 2026년 6월 jaredfromsubway.eth 사고의 형태입니다.
- `spender_unverified` (Unverified spender, 30): spender 소스가 Etherscan에서 검증되지 않았습니다. 프록시는 구현 컨트랙트까지 검증되어야 검증으로 봅니다.
- `recent_spender` (New spender (<30d), 20): spender가 30일 안에 배포되었습니다.
- `unlimited` (Unlimited, 10): 승인액이 2^255 이상입니다. 최대값에서 조금 쓰인 무제한 승인도 여기에 듭니다.
- `token_unverified` (Unverified token, 5): 토큰 소스가 검증되지 않았습니다.

spender가 EOA이면 표시는 없지만 25점을 더합니다. Etherscan 정보가 없으면 검증과 배포 시점은 알 수 없음으로 두고, 그것으로는 표시를 달지 않습니다.

## 실행

```sh
pnpm --filter @bay4/approvals run audit <주소> --chain ethereum
pnpm --filter @bay4/approvals run audit <주소> --chain arbitrum --json out.json
pnpm -s --filter @bay4/approvals run audit <주소> --json > out.json
```

- `run`을 꼭 넣습니다. `pnpm --filter @bay4/approvals audit`은 pnpm 자체 명령(의존성 보안 점검)으로 해석되어 `Unknown options: 'chain'` 오류가 납니다.
- `--chain`: ethereum, base, arbitrum, optimism, polygon, bsc (기본 ethereum). `--json [파일]`: 표 대신 JSON. 상대 경로는 명령을 친 폴더 기준입니다. 표준 출력으로 받을 때는 `pnpm -s`를 붙입니다.
- `--from-block`, `--to-block`: 로그 구간. 승인액은 항상 실행 시점의 최신 블록에서 읽습니다. `--rpc <URL>` 또는 `RPC_URL_<CHAIN>`: RPC 주소. `--no-etherscan`: 키가 있어도 Etherscan을 쓰지 않습니다.
- 키: CLI만 `ETHERSCAN_API_KEY` 환경 변수를 읽고, 없으면 로컬 개발용으로 저장소 옆 `../scan2026/.env`의 같은 이름 줄을 읽습니다(`ETHERSCAN_ENV_FILE`로 경로 변경). 키는 출력하거나 파일에 쓰지 않고 오류 문구에서도 지웁니다.

라이브러리(`src/index.ts`)는 `node:` 모듈과 환경 변수를 쓰지 않아 브라우저에서도 돌아갑니다(esbuild `platform=browser` 번들로 확인). 키는 `auditApprovals({ chain, owner, etherscanApiKey })`로 넘기고, 없으면 RPC로 읽습니다.

키가 없을 때(2026-12-02 확인):

- 이 키(무료 요금제)로는 여섯 체인 가운데 Ethereum, Arbitrum, Polygon만 Etherscan이 받습니다. Base, Optimism, BSC는 RPC로 로그를 읽고, 검증과 배포 시점은 알 수 없음으로 나옵니다.
- RPC로 읽을 때 `--from-block`이 없으면 최근 블록만 봅니다. 기본 구간과 2026-12-01 기준 시간 폭: Ethereum 1만 블록(약 33시간), Base 1만 블록(약 36분), Polygon 1만 블록(약 4시간), 이 셋은 drpc로 100블록씩. Arbitrum 100만 블록(약 3.4일), Optimism 100만 블록(약 23일), 이 둘은 공식 RPC로 1만 블록씩. BSC 10만 블록(약 12.6시간), thirdweb으로 1천 블록씩. 이때 결과의 `logWindow`가 `recent_default`이고 경고 줄이 붙습니다. 공개 RPC는 주소 없는 `eth_getLogs`를 좁은 구간으로만 받으므로, 전체 기록은 Etherscan 키나 자기 RPC로 봅니다.

## 실측: Uniswap V2 Router02

`0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D`, Ethereum, Etherscan 경로. 로그 구간은 블록 0부터 26538565까지, 승인액은 블록 26538568에서 읽었습니다(2026-12-01 23:35 UTC).

- Approval 로그 38,238줄, 모두 사용 (owner만 인덱싱한 변형 4줄 포함)
- (토큰, spender) 쌍 628개: 살아 있는 승인 566개, 0인 승인 61개, `allowance()`가 되돌려진 쌍 1개
- 살아 있는 566개 가운데 spender가 EOA인 것 332개
- 표시: Unlimited 309, Spender is a token contract 84, Unverified spender 30, Unverified token 26, New spender (<30d) 0
- 요청 수: Etherscan 346회, RPC 434회, 3분 8초

Router02의 검증 소스에는 approve를 부르는 곳이 없습니다(`permit`은 `msg.sender`가 owner이고, `TransferHelper.safeApprove`는 정의만 있습니다). 같은 날 앞선 실행(승인액 블록 26538458)의 살아 있는 승인에서 마지막 Approval 트랜잭션 21건을 골라 `to`를 보니 12건은 컨트랙트 생성 트랜잭션, 7건은 Router02로 보낸 트랜잭션, 2건은 다른 주소로 보낸 트랜잭션이었습니다. 이 승인들은 Router02가 내준 것이 아니라 토큰 코드가 Router02를 owner로 기록한 것으로 보입니다.

다른 체인(2026-12-01 23:32부터 23:58 UTC 사이):

- Etherscan 경로: Arbitrum의 1inch AggregationRouterV6 `0x111111125421cA6dc452d289314280a0f8842A65`는 로그 27,299줄, 쌍 186개, 살아 있는 승인 2개. Polygon의 QuickSwap 라우터 `0xa5E0829CaCEd8fFDD4De3c43696c57F7D7A678ff`는 로그 45줄, 쌍 30개, 살아 있는 승인 20개.
- 키 없는 RPC 경로: 여섯 체인 모두 최근 블록의 실제 Approval 한 건을 골라 `--no-etherscan`으로 그 블록을 점검했고, 로그가 잡히고 승인액을 읽었습니다. 같은 1inch 주소의 Base, Optimism, BSC 기본 구간 점검은 로그 0줄이었고 152초, 54초, 189초가 걸렸습니다.

## 확인하지 않는 것

- Approval 이벤트 없이 allowance를 바꾸는 토큰. 로그에 없으면 찾지 못합니다.
- RPC로만 읽은 경우 기본 구간 밖의 오래된 승인 (`logWindow: recent_default`).
- Permit2 같은 승인 관리 컨트랙트 안의 내부 allowance. Permit2에 준 ERC-20 승인 자체는 나옵니다.
- NFT 승인(ERC-721 `approve`, `setApprovalForAll`)과 ERC-1155.
- spender가 실제로 안전한지. 표시는 단서일 뿐 판정이 아닙니다.
- 마지막 승인 트랜잭션은 마지막 Approval 이벤트입니다. `transferFrom` 때도 Approval을 내는 토큰은 그 사용 트랜잭션이 나옵니다.
- 토큰 판별은 함수 세 개의 응답만 봅니다. 어떤 호출에도 32바이트를 돌려주는 fallback이 있으면 토큰으로 잡히고, Uniswap V2 페어 같은 LP 토큰도 토큰으로 봅니다.
- 과거 시점의 승인액(`--to-block`은 로그 구간만 바꿉니다)과 금액 가치.

## 테스트

`pnpm --filter @bay4/approvals test`. `test/fixtures/`는 2026-12-01에 Etherscan과 eth.drpc.org에서 기록한 응답, 그리고 앞선 Router02 실행(승인액 블록 26538458)에서 뽑은 승인 4건입니다. `run record-fixtures <audit.json>`은 owner만 인덱싱한 변형 4줄을 뺀 파일을 다시 기록하고, 그러면 테스트 기대값도 고쳐야 합니다.
