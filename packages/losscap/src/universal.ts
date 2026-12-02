import {
  decodeAbiParameters,
  decodeFunctionData,
  getAddress,
  parseAbi,
  parseAbiParameters,
  type Address,
  type Hex,
} from "viem";
import { getChain, universalRouterVersion, v2PairAddress, type UrVersion } from "./chains";

/**
 * Universal Router `execute`. Both overloads exist on every release
 * (contracts/UniversalRouter.sol): the web app sends the one with a deadline.
 */
export const UNIVERSAL_ROUTER_ABI = parseAbi([
  "function execute(bytes commands, bytes[] inputs, uint256 deadline) payable",
  "function execute(bytes commands, bytes[] inputs) payable",
]);

/**
 * Command bytes from contracts/libraries/Commands.sol. 0x00 to 0x0e are the same in
 * releases 1.2 (v1.4.3, v1.6.0 tags) through 2.2.0; 0x07 exists from 2.1.1 on.
 */
export const UR_COMMAND = {
  V3_SWAP_EXACT_IN: 0x00,
  V3_SWAP_EXACT_OUT: 0x01,
  PERMIT2_TRANSFER_FROM: 0x02,
  PERMIT2_PERMIT_BATCH: 0x03,
  SWEEP: 0x04,
  TRANSFER: 0x05,
  PAY_PORTION: 0x06,
  PAY_PORTION_FULL_PRECISION: 0x07,
  V2_SWAP_EXACT_IN: 0x08,
  V2_SWAP_EXACT_OUT: 0x09,
  PERMIT2_PERMIT: 0x0a,
  WRAP_ETH: 0x0b,
  UNWRAP_WETH: 0x0c,
  PERMIT2_TRANSFER_FROM_BATCH: 0x0d,
  BALANCE_CHECK_ERC20: 0x0e,
  V4_SWAP: 0x10,
} as const;

/** High bit of a command byte: the router may let this command fail without reverting. */
export const FLAG_ALLOW_REVERT = 0x80;
const COMMAND_TYPE_MASK = 0x7f;

/** Sentinels from Constants.sol (1.2) and v4-periphery ActionConstants.sol (2.x). */
export const CONTRACT_BALANCE = 1n << 255n;
export const MSG_SENDER: Address = "0x0000000000000000000000000000000000000001";
export const ADDRESS_THIS: Address = "0x0000000000000000000000000000000000000002";
/** V2_SWAP_EXACT_IN amountIn of 0: the pair was already paid (mixed V3 -> V2 routes). */
const ALREADY_PAID = 0n;
/** Constants.ETH: the native coin in SWEEP, TRANSFER and PAY_PORTION. */
export const NATIVE: Address = "0x0000000000000000000000000000000000000000";

/*
 * Input layouts, from contracts/base/Dispatcher.sol. Releases 1.2 and 2.0 read five
 * fields for V2/V3 swaps; 2.1.1 and later append `uint256[] minHopPriceX36`. Every
 * release reads slots 0, 1, 2 and 4 directly and the dynamic path through slot 3, so
 * the five-field prefix decodes both (the per-hop price floors only make the real
 * worst case better than the cap shown).
 */
const V3_IN = parseAbiParameters("address recipient, uint256 amountIn, uint256 amountOutMin, bytes path, bool payerIsUser");
const V2_IN = parseAbiParameters("address recipient, uint256 amountIn, uint256 amountOutMin, address[] path, bool payerIsUser");
const ADDR_ADDR_UINT = parseAbiParameters("address token, address recipient, uint256 amount");
const ADDR_UINT = parseAbiParameters("address recipient, uint256 amount");
const PERMIT2_BATCH_TRANSFER = parseAbiParameters(
  "(address from, address to, uint160 amount, address token)[] transfers",
);

/**
 * V4 action bytes, from v4-periphery src/libraries/Actions.sol. The values below are the
 * same at the commits the 2.x routers pin (444c526 for 2.0, 3231810 for 2.1.1, 545a5d2
 * for 2.1.2, a7af5b3 for 2.2.0). Release 1.2 has no V4: its 0x10 is SEAPORT_V1_5.
 */
export const V4_ACTION = {
  SWAP_EXACT_IN_SINGLE: 0x06,
  SWAP_EXACT_IN: 0x07,
  SWAP_EXACT_OUT_SINGLE: 0x08,
  SWAP_EXACT_OUT: 0x09,
  SETTLE: 0x0b,
  SETTLE_ALL: 0x0c,
  TAKE: 0x0e,
  TAKE_ALL: 0x0f,
  TAKE_PORTION: 0x10,
} as const;

/** V4_SWAP input: abi.encode(bytes actions, bytes[] params) (CalldataDecoder.decodeActionsRouterParams). */
const V4_PLAN = parseAbiParameters("bytes actions, bytes[] params");
const POOL_KEY = [
  { name: "currency0", type: "address" },
  { name: "currency1", type: "address" },
  { name: "fee", type: "uint24" },
  { name: "tickSpacing", type: "int24" },
  { name: "hooks", type: "address" },
] as const;
const PATH_KEY = [
  { name: "intermediateCurrency", type: "address" },
  { name: "fee", type: "uint24" },
  { name: "tickSpacing", type: "int24" },
  { name: "hooks", type: "address" },
  { name: "hookData", type: "bytes" },
] as const;
/*
 * IV4Router structs, each encoded as one tuple. At the 2.0 pin (444c526) they have no
 * per-hop price floor; from 2.1.1 on (3231810 and later) `minHopPriceX36` sits before
 * `hookData` (single) or before `amountIn` (path), so the layout depends on the release.
 */
const V4_IN_SINGLE_20 = [
  {
    type: "tuple",
    components: [
      { name: "poolKey", type: "tuple", components: POOL_KEY },
      { name: "zeroForOne", type: "bool" },
      { name: "amountIn", type: "uint128" },
      { name: "amountOutMinimum", type: "uint128" },
      { name: "hookData", type: "bytes" },
    ],
  },
] as const;
const V4_IN_SINGLE_21 = [
  {
    type: "tuple",
    components: [
      { name: "poolKey", type: "tuple", components: POOL_KEY },
      { name: "zeroForOne", type: "bool" },
      { name: "amountIn", type: "uint128" },
      { name: "amountOutMinimum", type: "uint128" },
      { name: "minHopPriceX36", type: "uint256" },
      { name: "hookData", type: "bytes" },
    ],
  },
] as const;
const V4_IN_20 = [
  {
    type: "tuple",
    components: [
      { name: "currencyIn", type: "address" },
      { name: "path", type: "tuple[]", components: PATH_KEY },
      { name: "amountIn", type: "uint128" },
      { name: "amountOutMinimum", type: "uint128" },
    ],
  },
] as const;
const V4_IN_21 = [
  {
    type: "tuple",
    components: [
      { name: "currencyIn", type: "address" },
      { name: "path", type: "tuple[]", components: PATH_KEY },
      { name: "minHopPriceX36", type: "uint256[]" },
      { name: "amountIn", type: "uint128" },
      { name: "amountOutMinimum", type: "uint128" },
    ],
  },
] as const;
/** SETTLE_ALL / TAKE_ALL: decodeCurrencyAndUint256. */
const CURRENCY_UINT = parseAbiParameters("address currency, uint256 amount");
/** SETTLE: decodeCurrencyUint256AndBool. */
const CURRENCY_UINT_BOOL = parseAbiParameters("address currency, uint256 amount, bool payerIsUser");
/** TAKE / TAKE_PORTION: decodeCurrencyAddressAndUint256. */
const CURRENCY_ADDR_UINT = parseAbiParameters("address currency, address recipient, uint256 amount");

export type V3SwapIn = {
  type: "V3_SWAP_EXACT_IN";
  recipient: Address;
  amountIn: bigint;
  amountOutMin: bigint;
  path: Hex;
  tokens: Address[];
  fees: number[];
  payerIsUser: boolean;
};
export type V2SwapIn = {
  type: "V2_SWAP_EXACT_IN";
  recipient: Address;
  amountIn: bigint;
  amountOutMin: bigint;
  path: Address[];
  payerIsUser: boolean;
};
export type PoolKey = { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address };
export type PathKey = { intermediateCurrency: Address; fee: number; tickSpacing: number; hooks: Address; hookData: Hex };
export type V4SwapInSingle = {
  type: "SWAP_EXACT_IN_SINGLE";
  poolKey: PoolKey;
  zeroForOne: boolean;
  /** 0 is OPEN_DELTA: swap the router's whole credit in the input currency. */
  amountIn: bigint;
  amountOutMinimum: bigint;
  hookData: Hex;
};
export type V4SwapIn = {
  type: "SWAP_EXACT_IN";
  currencyIn: Address;
  path: PathKey[];
  amountIn: bigint;
  amountOutMinimum: bigint;
};
export type V4Action =
  | V4SwapInSingle
  | V4SwapIn
  | { type: "SETTLE"; currency: Address; amount: bigint; payerIsUser: boolean }
  | { type: "SETTLE_ALL"; currency: Address; maxAmount: bigint }
  | { type: "TAKE"; currency: Address; recipient: Address; amount: bigint }
  | { type: "TAKE_ALL"; currency: Address; minAmount: bigint }
  | { type: "TAKE_PORTION"; currency: Address; recipient: Address; bips: bigint };

export type UrCommand =
  | V3SwapIn
  | V2SwapIn
  | { type: "V4_SWAP"; actions: V4Action[] }
  | { type: "WRAP_ETH"; recipient: Address; amount: bigint }
  | { type: "UNWRAP_WETH"; recipient: Address; amountMin: bigint }
  | { type: "SWEEP"; token: Address; recipient: Address; amountMin: bigint }
  | { type: "TRANSFER"; token: Address; recipient: Address; value: bigint }
  | { type: "PAY_PORTION"; token: Address; recipient: Address; bips: bigint }
  | { type: "PAY_PORTION_FULL_PRECISION"; token: Address; recipient: Address; portion: bigint }
  | { type: "PERMIT2_TRANSFER_FROM"; token: Address; recipient: Address; amount: bigint }
  | {
      type: "PERMIT2_TRANSFER_FROM_BATCH";
      transfers: { from: Address; to: Address; amount: bigint; token: Address }[];
    }
  | { type: "PERMIT2_PERMIT" }
  | { type: "PERMIT2_PERMIT_BATCH" }
  | { type: "BALANCE_CHECK_ERC20" };

export type UniversalSwap = {
  router: Address;
  version: UrVersion;
  chainId: number;
  commands: UrCommand[];
  /**
   * The token the user pays. A native-coin payment shows as the wrapped native token when
   * the route wraps it (V2/V3), or as NATIVE (address 0) when a V4 pool takes it directly.
   */
  tokenIn: Address;
  /** The token the routes end in, with the same convention as tokenIn. */
  tokenOut: Address;
  inputIsNative: boolean;
  outputIsNative: boolean;
  /** Some V4 pool on the route has a hooks contract (its quote includes the hooks' effects). */
  hooks: boolean;
};

/** A V3 path is tokenIn | fee(3 bytes) | token | fee | ... | tokenOut (Path.sol: 20 + 23n bytes). */
export function decodeV3Path(path: Hex): { tokens: Address[]; fees: number[] } {
  const hex = path.slice(2);
  if (hex.length < 40 + 46 || (hex.length - 40) % 46 !== 0) throw new Error("bad V3 path");
  const tokens: Address[] = [getAddress(`0x${hex.slice(0, 40)}`)];
  const fees: number[] = [];
  for (let i = 40; i < hex.length; i += 46) {
    fees.push(parseInt(hex.slice(i, i + 6), 16));
    tokens.push(getAddress(`0x${hex.slice(i + 6, i + 46)}`));
  }
  return { tokens, fees };
}

function same(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

const ZERO_HOOKS = NATIVE;

function decodeV4Action(action: number, params: Hex, version: UrVersion): V4Action | null {
  const withHopFloor = version !== "2.0";
  switch (action) {
    case V4_ACTION.SWAP_EXACT_IN_SINGLE: {
      const [p] = withHopFloor
        ? decodeAbiParameters(V4_IN_SINGLE_21, params)
        : decodeAbiParameters(V4_IN_SINGLE_20, params);
      return {
        type: "SWAP_EXACT_IN_SINGLE",
        poolKey: { ...p.poolKey },
        zeroForOne: p.zeroForOne,
        amountIn: p.amountIn,
        amountOutMinimum: p.amountOutMinimum,
        hookData: p.hookData,
      };
    }
    case V4_ACTION.SWAP_EXACT_IN: {
      const [p] = withHopFloor ? decodeAbiParameters(V4_IN_21, params) : decodeAbiParameters(V4_IN_20, params);
      if (p.path.length === 0) return null;
      return {
        type: "SWAP_EXACT_IN",
        currencyIn: p.currencyIn,
        path: p.path.map((k) => ({ ...k })),
        amountIn: p.amountIn,
        amountOutMinimum: p.amountOutMinimum,
      };
    }
    case V4_ACTION.SETTLE: {
      const [currency, amount, payerIsUser] = decodeAbiParameters(CURRENCY_UINT_BOOL, params);
      return { type: "SETTLE", currency, amount, payerIsUser };
    }
    case V4_ACTION.SETTLE_ALL: {
      const [currency, maxAmount] = decodeAbiParameters(CURRENCY_UINT, params);
      return { type: "SETTLE_ALL", currency, maxAmount };
    }
    case V4_ACTION.TAKE: {
      const [currency, recipient, amount] = decodeAbiParameters(CURRENCY_ADDR_UINT, params);
      return { type: "TAKE", currency, recipient, amount };
    }
    case V4_ACTION.TAKE_ALL: {
      const [currency, minAmount] = decodeAbiParameters(CURRENCY_UINT, params);
      return { type: "TAKE_ALL", currency, minAmount };
    }
    case V4_ACTION.TAKE_PORTION: {
      const [currency, recipient, bips] = decodeAbiParameters(CURRENCY_ADDR_UINT, params);
      return bips > 10_000n ? null : { type: "TAKE_PORTION", currency, recipient, bips };
    }
    // Exact output (0x08, 0x09), liquidity actions, SETTLE_PAIR, TAKE_PAIR, CLOSE_CURRENCY,
    // CLEAR_OR_TAKE, the V4 SWEEP/WRAP/UNWRAP actions and anything newer are not modelled.
    default:
      return null;
  }
}

function decodeV4Plan(input: Hex, version: UrVersion): V4Action[] | null {
  const [actionBytes, params] = decodeAbiParameters(V4_PLAN, input);
  const actions = (actionBytes.slice(2).match(/../gu) ?? []).map((b) => parseInt(b, 16));
  if (actions.length === 0 || actions.length !== params.length) return null;
  const out: V4Action[] = [];
  for (let i = 0; i < actions.length; i++) {
    const a = decodeV4Action(actions[i], params[i], version);
    if (!a) return null;
    out.push(a);
  }
  return out;
}

/** Input and output currency of one V4 swap action (PathKeyLibrary.getPoolAndSwapDirection). */
export function v4SwapCurrencies(a: V4SwapInSingle | V4SwapIn): { tokenIn: Address; tokenOut: Address } {
  if (a.type === "SWAP_EXACT_IN_SINGLE") {
    const { currency0, currency1 } = a.poolKey;
    return a.zeroForOne ? { tokenIn: currency0, tokenOut: currency1 } : { tokenIn: currency1, tokenOut: currency0 };
  }
  return { tokenIn: a.currencyIn, tokenOut: a.path[a.path.length - 1].intermediateCurrency };
}

function decodeCommand(type: number, input: Hex, version: UrVersion): UrCommand | null {
  switch (type) {
    case UR_COMMAND.V4_SWAP: {
      if (version === "1.2") return null;
      const actions = decodeV4Plan(input, version);
      return actions ? { type: "V4_SWAP", actions } : null;
    }
    case UR_COMMAND.V3_SWAP_EXACT_IN: {
      const [recipient, amountIn, amountOutMin, path, payerIsUser] = decodeAbiParameters(V3_IN, input);
      const { tokens, fees } = decodeV3Path(path);
      return { type: "V3_SWAP_EXACT_IN", recipient, amountIn, amountOutMin, path, tokens, fees, payerIsUser };
    }
    case UR_COMMAND.V2_SWAP_EXACT_IN: {
      const [recipient, amountIn, amountOutMin, path, payerIsUser] = decodeAbiParameters(V2_IN, input);
      if (path.length < 2) return null;
      return { type: "V2_SWAP_EXACT_IN", recipient, amountIn, amountOutMin, path: [...path], payerIsUser };
    }
    case UR_COMMAND.WRAP_ETH: {
      const [recipient, amount] = decodeAbiParameters(ADDR_UINT, input);
      return { type: "WRAP_ETH", recipient, amount };
    }
    case UR_COMMAND.UNWRAP_WETH: {
      const [recipient, amountMin] = decodeAbiParameters(ADDR_UINT, input);
      return { type: "UNWRAP_WETH", recipient, amountMin };
    }
    case UR_COMMAND.SWEEP: {
      const [token, recipient, amountMin] = decodeAbiParameters(ADDR_ADDR_UINT, input);
      return { type: "SWEEP", token, recipient, amountMin };
    }
    case UR_COMMAND.TRANSFER: {
      const [token, recipient, value] = decodeAbiParameters(ADDR_ADDR_UINT, input);
      return { type: "TRANSFER", token, recipient, value };
    }
    case UR_COMMAND.PAY_PORTION: {
      const [token, recipient, bips] = decodeAbiParameters(ADDR_ADDR_UINT, input);
      return bips > 10_000n ? null : { type: "PAY_PORTION", token, recipient, bips };
    }
    case UR_COMMAND.PAY_PORTION_FULL_PRECISION: {
      const [token, recipient, portion] = decodeAbiParameters(ADDR_ADDR_UINT, input);
      return portion > 10n ** 18n ? null : { type: "PAY_PORTION_FULL_PRECISION", token, recipient, portion };
    }
    case UR_COMMAND.PERMIT2_TRANSFER_FROM: {
      const [token, recipient, amount] = decodeAbiParameters(ADDR_ADDR_UINT, input);
      return { type: "PERMIT2_TRANSFER_FROM", token, recipient, amount };
    }
    case UR_COMMAND.PERMIT2_TRANSFER_FROM_BATCH: {
      const [transfers] = decodeAbiParameters(PERMIT2_BATCH_TRANSFER, input);
      return { type: "PERMIT2_TRANSFER_FROM_BATCH", transfers: transfers.map((t) => ({ ...t })) };
    }
    // Approvals and a balance assertion: they move no tokens.
    case UR_COMMAND.PERMIT2_PERMIT:
      return { type: "PERMIT2_PERMIT" };
    case UR_COMMAND.PERMIT2_PERMIT_BATCH:
      return { type: "PERMIT2_PERMIT_BATCH" };
    case UR_COMMAND.BALANCE_CHECK_ERC20:
      return { type: "BALANCE_CHECK_ERC20" };
    // Exact-output swaps (0x01, 0x09) are out of scope, as for Router02. Sub-plans (0x21),
    // position managers, bridges and anything newer are not modelled: no panel.
    default:
      return null;
  }
}

/** Commands whose failure the router may skip; skipping a token move would break our accounting. */
const MUST_NOT_REVERT = new Set<UrCommand["type"]>([
  "V3_SWAP_EXACT_IN",
  "V2_SWAP_EXACT_IN",
  "V4_SWAP",
  "WRAP_ETH",
  "UNWRAP_WETH",
  "SWEEP",
  "TRANSFER",
  "PAY_PORTION",
  "PAY_PORTION_FULL_PRECISION",
  "PERMIT2_TRANSFER_FROM",
  "PERMIT2_TRANSFER_FROM_BATCH",
]);

/** True when `to` is a Universal Router this tool knows on this chain. */
export function isUniversalRouter(to: string | null | undefined, chainId = 1): boolean {
  return !!to && universalRouterVersion(chainId, to) !== null;
}

/**
 * Reads an exact-input Universal Router swap made of V2, V3 and V4 hops, with the wraps,
 * unwraps, Permit2 calls, V4 settles and takes, fees and sweeps the Uniswap SDK puts around
 * them. Anything else (another contract, an exact-output swap or action, an unknown command
 * or action, two input or two output tokens) returns null. `outputIsNative` here is a
 * decode-time guess; readSwapInsight names the output by what the payouts actually are.
 */
export function decodeUniversalSwap(
  tx: { to?: string | null; data?: Hex },
  chainId = 1,
): UniversalSwap | null {
  if (!tx.to || !tx.data) return null;
  const version = universalRouterVersion(chainId, tx.to);
  const chain = getChain(chainId);
  if (!version || !chain) return null;

  let commandBytes: Hex;
  let inputs: readonly Hex[];
  try {
    const call = decodeFunctionData({ abi: UNIVERSAL_ROUTER_ABI, data: tx.data });
    commandBytes = call.args[0];
    inputs = call.args[1];
  } catch {
    return null;
  }
  const types = (commandBytes.slice(2).match(/../gu) ?? []).map((b) => parseInt(b, 16));
  if (types.length === 0 || types.length !== inputs.length) return null;

  const commands: UrCommand[] = [];
  for (let i = 0; i < types.length; i++) {
    let command: UrCommand | null;
    try {
      command = decodeCommand(types[i] & COMMAND_TYPE_MASK, inputs[i], version);
    } catch {
      return null;
    }
    if (!command) return null;
    if (types[i] & FLAG_ALLOW_REVERT && MUST_NOT_REVERT.has(command.type)) return null;
    commands.push(command);
  }

  // Every swap in execution order, with the command it sits in (V4 swaps are actions inside V4_SWAP).
  const swaps: { at: number; tokenIn: Address; tokenOut: Address }[] = [];
  let hooks = false;
  commands.forEach((c, at) => {
    if (c.type === "V3_SWAP_EXACT_IN") swaps.push({ at, tokenIn: c.tokens[0], tokenOut: c.tokens[c.tokens.length - 1] });
    if (c.type === "V2_SWAP_EXACT_IN") swaps.push({ at, tokenIn: c.path[0], tokenOut: c.path[c.path.length - 1] });
    if (c.type === "V4_SWAP") {
      for (const a of c.actions) {
        if (a.type !== "SWAP_EXACT_IN_SINGLE" && a.type !== "SWAP_EXACT_IN") continue;
        swaps.push({ at, ...v4SwapCurrencies(a) });
        const hookAddrs = a.type === "SWAP_EXACT_IN_SINGLE" ? [a.poolKey.hooks] : a.path.map((k) => k.hooks);
        if (hookAddrs.some((h) => !same(h, ZERO_HOOKS))) hooks = true;
      }
    }
  });
  if (swaps.length === 0) return null;
  const first = swaps[0];
  const last = swaps[swaps.length - 1];

  const wrapped = chain.wrappedNative;
  const toRouter = (r: string) => same(r, ADDRESS_THIS) || same(r, tx.to!);
  const before = commands.slice(0, first.at);
  const after = commands.slice(last.at + 1);
  // Name each side by what the user actually hands over or receives, not by what the pool trades:
  // ETH wrapped for a V3 pool is still paid in ETH; WETH unwrapped for a V4 pool is still paid in WETH.
  let tokenIn: Address = first.tokenIn;
  if (before.some((c) => c.type === "WRAP_ETH")) tokenIn = NATIVE;
  else if (same(tokenIn, NATIVE) && before.some((c) => c.type === "UNWRAP_WETH")) tokenIn = wrapped;
  let tokenOut: Address = last.tokenOut;
  if (same(tokenOut, wrapped) && after.some((c) => c.type === "UNWRAP_WETH" && !toRouter(c.recipient))) tokenOut = NATIVE;
  else if (same(tokenOut, NATIVE) && after.some((c) => c.type === "WRAP_ETH" && !toRouter(c.recipient))) tokenOut = wrapped;
  if (sameAsset(tokenIn, tokenOut, wrapped)) return null;
  const inputIsNative = same(tokenIn, NATIVE);
  const outputIsNative = same(tokenOut, NATIVE);
  // Keep the earlier convention: a wrapped native input or output is reported as the wrapped token
  // with the native flag set, so token metadata can be read from a real contract.
  if (inputIsNative && same(first.tokenIn, wrapped)) tokenIn = wrapped;
  if (outputIsNative && same(last.tokenOut, wrapped)) tokenOut = wrapped;

  return {
    router: getAddress(tx.to),
    version,
    chainId,
    commands,
    tokenIn: getAddress(tokenIn),
    tokenOut: getAddress(tokenOut),
    inputIsNative,
    outputIsNative,
    hooks,
  };
}

/** The native coin and its wrapped token count as one asset: V4 pays ETH where V3 pays WETH. */
function sameAsset(a: string, b: string, wrapped: string): boolean {
  const norm = (x: string) => (same(x, wrapped) ? NATIVE.toLowerCase() : x.toLowerCase());
  return norm(a) === norm(b);
}

/** An expected amount and the least the router guarantees for it. */
type Amount = { exp: bigint; min: bigint };
type Payout = { to: string; token: string; amount: Amount; isFee: boolean };

export type UniversalQuote = {
  /** What the user pays in tokenIn (the native coin when inputIsNative). */
  amountIn: bigint;
  /** What the user gets at the current pool state, after the fees the transaction pays out. */
  expectedOut: bigint;
  /** The least the transaction lets the user get: the strongest of its minimum checks. */
  amountOutMin: bigint;
  /**
   * When the output is ETH or WETH: the form the user is actually paid in, read from the
   * payouts ("native" or "wrapped"; null when both or neither). Decode-time flags can only guess.
   */
  outputForm: "native" | "wrapped" | null;
};

export type Quoters = {
  v2: (amountIn: bigint, path: Address[]) => Promise<bigint>;
  v3: (path: Hex, amountIn: bigint) => Promise<bigint>;
  /** V4Quoter.quoteExactInputSingle. */
  v4Single: (poolKey: PoolKey, zeroForOne: boolean, amountIn: bigint, hookData: Hex) => Promise<bigint>;
  /** V4Quoter.quoteExactInput. */
  v4Path: (currencyIn: Address, path: PathKey[], amountIn: bigint) => Promise<bigint>;
};

/**
 * Replays the commands on the router's balances, tracking for each balance the expected
 * amount (from the quotes) and the floor the commands enforce. The user's output is
 * everything paid to someone other than the router or a fee recipient; its floor is the
 * sum of the floors on those payments. Returns null when the commands do something the
 * replay cannot follow (a balance it never saw, an amount larger than what is there).
 */
export async function quoteUniversalSwap(
  swap: UniversalSwap,
  tx: { value?: bigint; from?: string | null },
  quote: Quoters,
): Promise<UniversalQuote | null> {
  const chain = getChain(swap.chainId);
  if (!chain) return null;
  const key = (token: string) => token.toLowerCase();
  const WRAPPED = key(chain.wrappedNative);
  const ETH = key(NATIVE);
  const router = new Map<string, Amount>();
  const payouts: Payout[] = [];
  const paidIn = new Map<string, bigint>();
  const value = tx.value ?? 0n;
  router.set(ETH, { exp: value, min: value });

  const isRouter = (to: string) => same(to, ADDRESS_THIS) || same(to, swap.router);
  const isUser = (to: string) => same(to, MSG_SENDER) || (!!tx.from && same(to, tx.from));
  const bal = (token: string): Amount => router.get(key(token)) ?? { exp: 0n, min: 0n };
  const take = (token: string, amount: bigint): boolean => {
    const b = bal(token);
    if (amount > b.exp) return false;
    router.set(key(token), { exp: b.exp - amount, min: b.min > amount ? b.min - amount : 0n });
    return true;
  };
  /** Moves the router's whole balance: the expected amount and its floor both go. */
  const takeAll = (token: string): Amount => {
    const b = bal(token);
    router.set(key(token), { exp: 0n, min: 0n });
    return b;
  };
  /** Moves a fixed amount: the call reverts if it is not there, so the amount is guaranteed. */
  const takeExact = (token: string, amount: bigint): Amount | null =>
    take(token, amount) ? { exp: amount, min: amount } : null;
  const credit = (to: string, token: string, amount: Amount, isFee = false) => {
    if (isRouter(to)) {
      const b = bal(token);
      router.set(key(token), { exp: b.exp + amount.exp, min: b.min + amount.min });
    } else {
      payouts.push({ to: key(to), token: key(token), amount, isFee });
    }
  };
  const pay = (token: string, amount: bigint) => paidIn.set(key(token), (paidIn.get(key(token)) ?? 0n) + amount);
  /** tokenIn that went into a swap: what the user actually trades. */
  let swappedIn = 0n;

  const W = chain.wrappedNative;
  const isSwapInput = (token: string) => sameAsset(token, swap.tokenIn, W);

  for (const c of swap.commands) {
    switch (c.type) {
      case "V4_SWAP": {
        // One PoolManager unlock: swaps leave credits and debts per currency, SETTLE pays
        // debts, TAKE pays credits out. The unlock only succeeds when every delta is zero.
        const delta = new Map<string, Amount>();
        const d = (cur: string): Amount => delta.get(key(cur)) ?? { exp: 0n, min: 0n };
        // `amount` is exact unless `wholeBalance`: SETTLE(CONTRACT_BALANCE) pays whatever the
        // router holds, and only that balance's floor is guaranteed.
        const settle = (cur: string, amount: bigint, payerIsUser: boolean, wholeBalance = false): boolean => {
          let paid: Amount = { exp: amount, min: amount };
          if (wholeBalance) {
            paid = takeAll(same(cur, NATIVE) ? ETH : cur);
          } else if (same(cur, NATIVE)) {
            // PoolManager.settle{value}: the native coin always comes from the router (msg.value).
            if (!take(ETH, amount)) return false;
          } else if (payerIsUser) {
            pay(cur, amount);
          } else if (!take(cur, amount)) {
            return false;
          }
          const v = d(cur);
          delta.set(key(cur), { exp: v.exp + paid.exp, min: v.min + paid.min });
          return true;
        };
        for (const a of c.actions) {
          switch (a.type) {
            case "SETTLE_ALL": {
              const debt = -d(a.currency).exp;
              if (debt < 0n || debt > a.maxAmount) return null;
              if (!settle(a.currency, debt, true)) return null;
              break;
            }
            case "SETTLE": {
              if (a.amount === CONTRACT_BALANCE) {
                if (!settle(a.currency, 0n, a.payerIsUser, true)) return null;
                break;
              }
              // OPEN_DELTA (0): the whole debt.
              const amount = a.amount === 0n ? -d(a.currency).exp : a.amount;
              if (amount < 0n || !settle(a.currency, amount, a.payerIsUser)) return null;
              break;
            }
            case "SWAP_EXACT_IN_SINGLE":
            case "SWAP_EXACT_IN": {
              const { tokenIn, tokenOut } = v4SwapCurrencies(a);
              const credit = d(tokenIn);
              // OPEN_DELTA (0): swap the whole credit, e.g. what a SETTLE just paid in.
              const amountIn = a.amountIn === 0n ? credit.exp : a.amountIn;
              if (amountIn <= 0n) return null;
              delta.set(key(tokenIn), { exp: credit.exp - amountIn, min: credit.min > amountIn ? credit.min - amountIn : 0n });
              if (isSwapInput(tokenIn)) swappedIn += amountIn;
              const out =
                a.type === "SWAP_EXACT_IN_SINGLE"
                  ? await quote.v4Single(a.poolKey, a.zeroForOne, amountIn, a.hookData)
                  : await quote.v4Path(a.currencyIn, a.path, amountIn);
              const v = d(tokenOut);
              delta.set(key(tokenOut), { exp: v.exp + out, min: v.min + a.amountOutMinimum });
              break;
            }
            case "TAKE_ALL": {
              const v = d(a.currency);
              if (v.exp < 0n) return null;
              delta.set(key(a.currency), { exp: 0n, min: 0n });
              credit(MSG_SENDER, a.currency, { exp: v.exp, min: v.min > a.minAmount ? v.min : a.minAmount });
              break;
            }
            case "TAKE": {
              const v = d(a.currency);
              if (a.amount === 0n) {
                // OPEN_DELTA: the whole credit, with whatever floor the swaps put on it.
                if (v.exp < 0n) return null;
                delta.set(key(a.currency), { exp: 0n, min: 0n });
                credit(a.recipient, a.currency, v);
              } else {
                delta.set(key(a.currency), { exp: v.exp - a.amount, min: v.min > a.amount ? v.min - a.amount : 0n });
                credit(a.recipient, a.currency, { exp: a.amount, min: a.amount });
              }
              break;
            }
            case "TAKE_PORTION": {
              const v = d(a.currency);
              if (v.exp < 0n) return null;
              const fee = (v.exp * a.bips) / 10_000n;
              delta.set(key(a.currency), { exp: v.exp - fee, min: v.min - (v.min * a.bips) / 10_000n });
              credit(a.recipient, a.currency, { exp: fee, min: 0n }, true);
              break;
            }
          }
        }
        for (const v of delta.values()) if (v.exp !== 0n) return null;
        break;
      }
      case "PERMIT2_PERMIT":
      case "PERMIT2_PERMIT_BATCH":
      case "BALANCE_CHECK_ERC20":
        break;
      case "PERMIT2_TRANSFER_FROM":
        pay(c.token, c.amount);
        credit(c.recipient, c.token, { exp: c.amount, min: c.amount });
        break;
      case "PERMIT2_TRANSFER_FROM_BATCH":
        for (const t of c.transfers) {
          pay(t.token, t.amount);
          credit(t.to, t.token, { exp: t.amount, min: t.amount });
        }
        break;
      case "WRAP_ETH": {
        // CONTRACT_BALANCE wraps whatever is there, so only that balance's floor is guaranteed.
        const moved = c.amount === CONTRACT_BALANCE ? takeAll(ETH) : takeExact(ETH, c.amount);
        if (!moved) return null;
        credit(c.recipient, WRAPPED, moved);
        break;
      }
      case "UNWRAP_WETH": {
        const b = bal(WRAPPED);
        router.set(WRAPPED, { exp: 0n, min: 0n });
        credit(c.recipient, ETH, { exp: b.exp, min: b.min > c.amountMin ? b.min : c.amountMin });
        break;
      }
      case "SWEEP": {
        const b = bal(c.token);
        router.set(key(c.token), { exp: 0n, min: 0n });
        credit(c.recipient, c.token, { exp: b.exp, min: b.min > c.amountMin ? b.min : c.amountMin });
        break;
      }
      case "TRANSFER": {
        const moved = c.value === CONTRACT_BALANCE ? takeAll(c.token) : takeExact(c.token, c.value);
        if (!moved) return null;
        credit(c.recipient, c.token, moved, !isUser(c.recipient));
        break;
      }
      case "PAY_PORTION":
      case "PAY_PORTION_FULL_PRECISION": {
        const [num, den] = c.type === "PAY_PORTION" ? [c.bips, 10_000n] : [c.portion, 10n ** 18n];
        const b = bal(c.token);
        // The router pays floor(balance * share); the floor shrinks the same way and stays a floor.
        const fee = (b.exp * num) / den;
        router.set(key(c.token), { exp: b.exp - fee, min: b.min - (b.min * num) / den });
        credit(c.recipient, c.token, { exp: fee, min: 0n }, true);
        break;
      }
      case "V2_SWAP_EXACT_IN":
      case "V3_SWAP_EXACT_IN": {
        const path = c.type === "V3_SWAP_EXACT_IN" ? c.tokens : c.path;
        const tokenIn = path[0];
        const tokenOut = path[path.length - 1];
        // A V2 swap trades whatever sits in its first pair above the reserves: tokens an
        // earlier command sent straight to the pair (mixed V3 -> V2 routes do this) plus
        // what this command pays in now.
        let prepaid = 0n;
        if (c.type === "V2_SWAP_EXACT_IN") {
          const pair = key(v2PairAddress(chain, path[0], path[1]));
          for (let i = payouts.length - 1; i >= 0; i--) {
            const p = payouts[i];
            if (!p.isFee && p.to === pair && p.token === key(tokenIn)) {
              prepaid += p.amount.exp;
              payouts.splice(i, 1);
            }
          }
        }
        let paidNow: bigint;
        if (c.type === "V2_SWAP_EXACT_IN" && c.amountIn === ALREADY_PAID) {
          if (prepaid === 0n) return null;
          paidNow = 0n;
        } else if (c.payerIsUser) {
          if (c.amountIn === CONTRACT_BALANCE) return null;
          paidNow = c.amountIn;
          pay(tokenIn, paidNow);
        } else {
          paidNow = c.amountIn === CONTRACT_BALANCE ? bal(tokenIn).exp : c.amountIn;
          if (!take(tokenIn, paidNow)) return null;
        }
        const amountIn = prepaid + paidNow;
        // A swap of nothing means we lost track of where its input came from.
        if (amountIn === 0n) return null;
        if (isSwapInput(tokenIn)) swappedIn += amountIn;
        const out =
          c.type === "V3_SWAP_EXACT_IN"
            ? await quote.v3(c.path, amountIn)
            : await quote.v2(amountIn, c.path);
        credit(c.recipient, tokenOut, { exp: out, min: c.amountOutMin });
        break;
      }
    }
  }

  // ETH and WETH are one asset here: a split can pay one leg in each and unwrap the rest.
  const isOut = (token: string) => sameAsset(token, swap.tokenOut, W);
  const isIn = (token: string) => isSwapInput(token);

  let expectedOut = 0n;
  let amountOutMin = 0n;
  let paidNative = 0n;
  let paidWrapped = 0n;
  for (const p of payouts) {
    if (p.isFee) continue;
    if (isOut(p.token)) {
      expectedOut += p.amount.exp;
      amountOutMin += p.amount.min;
      if (p.token === ETH) paidNative += p.amount.exp;
      if (p.token === WRAPPED) paidWrapped += p.amount.exp;
    } else if (isIn(p.token)) {
      // A refund of unspent input (the SDK sweeps it back on some routes).
    } else if (p.amount.exp > 0n) {
      // Some third token leaves the router: not a plain A -> B swap.
      return null;
    }
  }
  // Only tokenIn (or the native coin it wraps) may come from the user.
  for (const [token, amount] of paidIn) if (!isIn(token) && amount > 0n) return null;
  // Output left in the router never reaches the user: showing "no loss" there would be wrong.
  if (expectedOut === 0n) return null;
  for (const [token, amount] of router) if (isOut(token) && amount.exp > 0n) return null;

  const outputForm = paidNative > 0n && paidWrapped === 0n ? "native" : paidWrapped > 0n && paidNative === 0n ? "wrapped" : null;
  return { amountIn: swappedIn, expectedOut, amountOutMin, outputForm };
}
