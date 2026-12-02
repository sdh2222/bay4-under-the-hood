# 손실 상한 Snap

Uniswap 스왑에 서명하기 전에 MetaMask 서명 화면에 샌드위치 손실 상한(예상 수령량 - 최소 수령량)을 띄웁니다. 계산은 `packages/losscap`이 합니다. 화면 문구는 영어입니다.

- 허용 범위가 2% 이상이면 서명 전 경고(`severity: critical`)를 띄웁니다. 기준값은 `src/panel.tsx`의 `WARN_BPS`입니다. 이 경고 모달은 지금 MetaMask Flask에서만 뜹니다. 일반 MetaMask에서는 패널만 보입니다.
- 네트워크 권한이 없습니다. 체인 조회는 지갑의 `eth_call`로만 합니다.

## 지원 범위

- 네트워크: Ethereum, Base, Arbitrum, Optimism, Polygon. 다른 네트워크의 거래에는 `Chain not supported (eip155:N).` 한 줄을 띄웁니다.
- Uniswap V2 Router02로 바로 보내는 입력 고정 스왑. 다섯 네트워크 모두 각자의 Router02를 씁니다.
- Uniswap Universal Router `execute(commands, inputs[, deadline])`
  - `V2_SWAP_EXACT_IN`(0x08), `V3_SWAP_EXACT_IN`(0x00, 여러 홉 경로 포함)
  - `V4_SWAP`(0x10) 안의 `SWAP_EXACT_IN_SINGLE`, `SWAP_EXACT_IN`(여러 풀 경로), 그 앞뒤의 `SETTLE`, `SETTLE_ALL`, `TAKE`, `TAKE_ALL`, `TAKE_PORTION`. V4는 2.x 라우터에만 있습니다(1.2의 0x10은 다른 명령입니다). 2.0과 2.1.1 이후는 V4 파라미터 구조가 달라서 라우터 버전에 맞춰 읽습니다.
  - 그 앞뒤의 `WRAP_ETH`, `UNWRAP_WETH`, Permit2 명령, `SWEEP`, 인터페이스 수수료(`PAY_PORTION`, `PAY_PORTION_FULL_PRECISION`), 분할 경로, V2·V3·V4가 섞인 경로
  - 라우터 1.2, 2.0, 2.1.1, 2.1.2, 2.2.0(2.2.0은 Ethereum, Base만)
- 예상 수령량: V2 구간은 그 체인 Router02의 `getAmountsOut`, V3 구간은 QuoterV2의 `quoteExactInput`, V4 구간은 V4Quoter의 `quoteExactInputSingle`/`quoteExactInput`을 `eth_call`로 부릅니다. 인터페이스 수수료는 뺍니다. 최소 수령량은 거래에 걸린 확인(스왑의 최소값, `TAKE_ALL`, `UNWRAP_WETH`, `SWEEP`) 가운데 가장 강한 값입니다.
- V4는 네이티브 코인을 `address(0)`으로 다룹니다. 이 Snap도 이를 WETH가 아닌 ETH(Polygon은 POL)로 표시합니다. 사용자가 실제로 받는 형태를 따릅니다. V4에서 나온 ETH를 `WRAP_ETH`로 감싸 보내면 WETH로 표시합니다.
- 훅(hooks)이 있는 V4 풀도 견적을 냅니다. V4Quoter가 훅을 함께 실행하므로 패널에 `Pool has hooks; quote includes hook effects.` 한 줄을 더합니다.
  - 조회할 때 서명자 주소를 `eth_call`의 `from`으로 넣습니다. 스왑하는 주소를 확인하는 훅은 `from`이 없으면 `address(0)`을 보고 되돌리기 때문입니다. `docs/SPEC.md` B1은 `params: [{to, data}, 'latest']`로 적혀 있어 이 부분이 다릅니다.
  - 허용된 라우터만 받는 훅(`beforeSwap`에서 `Untrusted()`)은 V4Quoter를 거부합니다. 이때는 견적이 실패하고 `Quote failed on a pool with hooks. Loss cap unavailable.`을 띄웁니다.
- 지원하지 않는 것: 출력 고정 스왑(V2, V3, V4 모두), 그 밖의 명령과 V4 액션. 이런 Universal Router 거래에는 `Universal Router route not supported (exact output or unknown command). Loss cap not shown.`을 띄웁니다.
- 전송할 때 세금을 떼는 토큰은 견적이 실제보다 커서 손실 상한이 크게 나옵니다.
- 주소와 각 주소를 확인한 방법은 `packages/losscap/src/chains.ts` 주석에 있습니다.

### 메인넷 표본으로 확인한 결과 (2026-12-02)

이더리움 메인넷의 연속된 약 75개 블록에서 Universal Router 거래 393건을 모아, 각 거래를 직전 블록 상태로 견적하고 영수증의 실제 수령량과 비교했습니다. 견적은 서명자 주소를 `from`으로 넣어 조회했습니다.

- 손실 상한을 계산한 거래: 344건(87.5%). V4를 지원하기 전에는 37건(9.4%)이었습니다.
- 훅이 V4Quoter를 거부해 계산하지 못한 거래: 29건(7.4%). 모두 `beforeSwap`에서 `Untrusted()`를 내는 훅입니다.
- 지원하지 않는 경로(출력 고정 스왑 등): 20건(5.1%).
- 계산한 344건 가운데 19건은 체인에서 실패한 거래여서 비교에서 뺐습니다. 남은 325건 모두 실제 수령량이 Snap이 보여 준 최소 수령량 이상이었습니다.
- 같은 블록에서 그 거래보다 먼저 같은 풀을 쓴 거래가 없던 231건 중 230건은 예상 수령량이 실제 수령량과 wei 단위까지 같았습니다. 7건은 ETH 잔고 변화에 다른 입금이 섞여 있어 call trace로 확인했습니다. 남은 1건은 전송 세금 토큰(ROCK, 실제가 9.4% 적음)입니다.
- 같은 블록에서 앞선 거래가 같은 풀을 먼저 쓴 94건은 직전 블록 상태가 이미 달라졌으므로 정확도 비교에서 뺐습니다.
- 325건 중 233건은 최소 수령량이 0이었습니다. 이 경우 손실 상한은 100%이고 서명 전 경고(critical)가 뜹니다.
- 받은 양은 토큰이면 영수증의 Transfer 로그로, ETH면 받는 주소의 잔고 변화(가스비를 더해 보정)로 쟀습니다.

Snap은 자기 네트워크를 따로 가집니다. 조회 전에 `eth_chainId`를 보고, 거래의 체인과 다르면 `wallet_switchEthereumChain`으로 바꿉니다. 바꾸지 못하면 조회하지 않고 한 줄만 띄웁니다. QuoterV2 주소가 Ethereum, Arbitrum, Optimism, Polygon에서 같아서, 다른 체인에서 읽으면 오류 없이 틀린 숫자가 나오기 때문입니다.

## 준비

- Node 24.9 이상, pnpm, Chrome의 MetaMask Flask, Foundry(anvil)
- 저장소 루트에서 `pnpm install`을 실행합니다.

## 빌드와 테스트

```sh
cd snap
pnpm build   # dist/bundle.js를 만들고 매니페스트 shasum을 고칩니다
pnpm test    # 빌드 후 snaps-jest 테스트를 돌립니다
```

snaps-jest가 쓰는 `@metamask` 패키지 일부가 ESM 전용이어서, 테스트는 Jest 30을 `--experimental-vm-modules`로 실행합니다. 그래서 Node 24.9 이상이 필요합니다.

## 로컬 서버

```sh
cd snap
pnpm serve   # http://localhost:8080
```

소스를 고치면서 볼 때는 `pnpm start`를 씁니다. 바뀔 때마다 다시 빌드합니다.

## 포크

```sh
cd snap
pnpm fork    # sh scripts/fork.sh 와 같습니다
```

메인넷을 포크해 `http://127.0.0.1:8545`(chainId 1)에 띄웁니다. Flask의 Ethereum 메인넷 네트워크에 RPC `http://127.0.0.1:8545`를 추가하고 그 RPC를 고릅니다. anvil이 출력하는 테스트 계정 하나를 Flask에 가져옵니다.

## Flask에 설치

1. `pnpm build` 후 `pnpm serve`를 띄워 둡니다. `dist/`는 저장소에 없으므로 먼저 빌드해야 합니다.
2. `/snap/demo`의 "Snap 설치" 버튼을 누릅니다. 버튼이 없으면 Flask가 켜진 탭의 콘솔에서 아래를 실행합니다.

```js
await ethereum.request({
  method: 'wallet_requestSnaps',
  params: { 'local:http://localhost:8080': {} },
});
```

3. 포크에서 Router02 스왑을 보내면 서명 화면에 손실 상한이 나옵니다. 소스를 고친 뒤에는 다시 빌드하고 Snap을 다시 설치합니다.

## npm 배포

아직 배포하지 않았습니다. 배포 전에 아래 네 가지를 먼저 정합니다.

1. **패키지 이름.** 지금 이름은 `@bay4/losscap-snap`입니다. 2026-12-02에 확인했을 때 npm에 `bay4` scope가 없었습니다. npm에서 `bay4` 조직을 만들거나, 다른 이름을 쓰려면 `package.json`의 `name`과 `snap.manifest.json`의 `source.location.npm.packageName`을 함께 바꿉니다. Snap ID는 `npm:<패키지 이름>`이 되고, 이름을 바꾸면 다른 Snap이 됩니다.
2. **저장소 주소.** `repository`에는 `https://github.com/sdh2222/bay4-under-the-hood`를 적어 두었지만, 이 저장소는 아직 원격이 없습니다. 공개할 실제 주소로 `package.json`의 `repository`를 고칩니다. 빌드하면 매니페스트의 `repository`가 같은 값으로 맞춰집니다. MetaMask 문서는 소스가 공개돼 있기를 요구합니다.
3. **버전.** `package.json`과 `snap.manifest.json`의 `version`이 같아야 합니다. 새 버전을 낼 때는 둘 다 올립니다.
4. **라이선스.** `license` 필드가 없습니다. 정해서 넣습니다.

그다음 순서는 이렇습니다.

```sh
pnpm install
pnpm --filter @bay4/losscap-snap test   # 빌드와 테스트
cd snap
pnpm build                              # 매니페스트 shasum을 마지막 빌드에 맞춥니다
npm pack --dry-run                      # 올라갈 파일을 확인합니다
npm login
pnpm publish                            # prepublishOnly가 한 번 더 빌드합니다
```

- `npm pack --dry-run`에는 `dist/bundle.js`, `images/icon.svg`, `snap.manifest.json`, `package.json`, `README.md`만 나와야 합니다.
- `npm publish` 대신 `pnpm publish`를 씁니다. `@bay4/losscap`은 번들에 들어가므로 devDependencies에만 있고, pnpm이 `workspace:*`를 실제 버전으로 바꿔 줍니다.
- pnpm은 커밋하지 않은 변경이 있으면 배포를 막습니다. 커밋한 뒤 배포합니다.
- `publishConfig.access`가 `public`이라 scope 패키지도 공개로 올라갑니다.
- 올린 뒤에는 Flask에서 [Snap Install Tester](https://montoya.github.io/snap-install-tester/)로 패키지가 제대로 설치되는지 확인합니다.

## 일반 MetaMask에 설치

이 Snap은 `endowment:transaction-insight`와 `endowment:ethereum-provider`만 씁니다. MetaMask 문서(Get allowlisted의 Open permissions)에 따르면 두 권한 모두 open permission이어서, allowlist에 오르지 않아도 일반 MetaMask 확장에 설치할 수 있습니다.

1. MetaMask 확장이 켜진 브라우저에서 아무 https 페이지를 열고, 개발자 도구 콘솔에서 아래를 실행합니다. 웹 페이지의 설치 버튼도 같은 요청을 보내면 됩니다.

```js
await window.ethereum.request({
  method: 'wallet_requestSnaps',
  params: { 'npm:@bay4/losscap-snap': {} },
});
```

2. MetaMask가 권한(거래 내용 보기, 지갑 RPC로 읽기)을 보여 주면 승인합니다. 특정 버전을 받으려면 `{ 'npm:@bay4/losscap-snap': { version: '0.1.0' } }`처럼 적습니다.
3. 지원하는 네트워크에서 스왑에 서명할 때 서명 화면에 Snap 패널이 나옵니다.

알아 둘 것:

- **경고 모달은 Flask 전용입니다.** `severity: critical`이 띄우는 서명 전 경고 모달은 지금 MetaMask Flask에서만 나옵니다(문서의 Transaction severity level 항목이 Flask 전용으로 표시돼 있습니다). 일반 MetaMask에서는 같은 숫자가 패널에만 나오므로, 2% 이상인지는 패널을 보고 판단해야 합니다.
- **디렉터리 등록은 막혀 있습니다.** MetaMask Snaps Directory(snaps.metamask.io)에 올리려면 allowlist 신청이 필요한데, 문서에 2026-11-30부터 외부 개발자의 새 Snap 신청을 멈췄다고 적혀 있습니다. 당분간은 위의 `wallet_requestSnaps`로 직접 설치하게 해야 합니다.
- **`/snap/demo`의 설치 버튼**은 로컬 개발용 `local:http://localhost:8080`을 씁니다. 배포본을 설치하게 하려면 사이트에서 Snap ID를 `npm:@bay4/losscap-snap`으로 바꿔야 합니다.
- **지갑이 여러 개면** `window.ethereum`이 MetaMask가 아닐 수 있습니다. 다른 지갑 확장을 끄고 시도합니다.
- **네트워크 전환.** Snap이 자기 네트워크를 거래의 체인으로 바꾸려면 그 네트워크가 MetaMask에 등록돼 있어야 합니다. 없으면 MetaMask가 4902 오류를 돌려주고 Snap은 한 줄만 띄웁니다. MetaMask 확장 소스(main 브랜치, `switch-ethereum-chain.ts`)에서는 Snap이 보낸 전환을 확인 창 없이 자동 승인합니다(`autoApprove: isSnapId(origin)`). 실제 지갑에서 돌려 보지는 않았고, snaps-jest 시뮬레이터에서만 확인했습니다.
