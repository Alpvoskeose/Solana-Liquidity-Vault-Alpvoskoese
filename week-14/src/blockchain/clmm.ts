import { BN } from '@coral-xyz/anchor';
import {
  ClmmConfigLayout, DEV_API_URLS, getPdaMetadataKey, getPdaPersonalPositionAddress, getPdaProtocolPositionAddress,
  getPdaTickArrayAddress, LiquidityMathUtil, PersonalPositionLayout, PoolUtils, Raydium, TickArrayUtil, TickUtil,
} from '@raydium-io/raydium-sdk-v2';
import { getAssociatedTokenAddressSync, unpackAccount } from '@solana/spl-token';
import { ComputeBudgetProgram, PublicKey, type Connection } from '@solana/web3.js';
import Decimal from 'decimal.js';
import { devnetVault as config } from '../config/vault';
import { parseAmount } from './amounts';
import { addresses as a, programId, vaultInstruction } from './instructions';
import { adminBlock, type Operation, type VaultSnapshot } from './vault-client';

const raydiumProgram = new PublicKey(config.raydium.programId);
const slippage = 0.01;
const raw = (value: { toString(): string }) => BigInt(value.toString());

export async function getPool(connection: Connection) {
  const [onChain, poolConfig] = await connection.getMultipleAccountsInfo([a.pool_state, a.amm_config], 'confirmed');
  if (!onChain?.owner.equals(raydiumProgram) || !poolConfig?.owner.equals(raydiumProgram)) throw new Error('configuration');
  const tradeFee = ClmmConfigLayout.decode(poolConfig.data).tradeFeeRate;
  const raydium = await Raydium.load({
    connection, cluster: 'devnet', urlConfigs: DEV_API_URLS,
    disableFeatureCheck: true, disableLoadToken: true, blockhashCommitment: 'confirmed',
  });
  const pool = await raydium.clmm.getSimplePoolInfo(a.pool_state);
  const { poolInfo, rpcData } = pool;
  if (poolInfo.programId !== config.raydium.programId || poolInfo.config.id !== config.raydium.ammConfig
    || poolInfo.config.tickSpacing !== config.raydium.tickSpacing
    || poolInfo.mintA.address !== config.tokens.primary.mint || poolInfo.mintB.address !== config.tokens.secondary.mint
    || poolInfo.mintA.decimals !== 6 || poolInfo.mintB.decimals !== 6
    || !rpcData.vaultA.equals(a.pool_vault_0) || !rpcData.vaultB.equals(a.pool_vault_1)) throw new Error('configuration');
  return { raydium, pool, tradeFee };
}

function positionAccounts(snapshot: VaultSnapshot, lower: number, upper: number) {
  const state = snapshot.state;
  const nonce = raw(state.position_nonce) - (state.position_active ? 1n : 0n);
  if (nonce < 0n) throw new Error('configuration');
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(nonce);
  const [mint] = PublicKey.findProgramAddressSync([Buffer.from('position_nft'), a.vault_state.toBuffer(), bytes], programId);
  const ata = getAssociatedTokenAddressSync(mint, a.vault_state, true);
  const position = getPdaPersonalPositionAddress(raydiumProgram, mint).publicKey;
  if (state.position_active && (!state.position_nft_mint.equals(mint) || !state.position_nft_account.equals(ata)
    || !state.personal_position.equals(position))) throw new Error('configuration');
  const tick = (index: number) => getPdaTickArrayAddress(raydiumProgram, a.pool_state,
    TickArrayUtil.getTickArrayStartIndex(index, config.raydium.tickSpacing)).publicKey;
  return {
    ...a, position_nft_mint: mint, position_nft_account: ata, personal_position: position,
    metadata_account: getPdaMetadataKey(mint).publicKey,
    protocol_position: getPdaProtocolPositionAddress(raydiumProgram, a.pool_state, lower, upper).publicKey,
    tick_array_lower: tick(lower), tick_array_upper: tick(upper),
  };
}

export async function buildAdminOperation(
  connection: Connection, snapshot: VaultSnapshot, owner: PublicKey,
  action: 'swap' | 'open' | 'close' | 'collect', text: string, reverse = false,
): Promise<Operation> {
  const block = adminBlock(snapshot, owner, action);
  if (block) throw new Error(block);
  const { raydium, pool } = await getPool(connection);
  const { poolInfo, rpcData } = pool;
  const data = await raydium.clmm.getPoolInfoFromRpc(config.raydium.pool);
  if (data.computePoolInfo.rewardInfos.some((reward) => !reward.mint.equals(PublicKey.default))) throw new Error('poolRewards');

  const op: Operation = {
    action, createdAt: Date.now(), instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 })],
    details: [['poolPrice', rpcData.currentPrice.toString()]],
  };
  if (action === 'swap') {
    const amount = parseAmount(text);
    if (amount > (reverse ? snapshot.vault.secondary : snapshot.vault.primary)) throw new Error('insufficient');
    const ticks = data.tickData[config.raydium.pool];
    if (!ticks || !Object.keys(ticks).length) throw new Error('poolQuote');
    const slot = await connection.getSlot('confirmed');
    const quote = PoolUtils.computeAmountOut({
      poolInfo: data.computePoolInfo, tickarrayBitmapExtension: data.computePoolInfo.exBitmapInfo,
      tickArrayCache: ticks, baseMint: reverse ? a.secondary_token_mint : a.token_mint,
      epochInfo: await connection.getEpochInfo('confirmed'), amountIn: new BN(amount.toString()), slippage,
      blockTimestamp: (await connection.getBlockTime(slot)) ?? Math.floor(Date.now() / 1000),
      catchLiquidityInsufficient: false,
    });
    const minimum = quote.minAmountOut.amount;
    if (!quote.allTrade || minimum.lten(0) || minimum.gt(quote.amountOut.amount)) throw new Error('poolQuote');
    const bitmap = new PublicKey(config.raydium.tickArrayBitmapExtension);
    const remaining = [bitmap, ...quote.remainingAccounts.filter((key) => !key.equals(bitmap))];
    const accounts = await connection.getMultipleAccountsInfo(remaining, 'confirmed');
    if (!accounts[0]) { accounts.shift(); remaining.shift(); }
    if (!remaining.some((key) => !key.equals(bitmap)) || accounts.some((info) => !info?.owner.equals(raydiumProgram))) {
      throw new Error('poolQuote');
    }
    op.instructions.push(vaultInstruction('swap', {
      amount_in: new BN(amount.toString()), minimum_amount_out: minimum, input_secondary: reverse,
    }, { ...a, admin: owner }, remaining.map((pubkey) => ({ pubkey, isWritable: true, isSigner: false }))));
    op.details.push([reverse ? 'secondaryIn' : 'primaryIn', amount.toString()],
      [reverse ? 'minimumPrimary' : 'minimumSecondary', minimum.toString()], ['slippage', '1%']);
    return op;
  }

  const state = snapshot.state;
  if (action === 'open') {
    const amount = new BN(parseAmount(text).toString());
    const price = new Decimal(rpcData.currentPrice.toString());
    const spacing = poolInfo.config.tickSpacing;
    const toTick = (multiplier: number) => TickUtil.toTickIndex(TickUtil.priceToTick(price.mul(multiplier), 6, 6), spacing);
    const lower = toTick(0.95);
    const upper = toTick(1.05);
    if (lower >= upper || rpcData.tickCurrent < lower || rpcData.tickCurrent >= upper) throw new Error('poolQuote');
    const amounts = LiquidityMathUtil.getLiquidityAndAmountsFromAmount({
      sqrtPriceCurrentX64: rpcData.sqrtPriceX64,
      sqrtPriceLowerX64: TickUtil.getSqrtPriceAtTick(lower), sqrtPriceUpperX64: TickUtil.getSqrtPriceAtTick(upper),
      amountInfo: { type: 'amountA', amount },
    });
    if (amounts.liquidity.lten(0) || amounts.amountA.isZero() || amounts.amountB.isZero()) throw new Error('dust');
    const max = (value: BN) => value.muln(10_100).divn(10_000).addn(1);
    const maxA = max(amounts.amountA);
    const maxB = max(amounts.amountB);
    if (raw(maxA) > snapshot.vault.primary || raw(maxB) > snapshot.vault.secondary) throw new Error('insufficient');
    const accounts = positionAccounts(snapshot, lower, upper);
    const [tickA, tickB, mint] = await connection.getMultipleAccountsInfo([
      accounts.tick_array_lower, accounts.tick_array_upper, accounts.position_nft_mint,
    ], 'confirmed');
    if (!tickA?.owner.equals(raydiumProgram) || !tickB?.owner.equals(raydiumProgram) || mint) throw new Error('poolQuote');
    op.instructions.push(vaultInstruction('open_position', {
      tick_lower: lower, tick_upper: upper, liquidity: amounts.liquidity, amount_0_max: maxA, amount_1_max: maxB,
    }, { ...accounts, admin: owner }));
    op.details.push(['range', `${lower} … ${upper}`], ['liquidity', amounts.liquidity.toString()],
      ['maximumPrimary', maxA.toString()], ['maximumSecondary', maxB.toString()], ['slippage', '1%']);
    return op;
  }

  const lower = state.position_tick_lower;
  const upper = state.position_tick_upper;
  const accounts = positionAccounts(snapshot, lower, upper);
  const [personal, nftInfo] = await connection.getMultipleAccountsInfo([accounts.personal_position, accounts.position_nft_account], 'confirmed');
  if (!personal?.owner.equals(raydiumProgram)) throw new Error('configuration');
  const position = PersonalPositionLayout.decode(personal.data);
  const nft = unpackAccount(accounts.position_nft_account, nftInfo ?? null);
  if (!position.poolId.equals(a.pool_state) || !position.nftMint.equals(accounts.position_nft_mint)
    || position.tickLower !== lower || position.tickUpper !== upper || raw(position.liquidity) !== raw(state.position_liquidity)
    || !nft.owner.equals(a.vault_state) || !nft.mint.equals(accounts.position_nft_mint) || nft.amount !== 1n) {
    throw new Error('configuration');
  }
  op.details.push(['nft', accounts.position_nft_mint.toBase58()], ['range', `${lower} … ${upper}`]);
  if (action === 'collect') {
    op.instructions.push(vaultInstruction('collect_position_fees', {}, { ...accounts, admin: owner }));
  } else {
    const minimums = LiquidityMathUtil.getAmountsFromLiquidityWithSlippage(
      rpcData.sqrtPriceX64, TickUtil.getSqrtPriceAtTick(lower), TickUtil.getSqrtPriceAtTick(upper),
      position.liquidity, false, false, slippage,
    );
    op.instructions.push(vaultInstruction('close_position', {
      minimum_amount_0: minimums.amountSlippageA, minimum_amount_1: minimums.amountSlippageB,
    }, { ...accounts, admin: owner }));
    op.details.push(['minimumPrimary', minimums.amountSlippageA.toString()],
      ['minimumSecondary', minimums.amountSlippageB.toString()], ['slippage', '1%']);
  }
  return op;
}
