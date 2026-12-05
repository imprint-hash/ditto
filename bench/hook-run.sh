#!/usr/bin/env bash
# hook-run.sh: the leader trades N times through Uniswap's Universal Router (V4_SWAP) on the DittoCopyHook pools,
# alternating Base Sepolia and Ethereum Sepolia, buys and sells. Writes bench/hook-run.txt (chain side amount tx).
set -uo pipefail
export PATH=$HOME/.foundry/bin:$PATH
LK=$(cat ~/.ditto/leader.key); OUT=~/ditto/bench/hook-run.txt; N=${1:-16}
declare -A RPC=([base]=https://sepolia.base.org [ethereum]=https://ethereum-sepolia-rpc.publicnode.com)
declare -A USD=([base]=0xa3533eF9c9BD7e6B2641fb5830Ae1A602a9ba8c0 [ethereum]=0x68Ec13E7B4f757D8c22F6B7Ab25bBaB3F524dAd4)
declare -A ETH=([base]=0xA1b74fB32b55e629f99C1fC7594405c344a743D1 [ethereum]=0x1a984Ab71de58C8894b7d2Ec5417813D652A7615)
declare -A HOOK=([base]=0x60AdAf5260A1E9475e39C75B347b1Fe82cD20040 [ethereum]=0x9d545ab3fafB37cD41109E46E67ab79b8e180040)
declare -A UR=([base]=0x492E6456D9528771018DeB9E87ef7750EF184104 [ethereum]=0x3A9D48AB9751398BbFa63ad67599Bb04e4BdF98b)
lc(){ echo $1 | tr A-F a-f; }
for i in $(seq 1 $N); do
  C=$([ $((i % 2)) = 1 ] && echo base || echo ethereum)
  U=${USD[$C]}; E=${ETH[$C]}
  if [[ "$(lc $U)" < "$(lc $E)" ]]; then C0=$U; C1=$E; else C0=$E; C1=$U; fi
  if [ $((i % 4)) = 0 ] || [ $((i % 4)) = 3 ]; then SIDE=sell; IN=$E; OUTT=$U; AMT=$(( (10 + RANDOM % 20) ))0000000000000000; else SIDE=buy; IN=$U; OUTT=$E; AMT=$(( 20 + RANDOM % 60 ))000000000000000000; fi
  Z=$([ "$(lc $IN)" = "$(lc $C0)" ] && echo true || echo false)
  P0=$(cast abi-encode "f(((address,address,uint24,int24,address),bool,uint128,uint128,bytes))" "(($C0,$C1,3000,60,${HOOK[$C]}),$Z,$AMT,0,0x)")
  P1=$(cast abi-encode "f(address,uint256)" $IN $AMT); P2=$(cast abi-encode "f(address,uint256)" $OUTT 0)
  INP=$(cast abi-encode "f(bytes,bytes[])" 0x060c0f "[$P0,$P1,$P2]")
  TX=$(timeout 180 cast send ${UR[$C]} "execute(bytes,bytes[],uint256)" 0x10 "[$INP]" $(( $(date +%s) + 300 )) --rpc-url ${RPC[$C]} --private-key $LK --gas-limit 600000 --json 2>/dev/null | jq -r 'select(.status=="0x1") | .transactionHash')
  echo "$C $SIDE $AMT ${TX:-FAILED}" | tee -a $OUT
  sleep 25
done
