// A4. Kelp rsETH pathway collector (SPEC A4): kept as an entry point, now the Kelp preset of the
// generic collector in cli.ts. Same as: pnpm --filter @bay4/dvn-grade collect -- --preset kelp

import { main } from "./cli.js";

main(["--preset", "kelp", ...process.argv.slice(2)]).then((code) => {
  process.exitCode = code;
});
