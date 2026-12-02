import { encodeFunctionData, formatUnits, isAddress, parseEther, toHex } from 'viem';
import { quote, type WalletRpc } from '../shared/analyzer';
import { calculateLoss, exceedsWarningThreshold } from '../shared/loss';
import { FORK_CHAIN_ID, ROUTER, USDC, WARNING_BPS, WETH, swapAbi } from '../shared/router';
import './style.css';

const app = document.querySelector<HTMLDivElement>('#app');
if (!app) throw new Error('App root not found');

app.innerHTML = `
  <main class="demo-page">
    <section class="wallet" aria-labelledby="swap-title">
      <div class="wallet-caption">서명 전 손실 상한</div>
      <div class="wallet-body">
        <h1 id="swap-title">USDC → ETH 스왑</h1>
        <form id="swap-form">
          <div class="form-controls">
            <label>시연 모드
              <select id="mode">
                <option value="example">원고 2.2 예시</option>
                <option value="fork">Anvil 포크 거래</option>
              </select>
            </label>
            <label id="amount-field" hidden>보내는 ETH <input id="input-amount" value="0.01" inputmode="decimal"></label>
            <label>허용 범위 (%) <input id="slippage" type="number" value="1" min="0" max="100" step="0.01" required></label>
          </div>
          <dl class="swap-details">
            <dt>보내는 금액</dt><dd id="sent">—</dd>
            <dt>예상 수령량</dt><dd id="expected">—</dd>
            <dt>최소 수령량</dt><dd id="minimum">—</dd>
          </dl>
          <section class="loss-card">
            <h2>샌드위치 점검 · 미리보기</h2>
            <p class="loss-label">손실 상한</p>
            <div class="loss-amount"><strong id="loss">—</strong><span id="equivalent"></span></div>
            <p class="recommendation" id="recommendation" hidden>허용 범위를 줄이거나 비공개 경로를 사용하세요.</p>
          </section>
          <div class="wallet-actions" id="actions" hidden>
            <button type="button" id="install">Snap 설치</button>
            <button class="confirm" type="submit" id="send">견적 확인</button>
          </div>
          <p class="caption" id="status" role="status"></p>
        </form>
      </div>
    </section>
  </main>
`;

function element<T extends HTMLElement = HTMLElement>(id: string) {
  return document.getElementById(id) as T;
}

const form = element<HTMLFormElement>('swap-form');
const mode = element<HTMLSelectElement>('mode');
const slippage = element<HTMLInputElement>('slippage');
const inputAmount = element<HTMLInputElement>('input-amount');
const install = element<HTMLButtonElement>('install');
const send = element<HTMLButtonElement>('send');
const status = element('status');
const path = [WETH, USDC] as const;
const rpcUrl = import.meta.env.VITE_RPC_URL || 'http://127.0.0.1:8545';
const snapId = import.meta.env.VITE_SNAP_ID || 'local:http://localhost:8080';

let prepared: { expected: bigint; minimum: bigint; amount: bigint; account: `0x${string}` } | undefined;

function wallet(): { request: WalletRpc } {
  const provider = (window as Window & { ethereum?: { request: WalletRpc } }).ethereum;
  if (!provider) throw new Error('MetaMask Flask를 브라우저에서 열어 주세요.');
  return provider;
}

function bps() {
  if (!slippage.checkValidity()) throw new Error('허용 범위를 0~100% 사이로 입력하세요.');
  return BigInt(Math.round(Number(slippage.value) * 100));
}

function minimumOut(expected: bigint, tolerance: bigint) {
  return expected - expected * tolerance / 10_000n;
}

function format(raw: bigint, decimals: number, symbol: string) {
  const [whole, fraction = ''] = formatUnits(raw, decimals).split('.');
  const groups = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const shortened = fraction.slice(0, 8).replace(/0+$/, '');
  if (whole === '0' && !shortened && raw > 0n) return '< 0.00000001 ' + symbol;
  return groups + (shortened ? '.' + shortened : '') + ' ' + symbol;
}

function show(amount: bigint, expected: bigint, minimum: bigint, fork: boolean) {
  const { loss, inputEquivalent } = calculateLoss(amount, expected, minimum);
  const input = (raw: bigint) => fork ? format(raw, 18, 'ETH') : format(raw, 6, 'USDC');
  const output = (raw: bigint) => fork ? format(raw, 6, 'USDC') : format(raw, 18, 'ETH');
  element('sent').textContent = input(amount);
  element('expected').textContent = output(expected);
  element('minimum').textContent = output(minimum);
  element('loss').textContent = output(loss);
  element('equivalent').textContent = input(inputEquivalent);
  element('recommendation').hidden = !exceedsWarningThreshold(loss, expected, WARNING_BPS);
}

function reset() {
  prepared = undefined;
  const fork = mode.value === 'fork';
  element('swap-title').textContent = fork ? 'ETH → USDC 스왑' : 'USDC → ETH 스왑';
  element('amount-field').hidden = !fork;
  element('actions').hidden = !fork;
  send.textContent = '견적 확인';
  for (const id of ['sent', 'expected', 'minimum', 'loss', 'equivalent']) {
    element(id).textContent = id === 'equivalent' ? '' : '—';
  }
  element('recommendation').hidden = true;
  status.textContent = fork
    ? 'Flask에 Anvil 체인을 추가하고 Snap을 설치한 뒤 견적을 확인하세요.'
    : '원고의 고정 견적 10 ETH를 사용합니다. 거래 수수료 제외.';
  if (!fork && slippage.checkValidity()) {
    const expected = parseEther('10');
    show(30_000_000_000n, expected, minimumOut(expected, bps()), false);
  }
}

async function useFork(rpc: WalletRpc) {
  const chainId = toHex(FORK_CHAIN_ID);
  if (await rpc({ method: 'eth_chainId' }) !== chainId) {
    try {
      await rpc({ method: 'wallet_switchEthereumChain', params: [{ chainId }] });
    } catch (error) {
      if ((error as { code?: number }).code !== 4902) throw error;
      await rpc({
        method: 'wallet_addEthereumChain',
        params: [{ chainId, chainName: 'Anvil Ethereum Fork', rpcUrls: [rpcUrl],
          nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 } }],
      });
      await rpc({ method: 'wallet_switchEthereumChain', params: [{ chainId }] });
    }
  }
  if (await rpc({ method: 'eth_chainId' }) !== chainId) throw new Error('Anvil 체인을 선택하세요.');
}

async function run(action: () => Promise<void>) {
  install.disabled = send.disabled = mode.disabled = slippage.disabled = inputAmount.disabled = true;
  try {
    await action();
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : '지갑 요청에 실패했습니다.';
  } finally {
    install.disabled = send.disabled = mode.disabled = slippage.disabled = inputAmount.disabled = false;
  }
}

mode.addEventListener('change', reset);
slippage.addEventListener('input', reset);
inputAmount.addEventListener('input', reset);
install.addEventListener('click', () => void run(async () => {
  await wallet().request({ method: 'wallet_requestSnaps', params: [{ [snapId]: {} }] });
  status.textContent = 'Snap 설치 요청이 완료되었습니다.';
}));
form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (mode.value !== 'fork') return;
  const tolerance = bps();
  void run(async () => {
    const provider = wallet();
    const rpc: WalletRpc = (request) => provider.request(request);
    await useFork(rpc);
    const value = await rpc({ method: prepared ? 'eth_accounts' : 'eth_requestAccounts' });
    const account = Array.isArray(value) ? value[0] : undefined;
    if (typeof account !== 'string' || !isAddress(account, { strict: false })) {
      throw new Error('사용할 Anvil 계정을 연결하세요.');
    }
    const amount = parseEther(inputAmount.value);
    if (amount <= 0n) throw new Error('보내는 ETH 수량을 0보다 크게 입력하세요.');
    if (!prepared || prepared.account !== account || prepared.amount !== amount) {
      const expected = await quote(rpc, amount, path);
      const minimum = minimumOut(expected, tolerance);
      prepared = { expected, minimum, amount, account };
      show(amount, expected, minimum, true);
      send.textContent = '지갑에서 검토';
      status.textContent = '견적을 확인했습니다. 지갑에서 검토 버튼을 누르면 서명 화면이 열립니다.';
      return;
    }
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
    const data = encodeFunctionData({
      abi: swapAbi, functionName: 'swapExactETHForTokens',
      args: [prepared.minimum, path, account, deadline],
    });
    if (await rpc({ method: 'eth_chainId' }) !== toHex(FORK_CHAIN_ID)) {
      throw new Error('Anvil 체인을 선택하세요.');
    }
    const hash = await rpc({
      method: 'eth_sendTransaction',
      params: [{ from: account, to: ROUTER, data, value: toHex(amount) }],
    });
    reset();
    status.textContent = '거래 제출: ' + String(hash);
  });
});
reset();
