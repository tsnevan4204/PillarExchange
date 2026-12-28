#!/usr/bin/env bash
# Deploy to Avalanche Fuji.   npm run deploy:fuji -- 0xOWNER_ADDRESS
# Set PILLAR_FUND= (empty) to keep the test AVAX where it is, when the publisher and keeper already have some.
# The owner receives every admin right and is the second key for large price moves.
set -euo pipefail
owner="${1:?give the owner address, for example npm run deploy:fuji -- 0x1234...}"
at() { npm run -s keys | awk -v k="$1" '$1==k {print $2}'; }
npx hardhat compile
PILLAR_OWNER="$owner" PILLAR_CONFIRMER="$owner" PILLAR_PUBLISHER="$(at publisher)" PILLAR_KEEPER="$(at keeper)" PILLAR_FUND="${PILLAR_FUND-1}" \
  PILLAR_PRINT_EVERY="${PILLAR_PRINT_EVERY:-600}" npx hardhat run --no-compile scripts/deploy.ts --network "${PILLAR_NETWORK:-fuji}"
