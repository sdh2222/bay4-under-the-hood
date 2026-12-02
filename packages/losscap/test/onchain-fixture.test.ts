import { expect, it } from "vitest";
import { getAmountOut } from "../src/index";

// Router02.getAmountsOut(1000 USDC, [USDC, WETH]) at block 26534800 returned
// 583999051932644930 with USDC/WETH reserves 8404423730322 / 4923528322570760240629.
it("agrees with Router02.getAmountsOut on a live mainnet quote", () => {
  expect(getAmountOut(1_000_000_000n, 8404423730322n, 4923528322570760240629n)).toBe(
    583999051932644930n,
  );
});
