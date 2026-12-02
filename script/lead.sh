#!/usr/bin/env bash
# Usage: lead.sh buy|sell <amount>  — the leader trades on the Base Sepolia pool, then waits for Ditto's decision on Unichain.
set -euo pipefail
export PATH=$HOME/.foundry/bin:$PATH
B=https://sepolia.base.org; U=https://sepolia.unichain.org
POOL=0x75B1D0C31D8BA9ae0E7C23A132005B3A5B514D9f; V=0x8d1FA56519c3AD137408A4A2CBe4128c92F66074
LK=$(cat ~/.ditto/leader.key); L=$(cat ~/.ditto/leader.addr)
side=$1; amt=$2; buy=true; [ "$side" = sell ] && buy=false
c0=$(cast call $V "copies()(uint256)" --rpc-url $U); s0=$(cast call $V "skips()(uint256)" --rpc-url $U)
tx=$(cast send $POOL "swap(bool,uint256,uint256,address)" $buy ${amt}ether 0 $L --rpc-url $B --private-key $LK --json | python3 -c "import json,sys; print(json.load(sys.stdin)['transactionHash'])")
echo "leader $side $amt on Base: $tx"
for i in $(seq 1 40); do c=$(cast call $V "copies()(uint256)" --rpc-url $U); s=$(cast call $V "skips()(uint256)" --rpc-url $U); [ "$c" != "$c0" -o "$s" != "$s0" ] && break; sleep 2; done
echo "ditto: copies $c0->$c skips $s0->$s"
