# Under the Hood 시연 개발 스펙

2026년 12월 2일 · BAY 3조 · 발표 12월 3일(목) 저녁 · 빌드 마감 12월 3일(목) 저녁 전

원고 4장의 세 도구를 발표에서 링크(QR)로 열어 보여 주는 시연 사이트와, 사이트 뒤에서 데이터를 만드는 도구를 정한다. 설계의 근거는 원고 4.1.3, 4.1.4, 4.2.1, 4.2.2이고, 디자인은 BAY 3조 디자인 시스템(어두운 바탕, Paperlogy, 강조색 하나, 각진 상자)을 따른다.

## 0. 공통

### 저장소 구조

```
bay4-under-the-hood/
  packages/losscap/   손실 상한 계산 코어 (완료, 테스트 20개)
  dvn-grade/          A: 수집기, 등급 규칙, 결과 JSON
  snap/               B: MetaMask Snap
  site/               D: 시연 사이트 (Vite + React + TypeScript)
  docs/               스펙, 플랜, 데이터룸 원본
```

### 데이터 계약

각 도구는 결과를 `site/public/data/` 아래 JSON 하나로 낸다. 사이트는 이 파일만 읽는다. 그래서 A, B, C가 서로 기다리지 않는다.

| 파일 | 만드는 쪽 | 읽는 페이지 |
| --- | --- | --- |
| `dvn-operators.json` | dvn-grade (공개 항목 + 온체인 서명 요건) | /dvn |
| `dvn-kelp.json` | dvn-grade 수집기 (Kelp 경로 메시지와 지표) | /dvn |
| (없음, 계산은 브라우저) | packages/losscap | /snap |
| `bot-check.json` | C 점검 도구 (팀) | /bot |

### 디자인 규칙 (디자인 시스템에서)

- 바탕 `#121212`, 카드 `#1A2333`, 상자 `#161C28`, 선 `#2A3650`, 진한 선 `#4A5A75`
- 글자 세 단계: `#E6F1FD`(본문), `#B8C7DB`(보조), `#8FA3BF`(출처, 라벨)
- 강조색은 `#129AF0` 하나. 켜짐, 통과, 확인 버튼은 `#0A61E7` 면에 흰 글자
- 좋고 나쁨을 빨강과 초록으로 나누지 않는다. 회색(미공개, 비활성)과 accent(공개, 작동)로 나눈다
- 둥근 모서리, 그라데이션, 그림자, 이모지 없음. 단계 번호 원만 둥글다
- 화면 문장은 짧은 해라체, 숫자에는 단위와 기준일, 출처 줄은 왼쪽 아래
- 용어: 검증자(DVN만), 손실 상한, 비공개 경로, Snap, 봇 운영자
- 원문을 확인하지 못한 숫자는 화면에 넣지 않는다

## A. 검증자 등급 (`dvn-grade/`, 페이지 `/dvn`)

### 목표

사고 전날(2026-04-17)과 지금(2026-12-01)의 LayerZero Labs 검증자를 같은 기준으로 나란히 보여 주고, 앱 주소를 넣으면 그 앱 경로의 검증자 구성과 등급을 보여 준다.

### A1. 공개 항목 (입력: `dvn-grade/research/disclosures.json`)

운영자마다 날짜별 스냅샷(2026-04-17, 2026-12-01)에 여섯 항목을 둔다.

| 항목 키 | 화면 이름 | 핵심 항목(등급 0 판정) |
| --- | --- | --- |
| `rpcProviders` | RPC 업체와 합의 방식 | 예 |
| `failover` | 합의 실패 시 동작 | 예 |
| `keyCustody` | 서명 키 보관 | 예 |
| `client` | 클라이언트 | 아니오 |
| `cloudRegion` | 클라우드와 운영 지역 | 아니오 |
| `soloPolicy` | 단독 검증 정책 | 아니오 |

각 항목은 `{status: "disclosed"|"undisclosed", value, source, date, quote}`. 근거 없는 항목은 미공개다.

### A2. 온체인 서명 요건 (입력: `research/onchain.json`의 `dvns`)

검증자 컨트랙트의 서명자 수와 필요 서명 수. 4월 시점 값은 아직 못 읽었으므로 "2026-12-01 조회"로 표시한다.

### A3. 등급 규칙 (`dvn-grade/src/grade.ts`, 테스트 필수)

원고 4.1.3 ⑤를 그대로 코드로 옮긴다. 입력은 운영자 하나와 기준일.

- 등급 0: 핵심 항목 중 하나라도 미공개, 또는 필요 서명 수 1 이하
- 등급 1: 핵심 항목 모두 공개, 서로 다른 업체 RPC 3곳 이상 합의, 합의 실패 시 확인 중단, 필요 서명 수 2 이상
- 등급 2: 등급 1 충족, 단독 필수 검증 거부, 클라이언트 2종 이상, 최근 90일 이상 확인 없음

출력: `{grade, unmet: [{rule, item, why}], items: [{key, status, value, source, date}]}`. 화면은 등급 숫자보다 `unmet`과 항목별 상태를 먼저 보여 준다(조사 결과 전원 등급 0이기 때문).

판정에 필요한 해석(공개 문장에서 "3곳 이상", "실패 시 중단", "2종 이상"을 읽는 부분)은 `disclosures.json`의 문장을 사람이 읽고 `dvn-grade/data/interpretations.json`에 근거 문장과 함께 적는다. 코드가 문장을 추측하지 않는다.

### A4. Kelp 경로 수집기 (`dvn-grade/src/collect-kelp.ts`)

대상 경로: Unichain(eid 30320, OApp `0xc3ea…9f58`)에서 이더리움(eid 30101, OApp `0x85d4…8ef3`)으로 가는 rsETH 경로.

수집 범위:

1. Unichain 송신 쪽 nonce 290~309: `outboundNonce` 이진 탐색으로 각 nonce가 생긴 블록을 찾고, 그 블록의 `PacketSent` 로그에서 헤더와 `payloadHash = keccak256(guid ++ message)`를 계산한다.
2. 이더리움 수신 쪽: 각 nonce의 송신 시각부터 2시간 안의 `ReceiveUln302` `PayloadVerified` 로그(인덱스 없음, topic0과 주소로 조회)에서 헤더의 수신 앱과 nonce가 맞는 것을 고른다. 검증자, 시각, 블록, 트랜잭션, `proofHash`(=payloadHash)를 저장한다.
3. 사고 구간(이더리움 블록 24907812~24908556)의 Kelp 경로 `PayloadVerified`를 따로 모은다(위조 nonce 308, 309).
4. 경로 설정 변화: `getUlnConfig(0x85d4…, 30320)`를 블록 22179963, 22179964, 24908274, 24941884, latest에서 읽는다.

대조 규칙(조사에서 나온 함정 반영):

- 헤더(nonce, srcEid, sender, dstEid, receiver)만으로 짝짓지 않는다. 확인 시점에 출발 체인의 `outboundNonce`가 그 nonce보다 작으면 `no_source`, 송신 기록은 있는데 payloadHash가 다르면 `hash_mismatch`, 같으면 `normal`.

지표(경로 하나, 검증자별):

- 배정 수(설정의 필수 검증자 기준), 확인 수, 가동률, 확인 지연 중앙값과 90백분위(초), 이상 확인 목록

출력 `site/public/data/dvn-kelp.json`:

```json
{
  "asOf": "2026-12-01",
  "pathway": { "srcEid": 30320, "dstEid": 30101, "srcOApp": "0x…", "dstOApp": "0x…", "receiveLib": "0x…" },
  "configHistory": [{ "label": "사고 당시", "block": 24908274, "time": "…", "confirmations": 42, "requiredDVNs": ["0x…"], "optionalDVNs": [], "optionalThreshold": 0 }],
  "messages": [{ "nonce": 307, "src": { "block": 0, "time": "…", "tx": "0x…", "payloadHash": "0x…" }, "verifications": [{ "dvn": "0x…", "block": 0, "time": "…", "tx": "0x…", "payloadHash": "0x…", "confirmations": 42 }], "classification": "normal" }],
  "metrics": [{ "dvn": "0x…", "name": "LayerZero Labs", "assigned": 20, "verified": 20, "uptime": 1.0, "latencyMedianSec": 0, "latencyP90Sec": 0, "anomalies": [{ "nonce": 308, "kind": "no_source", "tx": "0x…", "time": "…" }] }],
  "sources": ["명령 또는 URL"]
}
```

RPC: 과거 상태는 `https://eth.drpc.org`, `https://unichain.drpc.org`(무료, 로그는 100블록 단위). 로그 대량 조회는 Etherscan API v2(chainid 1, 130). 같은 값을 두 출처에서 맞춰 보는 "RPC 2곳 교차 조회"는 사고 구간 로그에 한해 drpc와 Etherscan을 대조한다.

### A5. 화면 `/dvn`

1. 머리: eyebrow "4.1 검증자 등급", 주장 한 줄 "운영 방식을 확인할 수 없는 검증자를 미공개로 드러낸다"
2. 사고 전날과 지금: LayerZero Labs 두 열 비교. 항목 여섯 줄, 각 줄에 미공개(회색 칩) 또는 공개(accent 칩)와 근거 문장, 출처 링크. 바뀐 줄 표시. 아래에 등급과 못 채운 요건
3. Kelp 경로 기록: 설정 변화 타임라인(기본값 → 1/1 → 사고 → 4-of-4), 메시지 표(nonce, 송신 시각, 확인 시각, 지연, 분류). nonce 308, 309가 `no_source`로 표시되는 장면이 핵심
4. 검증자 목록: 운영자별 등급, 서명 요건, 공개 항목 수
5. 조합 점검: 앱 주소와 출발 eid를 넣으면 브라우저가 이더리움 RPC로 `ReceiveUln302.getUlnConfig`를 불러 필수/선택 검증자, 각 등급, 같은 클라우드나 RPC 업체를 쓰는지(공개된 범위에서) 보여 준다. 예시 버튼: Kelp 경로
6. 출처 줄

### A 완료 기준 (원고 스펙과 1:1)

- [x] 선택한 경로에서 검증자별 지표 표가 나온다 → 3, 4 (Kelp 경로 nonce 290~309, 12/2)
- [x] LayerZero Labs 검증자의 사고 보고서 공개 전과 후 등급이 항목별 근거와 함께 나란히 나온다 → 2 (12/2)
- [x] 앱 주소를 넣으면 경로별 현재 설정과 검증자 등급이 나온다 → 5 (Kelp 예시로 브라우저에서 확인, 12/2)

## B. 손실 상한 Snap (`snap/`, 페이지 `/snap`, `/snap/demo`)

### 목표

스왑 서명 직전에 MetaMask 서명 화면에 손실 상한을 띄운다. 계산은 `packages/losscap`(완료)을 쓴다.

### B1. Snap 패키지

- `@metamask/snaps-sdk` JSX, `@metamask/snaps-cli`로 빌드, 로컬 서버 `http://localhost:8080`
- 권한: `endowment:transaction-insight`(allowTransactionOrigin false), `endowment:ethereum-provider`. 네트워크 권한 없음
- `onTransaction`: `readSwapInsight(tx, ethCall)`. `ethCall`은 `ethereum.request({method: 'eth_call', params: [{from, to, data}, 'latest']})` (서명자를 `from`으로 넣는다. 일부 V4 훅이 호출자를 확인한다)
- 범위 밖 거래: `null` → "Not a supported Uniswap swap. Loss cap not shown." 한 줄
- 패널: 제목 "Sandwich loss cap", 행 네 개(Slippage tolerance, Expected output, Minimum output, Max loss), 입력 토큰 기준 환산("≈ X TOKEN"), 권고 한 줄("Lower the slippage tolerance or use a private RPC to reduce exposure.")
- 경고: `capBps >= 200`(2%)이면 `severity: "critical"`. 기준값은 상수 하나로 두고 회의에서 바꾼다
- 테스트: `@metamask/snaps-jest`로 범위 밖 거래, 2.2 예시 패널, 경고 기준

### B2. 시연용 스왑 페이지 `/snap/demo` (발표 노트북 전용)

- MetaMask Flask 연결, "Snap 설치" 버튼(`wallet_requestSnaps` `local:http://localhost:8080`)
- 체인: anvil 메인넷 포크(`http://127.0.0.1:8545`, chainId 1)
- 스왑: ETH → USDC, 입력 10 ETH, 허용 범위 선택(0.5%, 1%, 3%). `Router02.getAmountsOut`으로 견적을 받고 `amountOutMin = 견적 × (1 - 허용 범위)`로 `swapExactETHForTokens`를 보낸다
- `snap/scripts/fork.sh`: `anvil --fork-url https://eth.drpc.org --chain-id 1`

### B3. 계산기 `/snap`

- 실제 풀 조회: Uniswap V2 USDC/WETH 풀 잔고를 이더리움 RPC로 읽는다. 기준 블록과 시각을 표시
- 입력: 보내는 수량, 허용 범위. 출력: 예상 수령량, 최소 수령량, 손실 상한(출력 토큰, 입력 토큰 환산), 비율
- 원고 2.2 예시 버튼(1,000 ETH, 3,000,000 USDC 풀, 수수료 제외 0.1 ETH)
- Snap 서명 화면 캡처 자리(발표 전 노트북에서 찍어 넣는다)

### B 완료 기준

- [x] 2.2 예시에서 손실 상한 0.1 ETH, 약 300 USDC (단위 테스트)
- [ ] 포크 환경에서 스왑에 서명할 때 Snap 패널에 손실 상한이 나타난다 (snaps-jest 통과, 12/2. Flask 노트북 확인은 OPEN)
- [ ] 기준을 넘는 거래에서 서명 전 경고창이 뜬다 (snaps-jest에서 2%, 5%는 critical, 1%는 아님 확인, 12/2. Flask 확인은 OPEN)

## C. 봇 자가 점검 (`/bot`)

### 목표

원고 4.2.2의 점검 방식을 화면으로 설명하고, 팀이 만든 점검 결과(`bot-check.json`)가 있으면 그대로 보여 준다.

- 점검 도구 자체(포크 재현과 세 가지 점검)는 팀원이 만든다. 이번 빌드에서 Claude는 실제 봇에 공격 거래를 재현하는 코드는 만들지 않는다(Anthropic 안전 정책).
- 사이트는 점검 결과 파일이 없으면 방식 설명과 "점검 결과 준비 중"만 보여 준다. 가짜 결과를 만들지 않는다.

`bot-check.json` 형식(팀 도구가 맞춰 낼 것):

```json
{ "cases": [{ "name": "…", "bot": "0x…", "forkBlock": 0, "checks": [{ "kind": "access_control|callback|approvals", "verdict": "pass|fail|info", "evidenceTx": "0x…", "balanceDelta": "…", "items": [] }], "sources": ["…"] }] }
```

### C 완료 기준

- [ ] 원고 2.4.2 사례에서 접근 제어 점검이 "검사 부재"로 판정하고, 재현 거래와 잔고 변화를 보여 준다 (팀)
- [ ] jaredfromsubway.eth 사례에서 공격 직전 시점의 남은 승인 목록이 나온다 (팀)
- [ ] 정상적으로 보호된 봇 하나에서 접근 제어 점검이 통과한다 (팀)
- [x] 사이트 `/bot`이 결과 파일을 읽어 보여 준다 (파일 없을 때 화면 확인, 12/2)

## D. 시연 사이트 (`site/`)

- Vite + React + TypeScript, 라우트 `/`, `/dvn`, `/snap`, `/snap/demo`, `/bot`
- 글꼴: Paperlogy 300, 400, 600을 사이트에 포함
- 첫 화면: 표지("Under the Hood"), 세 도구 카드, 발표 순서대로
- 반응형: 노트북 1440px 기준, 휴대폰 400px에서도 깨지지 않게(QR로 여는 청중 대비)
- 배포: Vercel 개인 계정(Henry 확인 후). QR은 Henry가 만든다
- 오프라인 대비: `pnpm --filter site build && pnpm --filter site preview`로 노트북에서도 연다

### D 완료 기준

- [x] 배포한 링크에서 페이지들이 열리고 발표 전까지 유지된다 (https://under-the-hood-bay.vercel.app, Vercel 개인 공간 bay 팀, 12/2. 다시 올리기: `pnpm --filter site build && cp site/vercel.json site/dist/ && vercel link --yes --project under-the-hood-bay --scope bay-bc52 --cwd site/dist && rm -f site/dist/.env.local && vercel deploy --prod --yes --cwd site/dist --scope bay-bc52`)
- [x] 각 페이지가 해당 도구의 결과를 보여 준다 (배포 주소에서 여섯 페이지 모두 실제 체인 읽기까지 확인, 12/2)
- [ ] 슬라이드에 링크(QR)가 들어간다 (Henry)

## P. 실전 도구 (12/2 Henry 요청)

Henry 요청(12/2): 발표 자료가 아니라 따로 쓸 수 있는 실전 도구로 만든다. 위 A~D의 줄은 그대로 둔다. 아래는 더해진 범위다.

### P-A. OApp 검증자 설정 점검기 (`packages/lzcheck`, 페이지 `/dvn`)

- 입력: 체인과 OApp 주소(또는 프로젝트 이름). 출력: peer가 있는 모든 체인의 받는 설정과 보내는 설정, 판정(위험, 확인 불가, 주의, 참고, 정보)
- 자료: LayerZero metadata API에서 체인, 컨트랙트, 공개 RPC, 검증자 이름. 등급은 `dvnrules` 공개 항목 자료
- CLI(`pnpm --filter @bay4/lzcheck check`)와 웹이 같은 엔진을 쓴다. 읽기 전용

- [x] CLI가 임의의 OApp 주소에서 peer를 모두 찾고 양쪽 설정을 읽는다 (Kelp 어댑터 1곳, USDT0 4곳, Stargate 54곳 중 53곳, 12/2)
- [x] 규칙 단위 테스트: 단독 검증자, 기본값, 방향별 짝 맞춤, 확인 블록 부족, 닫힌 경로, 관리 키 (17개 통과, 12/2)
- [x] 웹 `/dvn`에서 같은 점검이 브라우저로 돌고 결과가 경로별로 쌓인다 (USDT0, Stargate 54곳, 12/2)
- [x] 다른 체인을 가리키는 RPC는 쓰지 않고 "확인 불가"로 남긴다 (Somnia 메타데이터 RPC가 테스트넷, 12/2)
- [x] 1/1 경로가 실제로 "위험"으로 나온다: `--block 24908274`(Kelp 사고 당시)에서 Unichain→Ethereum이 LayerZero Labs 단독으로 위험, 종료 코드 1 (12/2)

### P-A2. 경로 수집기 일반화 (`dvn-grade`)

- [x] 임의의 경로(출발 체인, 도착 체인, OApp, nonce 범위)에서 검증자별 확인 시간과 이상을 모은다 (Arbitrum→Ethereum Kelp `--last 10`: 40건 모두 정상, 중앙값 27초, 12/2. 테스트 33개 통과)
- [x] `--preset kelp`가 기존 `dvn-kelp.json`을 다시 만든다 (메시지, 확인, 분류, 지표 동일. 시간에 따라 바뀌는 값만 다름, 12/2)

### P-A3. 온체인 행동 지표 (`dvn-grade`, 페이지 `/dvn/grades`)

공개 항목 등급은 전원 0이라 운영자 사이 차이가 드러나지 않는다. 온체인에서 읽히는 행동으로 보탠다.

- [x] 등급 대상 운영자의 검증자 컨트랙트를 활성 EVM 체인 전부에서 읽어 `quorum()`, `signerSize()`를 모은다 (`signers`, 508개 중 495개, 99개 체인, 12/3). 결과: Nethermind(Twinstake) 1-of-2, Deutsche Telekom 1-of-1, Canary 1-of-1이 모든 체인에서 서명 하나로 확인한다. 체인별 값은 이더리움과 같다
- [x] 서명자, 필요 서명 수 변경 이력(UpdateSigner, UpdateQuorum)을 체인별로 읽는다 (Nodit searchEvents, `NODIT_API_KEY`, 7개 체인. Kaia는 Nodit 색인에서 못 찾음, 12/3). 결과: LayerZero Labs 마지막 서명자 변경 2026-05-08, Nethermind 2026-10-15, Canary 2026-11-30. Horizen, Google, Deutsche Telekom은 배포 후 변경 없음. Nodit RPC의 eth_getLogs는 1,000블록 제한이라 이력에 쓰지 않는다
- [x] 서명 키 재사용: `getSigners()`와 UpdateSigner 이벤트에서 나온 주소 15개를 모든 컨트랙트에 `signers(addr)`로 Multicall3 한 번에 대조한다 (12/3). 결과: 운영자마다 모든 체인에서 같은 키로 서명한다(LayerZero Labs 키 3개가 91개 체인, Canary 키 1개가 87개 체인, Deutsche Telekom 키 1개가 49개 체인). 두 운영자가 같은 키를 쓰는 경우는 없다. Google은 배포 때 넣은 서명자만 있고 `getSigners()`가 없어 읽을 수 없다
- [x] 경로 기록 여러 개를 모아 검증자별 지연과 "같은 메시지의 첫 확인 대비 늦음"을 낸다 (`latency`, 12/3)
- [x] 경로 수집기가 `NODIT_API_KEY`가 있으면 노딧 RPC를 먼저 고르고 로그를 1,000블록 단위로 읽는다(공개 RPC는 100블록). 기록에 남는 RPC 주소의 키는 `<key>`로 가린다 (12/3)

### P-B. 손실 상한 Snap 실전판 (`snap/`)

- [x] Uniswap Universal Router(V2, V3 exact-in)를 읽는다 (losscap 50, snap 12 테스트. 메인넷 실제 거래 37건 중 27건 정확 일치, 7건 10bps 안, 12/2)
- [x] Uniswap V4 exact-in을 읽는다 (메인넷 최근 UR 거래 393건 중 344건 계산, 같은 블록 첫 스왑 231건 중 230건이 실제 수령액과 wei 단위 일치. losscap 69, snap 15 테스트, 12/2. L2 V4는 주소와 견적 호출만 확인)
- [x] Ethereum, Base, Arbitrum, Optimism, Polygon에서 동작한다 (주소 23개 온체인 검증, 체인별 견적 호출 확인. L2는 합성 테스트만, 실제 거래 재현은 이더리움만, 12/2)
- [ ] npm에 올릴 수 있는 상태다. 실제 게시는 Henry 확인 후 (OPEN)

### P-C. 남은 승인 점검기 (`approvals/`)

- [x] 임의의 컨트랙트 주소에서 아직 살아 있는 ERC-20 승인을 모두 찾고 위험 표시를 붙인다 (Uniswap V2 Router02 전체 이력: 로그 38,238건, 살아 있는 승인 566건. 키 없이는 최근 블록만, Base/OP/BSC는 무료 키로 전체 이력 불가, 12/2. 테스트 53개)
- [x] CLI와 웹 페이지 (웹 `/approvals`에서 키 없이 브라우저로 끝까지 실행 확인, 12/2)
- 위 C의 접근 제어, 콜백 재현 줄은 팀 몫으로 그대로 OPEN이다
