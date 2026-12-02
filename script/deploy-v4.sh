#!/usr/bin/env bash
# deploy-v4.sh <rpc> <poolManager> <liquidityHelper> <dUSD> <dETH> <name>
# Deploys a DittoV4Router for dUSD/dETH on that chain, initializes the Uniswap v4 pool at ~3000 dUSD/dETH,
# adds full-range liquidity with Uniswap's PoolModifyLiquidityTest helper, and approves the leader.
set -uo pipefail
export PATH=$HOME/.foundry/bin:$PATH
R=$1; PM=$2; HELP=$3; USD=$4; ETH=$5; NAME=$6
A=0xa0f6DC5E53185691f900397745F08F99f9ffb9e1; L=$(cat ~/.ditto/leader.addr); PK=$(cat ~/.telegraph-test/key); LK=$(cat ~/.ditto/leader.key)
waitn(){ for i in $(seq 1 60); do [ "$(cast nonce $1 --rpc-url $R 2>/dev/null)" -gt $2 ] 2>/dev/null && return; sleep 3; done; }
snd(){ local n; n=$(cast nonce $A --rpc-url $R); timeout 180 cast send "$@" --rpc-url $R --private-key $PK --nonce $n 2>&1 | grep -E "^status|rror" | cut -c1-140; waitn $A $n; }
n=$(cast nonce $A --rpc-url $R); ROUTER=$(cast compute-address $A --nonce $n | awk '{print $NF}')
cd ~/ditto && timeout 240 forge create src/DittoV4Router.sol:DittoV4Router --rpc-url $R --private-key $PK --broadcast --nonce $n --constructor-args $PM $USD $ETH 3000 60 2>&1 | grep -E "Deployed|rror" | cut -c1-140; waitn $A $n
lc(){ echo $1 | tr A-F a-f; }
if [[ "$(lc $USD)" < "$(lc $ETH)" ]]; then C0=$USD; C1=$ETH; SQRT=1446501726624926496477173928; else C0=$ETH; C1=$USD; SQRT=4339505179874779489431521786241; fi
KEY="($C0,$C1,3000,60,0x0000000000000000000000000000000000000000)"
snd $PM "initialize((address,address,uint24,int24,address),uint160)" "$KEY" $SQRT
snd $USD "mint(address,uint256)" $A 400000ether; snd $ETH "mint(address,uint256)" $A 150ether
snd $USD "approve(address,uint256)" $HELP 400000ether; snd $ETH "approve(address,uint256)" $HELP 150ether
snd $HELP "modifyLiquidity((address,address,uint24,int24,address),(int24,int24,int256,bytes32),bytes)" "$KEY" "(-887220,887220,5477000000000000000000,0x0000000000000000000000000000000000000000000000000000000000000000)" 0x
for t in $USD $ETH; do n=$(cast nonce $L --rpc-url $R); timeout 180 cast send $t "approve(address,uint256)" $ROUTER 1000000ether --rpc-url $R --private-key $LK --nonce $n 2>&1 | grep -E "^status|rror" | cut -c1-120; waitn $L $n; done
echo "$NAME router=$ROUTER"
echo "{\"router\":\"$ROUTER\",\"poolManager\":\"$PM\",\"c0\":\"$C0\",\"c1\":\"$C1\"}" > ~/.ditto/v4-$NAME.json
