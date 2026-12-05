#!/usr/bin/env bash
# deploy-hook.sh <rpc> <poolManager> <liquidityHelper> <swapTestRouter> <universalRouter> <dUSD> <dETH> <name>
# Deploys DittoCopyHook with CREATE2 at an address whose low bits say "afterSwap only", creates a dUSD/dETH
# Uniswap v4 pool that uses the hook (~3000 dUSD/dETH), adds full-range liquidity with Uniswap's
# PoolModifyLiquidityTest helper, and lets the leader trade it through Uniswap's own routers
# (PoolSwapTest, and the Universal Router via Permit2). No Ditto router is involved.
set -uo pipefail
export PATH=$HOME/.foundry/bin:$PATH
R=$1; PM=$2; HELP=$3; SWT=$4; UR=$5; USD=$6; ETH=$7; NAME=$8
PERMIT2=0x000000000022D473030F116dDEE9F6B43aC78BA3; C2=0x4e59b44847b379578588920cA78FbF26c0B4956C
A=0xa0f6DC5E53185691f900397745F08F99f9ffb9e1; L=$(cat ~/.ditto/leader.addr); PK=$(cat ~/.telegraph-test/key); LK=$(cat ~/.ditto/leader.key)
waitn(){ for i in $(seq 1 60); do [ "$(cast nonce $1 --rpc-url $R 2>/dev/null)" -gt $2 ] 2>/dev/null && return; sleep 3; done; }
snd(){ local n; n=$(cast nonce $A --rpc-url $R); timeout 180 cast send "$@" --rpc-url $R --private-key $PK --nonce $n 2>&1 | grep -E "^status|^transactionHash|rror" | cut -c1-140; waitn $A $n; }
lsnd(){ local n; n=$(cast nonce $L --rpc-url $R); timeout 180 cast send "$@" --rpc-url $R --private-key $LK --nonce $n 2>&1 | grep -E "^status|rror" | cut -c1-140; waitn $L $n; }
cd ~/ditto && forge build -q
INIT=$(jq -r .bytecode.object out/DittoCopyHook.sol/DittoCopyHook.json)$(cast abi-encode "c(address,address,address)" $PM $USD $ETH | cut -c3-)
HASH=$(cast keccak $INIT)
OUT=$(cast create2 --deployer $C2 --init-code-hash $HASH --ends-with 0040 2>&1)
SALT=$(cast to-uint256 "$(echo "$OUT" | awk '/Salt/{print $NF}' | head -1 | tr -d '()')"); HOOK=$(echo "$OUT" | awk '/Address/{print $NF}' | head -1)
echo "$NAME hook=$HOOK salt=$SALT"
[ -z "$HOOK" ] && { echo "$OUT"; exit 1; }
if [ "$(cast codesize $HOOK --rpc-url $R)" = "0" ]; then snd $C2 "${SALT}${INIT#0x}"; fi
echo "hook code size $(cast codesize $HOOK --rpc-url $R)"
lc(){ echo $1 | tr A-F a-f; }
if [[ "$(lc $USD)" < "$(lc $ETH)" ]]; then C0=$USD; C1=$ETH; SQRT=1446501726624926496477173928; else C0=$ETH; C1=$USD; SQRT=4339505179874779489431521786241; fi
KEY="($C0,$C1,3000,60,$HOOK)"
snd $PM "initialize((address,address,uint24,int24,address),uint160)" "$KEY" $SQRT
snd $USD "mint(address,uint256)" $A 400000ether; snd $ETH "mint(address,uint256)" $A 150ether
snd $USD "approve(address,uint256)" $HELP 400000ether; snd $ETH "approve(address,uint256)" $HELP 150ether
snd $HELP "modifyLiquidity((address,address,uint24,int24,address),(int24,int24,int256,bytes32),bytes)" "$KEY" "(-887220,887220,5477000000000000000000,0x0000000000000000000000000000000000000000000000000000000000000000)" 0x
for t in $USD $ETH; do
  lsnd $t "approve(address,uint256)" $SWT 1000000ether
  lsnd $t "approve(address,uint256)" $PERMIT2 1000000ether
  lsnd $PERMIT2 "approve(address,address,uint160,uint48)" $t $UR 1000000000000000000000000 4102444800
done
echo "{\"hook\":\"$HOOK\",\"salt\":\"$SALT\",\"poolManager\":\"$PM\",\"swapTest\":\"$SWT\",\"universalRouter\":\"$UR\",\"c0\":\"$C0\",\"c1\":\"$C1\",\"key\":\"$KEY\"}" > ~/.ditto/hook-$NAME.json
cat ~/.ditto/hook-$NAME.json
