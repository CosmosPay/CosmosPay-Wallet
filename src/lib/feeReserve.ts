import {
  EVM_BASE_FEE_MULTIPLIER,
  EVM_COIN_RESERVE_FLOOR_DIVISOR,
  EVM_COIN_RESERVE_MARGIN,
  EVM_COIN_TRANSFER_GAS,
  EVM_GAS_HEADROOM_PCT,
} from '@/constants/chains';

/**
 * What an EVM network's coin max holds back for the fee, at the fees a node reports now.
 *
 * The worst case of one coin transfer as `sendNetworkTransfer` signs it (`maxFeePerGas` × the
 * gas limit with its headroom), times a margin, never below a floor of the cap (an OP-stack L1
 * data fee is charged outside the gas) and never above `cap`, the network's fee reserve: a send
 * whose fee would pass the cap is refused anyway, so the cap is the most there is to keep.
 *
 * The fixed cap alone was what the screens used to hold back: 0.005 ETH on Ethereum, ~600×
 * a transfer's real cost, so a balance under it showed 0 to swap or send.
 */
export function evmCoinFeeReserve(fees: { baseFee: bigint; tip: bigint }, cap: bigint): bigint {
  const maxFeePerGas = fees.baseFee * EVM_BASE_FEE_MULTIPLIER + fees.tip;
  const gasLimit = (EVM_COIN_TRANSFER_GAS * EVM_GAS_HEADROOM_PCT) / 100n;
  const live = maxFeePerGas * gasLimit * EVM_COIN_RESERVE_MARGIN;
  const floor = cap / EVM_COIN_RESERVE_FLOOR_DIVISOR;
  const held = live > floor ? live : floor;
  return held < cap ? held : cap;
}
