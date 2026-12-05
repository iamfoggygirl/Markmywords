#!/usr/bin/env bash
# Build the on-chain program + IDLs and sync the SDK copies.
#   target/deploy/mark.so         default build: Mark v2 calls only, mainnet USDC collateral
#   target/deploy/mark_legacy.so  `--features legacy`: v2 plus the v1 bonding-curve markets (tests)
#   target/idl/mark.json, target/idl/mark_legacy.json (copied to sdk/src/idl/)
# Usage: scripts/build.sh [--devnet]   (--devnet: deployable mark.so accepts devnet mUSDC instead)
# The IDL is printed by `cargo test __anchor_private_print_idl` and assembled by build-idl.py, so
# no nightly toolchain is needed.
set -euo pipefail
cd "$(dirname "$0")/.."
CLUSTER_FEATURES=()
if [[ "${1:-}" == "--devnet" ]]; then CLUSTER_FEATURES=(--features devnet); fi

# Anchor names the deploy keypair after the crate; it must match declare_id (never generate a new one).
if [[ ! -f target/deploy/mark-keypair.json && -f target/deploy/oath-keypair.json ]]; then
  mv target/deploy/oath-keypair.json target/deploy/mark-keypair.json
fi

anchor build -p mark --ignore-keys --no-idl -- --features legacy
cp target/deploy/mark.so target/deploy/mark_legacy.so
anchor build -p mark --ignore-keys --no-idl -- "${CLUSTER_FEATURES[@]}"

mkdir -p target/idl
cargo test -p mark __anchor_private_print_idl --features idl-build -- --show-output --quiet > target/idl-raw.log 2>&1
python3 scripts/build-idl.py target/idl-raw.log target/idl/mark.json
cargo test -p mark __anchor_private_print_idl --features idl-build,legacy -- --show-output --quiet > target/idl-raw-legacy.log 2>&1
python3 scripts/build-idl.py target/idl-raw-legacy.log target/idl/mark_legacy.json
cp target/idl/mark.json sdk/src/idl/mark.json
cp target/idl/mark_legacy.json sdk/src/idl/mark_legacy.json
echo "program id: $(grep -oE 'declare_id!\("[^"]+' programs/mark/src/lib.rs | cut -d'"' -f2)"
