#!/usr/bin/env sh
# Ethereum mainnet fork for the /snap/demo swap: http://127.0.0.1:8545, chainId 1.
set -eu
exec anvil --fork-url https://eth.drpc.org --chain-id 1 --port 8545 "$@"
