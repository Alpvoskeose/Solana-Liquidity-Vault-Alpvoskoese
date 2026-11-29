use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::metadata::Metadata;
use anchor_spl::token::{
    burn, mint_to, transfer, Burn, Mint, MintTo, Token, TokenAccount, Transfer,
};
use anchor_spl::{memo::Memo, token_2022::Token2022};
use raydium_clmm_cpi::{
    cpi,
    program::RaydiumClmm,
    states::{
        AmmConfig, ObservationState, PersonalPositionState, PoolState, TickArrayState,
        POSITION_SEED, TICK_ARRAY_SEED, TICK_ARRAY_SIZE,
    },
};

declare_id!("HoP4zCHEA73gfjMkJie5tXxszwyYACBPbEP4fGBDbKgr");

#[program]
pub mod liquidity_vault {
    use super::*;

    pub fn initialize_vault(ctx: Context<InitializeVault>) -> Result<()> {
        let vault = &mut ctx.accounts.vault_state;
        vault.admin = ctx.accounts.admin.key();
        vault.token_mint = ctx.accounts.token_mint.key();
        vault.vault_token_account = ctx.accounts.vault_token_account.key();
        vault.secondary_token_mint = ctx.accounts.secondary_token_mint.key();
        vault.secondary_vault_token_account = ctx.accounts.secondary_vault_token_account.key();
        vault.share_mint = ctx.accounts.share_mint.key();
        vault.fee_wallet = ctx.accounts.fee_wallet.key();
        vault.raydium_pool = ctx.accounts.raydium_pool.key();
        vault.total_tokens = 0;
        vault.secondary_total_tokens = 0;
        vault.total_shares = 0;
        vault.position_nft_mint = Pubkey::default();
        vault.position_nft_account = Pubkey::default();
        vault.personal_position = Pubkey::default();
        vault.position_tick_lower = 0;
        vault.position_tick_upper = 0;
        vault.position_liquidity = 0;
        vault.position_nonce = 0;
        vault.fees_collected_primary = 0;
        vault.fees_collected_secondary = 0;
        vault.last_close_primary = 0;
        vault.last_close_secondary = 0;
        vault.position_active = false;
        vault.paused = false;
        vault.bump = ctx.bumps.vault_state;
        Ok(())
    }

    pub fn create_user_card(ctx: Context<CreateUserCard>) -> Result<()> {
        let card = &mut ctx.accounts.user_card;
        card.vault = ctx.accounts.vault_state.key();
        card.owner = ctx.accounts.user.key();
        card.deposited = 0;
        card.shares = 0;
        card.withdrawn_tokens = 0;
        card.burned_shares = 0;
        card.bump = ctx.bumps.user_card;
        Ok(())
    }

    pub fn set_paused(ctx: Context<SetPaused>, paused: bool) -> Result<()> {
        ctx.accounts.vault_state.paused = paused;
        Ok(())
    }

    pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
        require!(amount > 0, VaultError::ZeroAmount);

        let vault = &ctx.accounts.vault_state;
        require!(!vault.paused, VaultError::VaultPaused);
        require!(
            !vault.position_active
                && vault.secondary_total_tokens == 0
                && ctx.accounts.secondary_vault_token_account.amount == 0,
            VaultError::SecondaryAssetsPresent
        );
        require!(
            ctx.accounts.secondary_vault_token_account.amount == vault.secondary_total_tokens,
            VaultError::InvalidVaultState
        );

        let decimals = ctx.accounts.token_mint.decimals;
        let one_token = 10u64
            .checked_pow(decimals as u32)
            .ok_or(VaultError::MathOverflow)?;
        require!(amount >= one_token, VaultError::DepositTooSmall);

        let actual_tokens = ctx.accounts.vault_token_account.amount;
        let actual_shares = ctx.accounts.share_mint.supply;
        validate_idle_accounting(vault, actual_tokens, actual_shares)?;
        let fee = (amount as u128)
            .checked_mul(100)
            .and_then(|value| value.checked_div(10_000))
            .ok_or(VaultError::MathOverflow)?
            .try_into()
            .map_err(|_| VaultError::MathOverflow)?;
        let net_amount = amount.checked_sub(fee).ok_or(VaultError::MathOverflow)?;
        require!(net_amount > 0, VaultError::DepositTooSmall);

        let shares = calculate_deposit_shares(net_amount, actual_tokens, actual_shares)?;
        require!(shares > 0, VaultError::SharesTooSmall);

        let token_mint_key = ctx.accounts.token_mint.key();
        let signer_seeds: &[&[&[u8]]] = &[&[
            b"vault",
            token_mint_key.as_ref(),
            &[ctx.accounts.vault_state.bump],
        ]];

        let transfer_cpi = CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            Transfer {
                from: ctx.accounts.user_token_account.to_account_info(),
                to: ctx.accounts.vault_token_account.to_account_info(),
                authority: ctx.accounts.user.to_account_info(),
            },
        );
        transfer(transfer_cpi, net_amount)?;

        if fee > 0 {
            let fee_cpi = CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.user_token_account.to_account_info(),
                    to: ctx.accounts.fee_wallet.to_account_info(),
                    authority: ctx.accounts.user.to_account_info(),
                },
            );
            transfer(fee_cpi, fee)?;
        }

        let mint_cpi = CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            MintTo {
                mint: ctx.accounts.share_mint.to_account_info(),
                to: ctx.accounts.user_share_account.to_account_info(),
                authority: ctx.accounts.vault_state.to_account_info(),
            },
            signer_seeds,
        );
        mint_to(mint_cpi, shares)?;

        let vault = &mut ctx.accounts.vault_state;
        vault.total_tokens = actual_tokens
            .checked_add(net_amount)
            .ok_or(VaultError::MathOverflow)?;
        vault.total_shares = actual_shares
            .checked_add(shares)
            .ok_or(VaultError::MathOverflow)?;

        let card = &mut ctx.accounts.user_card;
        card.deposited = card
            .deposited
            .checked_add(net_amount)
            .ok_or(VaultError::MathOverflow)?;
        card.shares = card
            .shares
            .checked_add(shares)
            .ok_or(VaultError::MathOverflow)?;

        Ok(())
    }

    pub fn withdraw(ctx: Context<Withdraw>, shares_to_burn: u64) -> Result<()> {
        require!(shares_to_burn > 0, VaultError::ZeroAmount);

        let vault = &ctx.accounts.vault_state;
        require!(
            !vault.position_active
                && vault.secondary_total_tokens == 0
                && ctx.accounts.secondary_vault_token_account.amount == 0,
            VaultError::SecondaryAssetsPresent
        );
        require!(
            ctx.accounts.secondary_vault_token_account.amount == vault.secondary_total_tokens,
            VaultError::InvalidVaultState
        );
        require!(
            vault.total_tokens > 0 && vault.total_shares > 0,
            VaultError::VaultEmpty
        );
        let actual_tokens = ctx.accounts.vault_token_account.amount;
        let actual_shares = ctx.accounts.share_mint.supply;
        validate_idle_accounting(vault, actual_tokens, actual_shares)?;
        require!(
            shares_to_burn <= ctx.accounts.user_share_account.amount
                && shares_to_burn <= actual_shares,
            VaultError::InsufficientShares
        );

        let tokens_out = calculate_withdraw_tokens(shares_to_burn, actual_tokens, actual_shares)?;

        let burn_cpi = CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            Burn {
                mint: ctx.accounts.share_mint.to_account_info(),
                from: ctx.accounts.user_share_account.to_account_info(),
                authority: ctx.accounts.user.to_account_info(),
            },
        );
        burn(burn_cpi, shares_to_burn)?;

        let token_mint_key = ctx.accounts.token_mint.key();
        let signer_seeds: &[&[&[u8]]] = &[&[
            b"vault",
            token_mint_key.as_ref(),
            &[ctx.accounts.vault_state.bump],
        ]];
        let transfer_cpi = CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            Transfer {
                from: ctx.accounts.vault_token_account.to_account_info(),
                to: ctx.accounts.user_token_account.to_account_info(),
                authority: ctx.accounts.vault_state.to_account_info(),
            },
            signer_seeds,
        );
        transfer(transfer_cpi, tokens_out)?;

        let vault = &mut ctx.accounts.vault_state;
        vault.total_tokens = actual_tokens
            .checked_sub(tokens_out)
            .ok_or(VaultError::InvalidVaultState)?;
        vault.total_shares = actual_shares
            .checked_sub(shares_to_burn)
            .ok_or(VaultError::InvalidVaultState)?;

        let card = &mut ctx.accounts.user_card;
        card.withdrawn_tokens = card
            .withdrawn_tokens
            .checked_add(tokens_out)
            .ok_or(VaultError::MathOverflow)?;
        card.burned_shares = card
            .burned_shares
            .checked_add(shares_to_burn)
            .ok_or(VaultError::MathOverflow)?;

        Ok(())
    }

    pub fn swap<'a, 'b, 'c: 'info, 'info>(
        ctx: Context<'a, 'b, 'c, 'info, Swap<'info>>,
        amount_in: u64,
        minimum_amount_out: u64,
        input_secondary: bool,
    ) -> Result<()> {
        require!(amount_in > 0, VaultError::ZeroAmount);
        require!(minimum_amount_out > 0, VaultError::ZeroAmount);

        let vault = &ctx.accounts.vault_state;
        require!(!vault.position_active, VaultError::PositionActive);
        let (input_mint, output_mint, input_token_account, output_token_account) =
            if input_secondary {
                (
                    vault.secondary_token_mint,
                    vault.token_mint,
                    &ctx.accounts.secondary_vault_token_account,
                    &ctx.accounts.vault_token_account,
                )
            } else {
                (
                    vault.token_mint,
                    vault.secondary_token_mint,
                    &ctx.accounts.vault_token_account,
                    &ctx.accounts.secondary_vault_token_account,
                )
            };
        let vault_bump = vault.bump;
        let pool_key = ctx.accounts.vault_state.raydium_pool;
        require!(!ctx.accounts.vault_state.paused, VaultError::VaultPaused);
        require_keys_eq!(
            ctx.accounts.raydium_program.key(),
            raydium_clmm_cpi::ID,
            VaultError::InvalidRaydiumProgram
        );
        require_keys_eq!(
            ctx.accounts.pool_state.key(),
            pool_key,
            VaultError::InvalidPool
        );
        require_keys_eq!(
            ctx.accounts.vault_token_account.key(),
            ctx.accounts.vault_state.vault_token_account,
            VaultError::InvalidVaultState
        );
        require_keys_eq!(
            ctx.accounts.secondary_vault_token_account.key(),
            ctx.accounts.vault_state.secondary_vault_token_account,
            VaultError::InvalidVaultState
        );
        require!(
            ctx.accounts.vault_token_account.amount == ctx.accounts.vault_state.total_tokens
                && ctx.accounts.secondary_vault_token_account.amount
                    == ctx.accounts.vault_state.secondary_total_tokens
                && ctx.accounts.share_mint.supply == ctx.accounts.vault_state.total_shares,
            VaultError::InvalidVaultState
        );
        require!(amount_in <= input_token_account.amount, VaultError::InsufficientTokens);
        require!(
            !ctx.remaining_accounts.is_empty(),
            VaultError::MissingTickArrays
        );

        let pool = ctx.accounts.pool_state.load()?;
        let mint_0 = pool.token_mint_0;
        let mint_1 = pool.token_mint_1;
        let pool_vault_0 = pool.token_vault_0;
        let pool_vault_1 = pool.token_vault_1;
        let pool_amm_config = pool.amm_config;
        let pool_observation = pool.observation_key;
        drop(pool);

        let zero_for_one = if mint_0 == input_mint && mint_1 == output_mint {
            true
        } else if mint_1 == input_mint && mint_0 == output_mint {
            false
        } else {
            return err!(VaultError::InvalidPool);
        };
        require_keys_eq!(
            ctx.accounts.amm_config.key(),
            pool_amm_config,
            VaultError::InvalidPool
        );
        require_keys_eq!(
            ctx.accounts.observation_state.key(),
            pool_observation,
            VaultError::InvalidPool
        );
        require!(
            ctx.accounts.pool_vault_0.key() == pool_vault_0
                && ctx.accounts.pool_vault_1.key() == pool_vault_1,
            VaultError::InvalidPool
        );
        require!(
            ctx.accounts.pool_vault_0.mint == mint_0 && ctx.accounts.pool_vault_1.mint == mint_1,
            VaultError::InvalidPool
        );

        let (input_vault, output_vault) = if zero_for_one {
            (
                ctx.accounts.pool_vault_0.to_account_info(),
                ctx.accounts.pool_vault_1.to_account_info(),
            )
        } else {
            (
                ctx.accounts.pool_vault_1.to_account_info(),
                ctx.accounts.pool_vault_0.to_account_info(),
            )
        };
        let input_vault_mint = if input_secondary {
            ctx.accounts.secondary_token_mint.to_account_info()
        } else {
            ctx.accounts.token_mint.to_account_info()
        };
        let output_vault_mint = if input_secondary {
            ctx.accounts.token_mint.to_account_info()
        } else {
            ctx.accounts.secondary_token_mint.to_account_info()
        };

        let input_before = input_token_account.amount;
        let output_before = output_token_account.amount;
        let cpi_accounts = cpi::accounts::SwapSingleV2 {
            payer: ctx.accounts.vault_state.to_account_info(),
            amm_config: ctx.accounts.amm_config.to_account_info(),
            pool_state: ctx.accounts.pool_state.to_account_info(),
            input_token_account: input_token_account.to_account_info(),
            output_token_account: output_token_account.to_account_info(),
            input_vault,
            output_vault,
            observation_state: ctx.accounts.observation_state.to_account_info(),
            token_program: ctx.accounts.token_program.to_account_info(),
            token_program_2022: ctx.accounts.token_program_2022.to_account_info(),
            memo_program: ctx.accounts.memo_program.to_account_info(),
            input_vault_mint,
            output_vault_mint,
        };
        let token_mint_seed = ctx.accounts.vault_state.token_mint.as_ref();
        let bump_seed = [vault_bump];
        let signer_seeds: &[&[&[u8]]] = &[&[b"vault", token_mint_seed, &bump_seed]];
        let cpi_context = CpiContext::new_with_signer(
            ctx.accounts.raydium_program.to_account_info(),
            cpi_accounts,
            signer_seeds,
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec());

        cpi::swap_v2(cpi_context, amount_in, minimum_amount_out, 0, true)?;

        ctx.accounts.vault_token_account.reload()?;
        ctx.accounts.secondary_vault_token_account.reload()?;
        let input_after = if input_secondary {
            ctx.accounts.secondary_vault_token_account.amount
        } else {
            ctx.accounts.vault_token_account.amount
        };
        let output_after = if input_secondary {
            ctx.accounts.vault_token_account.amount
        } else {
            ctx.accounts.secondary_vault_token_account.amount
        };
        let actual_amount_out = output_after
            .checked_sub(output_before)
            .ok_or(VaultError::InvalidVaultState)?;
        require!(
            actual_amount_out >= minimum_amount_out,
            VaultError::SlippageExceeded
        );
        let amount_spent = input_before
            .checked_sub(input_after)
            .ok_or(VaultError::InvalidVaultState)?;
        require!(amount_spent == amount_in, VaultError::InvalidVaultState);

        let vault = &mut ctx.accounts.vault_state;
        vault.total_tokens = ctx.accounts.vault_token_account.amount;
        vault.secondary_total_tokens = ctx.accounts.secondary_vault_token_account.amount;
        Ok(())
    }

    pub fn open_position<'info>(
        ctx: Context<'_, '_, '_, 'info, OpenPosition<'info>>,
        tick_lower: i32,
        tick_upper: i32,
        liquidity: u128,
        amount_0_max: u64,
        amount_1_max: u64,
    ) -> Result<()> {
        require!(liquidity > 0, VaultError::ZeroLiquidity);
        require!(amount_0_max > 0 && amount_1_max > 0, VaultError::ZeroAmount);
        let vault = &ctx.accounts.vault_state;
        require!(!vault.paused, VaultError::VaultPaused);
        require!(!vault.position_active, VaultError::PositionActive);
        require!(
            ctx.accounts.vault_token_account.amount == vault.total_tokens
                && ctx.accounts.secondary_vault_token_account.amount
                    == vault.secondary_total_tokens
                && ctx.accounts.share_mint.supply == vault.total_shares,
            VaultError::InvalidVaultState
        );

        let (mint_0, mint_1, pool_vault_0, pool_vault_1, tick_spacing) = {
            let pool = ctx.accounts.pool_state.load()?;
            (
                pool.token_mint_0,
                pool.token_mint_1,
                pool.token_vault_0,
                pool.token_vault_1,
                pool.tick_spacing,
            )
        };
        require!(
            tick_spacing != 0
                && tick_lower < tick_upper
                && tick_lower >= -443_636
                && tick_upper <= 443_636
                && tick_lower % tick_spacing as i32 == 0
                && tick_upper % tick_spacing as i32 == 0,
            VaultError::InvalidTickRange
        );
        require!(
            (mint_0 == vault.token_mint && mint_1 == vault.secondary_token_mint)
                || (mint_1 == vault.token_mint && mint_0 == vault.secondary_token_mint),
            VaultError::InvalidPool
        );
        require_keys_eq!(ctx.accounts.pool_vault_0.key(), pool_vault_0, VaultError::InvalidPool);
        require_keys_eq!(ctx.accounts.pool_vault_1.key(), pool_vault_1, VaultError::InvalidPool);
        require!(
            ctx.accounts.pool_vault_0.mint == mint_0
                && ctx.accounts.pool_vault_1.mint == mint_1,
            VaultError::InvalidPool
        );
        let primary_is_token_0 = mint_0 == vault.token_mint;
        let (token_account_0, token_account_1) = if primary_is_token_0 {
            (
                &ctx.accounts.vault_token_account,
                &ctx.accounts.secondary_vault_token_account,
            )
        } else {
            (
                &ctx.accounts.secondary_vault_token_account,
                &ctx.accounts.vault_token_account,
            )
        };
        require!(
            amount_0_max <= token_account_0.amount
                && amount_1_max <= token_account_1.amount,
            VaultError::InsufficientTokens
        );

        let nonce_bytes = vault.position_nonce.to_le_bytes();
        let vault_key = vault.key();
        let (expected_nft_mint, nft_mint_bump) = Pubkey::find_program_address(
            &[
                b"position_nft",
                vault_key.as_ref(),
                nonce_bytes.as_ref(),
            ],
            &crate::ID,
        );
        require_keys_eq!(
            ctx.accounts.position_nft_mint.key(),
            expected_nft_mint,
            VaultError::InvalidPosition
        );
        let expected_metadata = Pubkey::find_program_address(
            &[
                b"metadata",
                ctx.accounts.metadata_program.key().as_ref(),
                expected_nft_mint.as_ref(),
            ],
            &ctx.accounts.metadata_program.key(),
        )
        .0;
        require_keys_eq!(
            ctx.accounts.metadata_account.key(),
            expected_metadata,
            VaultError::InvalidPosition
        );
        let expected_nft_account = Pubkey::find_program_address(
            &[
                vault.key().as_ref(),
                anchor_spl::token::ID.as_ref(),
                expected_nft_mint.as_ref(),
            ],
            &anchor_spl::associated_token::ID,
        )
        .0;
        require_keys_eq!(
            ctx.accounts.position_nft_account.key(),
            expected_nft_account,
            VaultError::InvalidPosition
        );
        let expected_personal_position = Pubkey::find_program_address(
            &[POSITION_SEED.as_bytes(), expected_nft_mint.as_ref()],
            &raydium_clmm_cpi::ID,
        )
        .0;
        require_keys_eq!(
            ctx.accounts.personal_position.key(),
            expected_personal_position,
            VaultError::InvalidPosition
        );
        let tick_lower_bytes = tick_lower.to_le_bytes();
        let tick_upper_bytes = tick_upper.to_le_bytes();
        let expected_protocol_position = Pubkey::find_program_address(
            &[
                POSITION_SEED.as_bytes(),
                ctx.accounts.pool_state.key().as_ref(),
                tick_lower_bytes.as_ref(),
                tick_upper_bytes.as_ref(),
            ],
            &raydium_clmm_cpi::ID,
        )
        .0;
        require_keys_eq!(
            ctx.accounts.protocol_position.key(),
            expected_protocol_position,
            VaultError::InvalidPosition
        );

        let tick_array_lower_start =
            tick_array_start_index(tick_lower, tick_spacing)?;
        let tick_array_upper_start =
            tick_array_start_index(tick_upper, tick_spacing)?;
        let expected_tick_lower = Pubkey::find_program_address(
            &[
                TICK_ARRAY_SEED.as_bytes(),
                ctx.accounts.pool_state.key().as_ref(),
                &tick_array_lower_start.to_be_bytes(),
            ],
            &raydium_clmm_cpi::ID,
        )
        .0;
        let expected_tick_upper = Pubkey::find_program_address(
            &[
                TICK_ARRAY_SEED.as_bytes(),
                ctx.accounts.pool_state.key().as_ref(),
                &tick_array_upper_start.to_be_bytes(),
            ],
            &raydium_clmm_cpi::ID,
        )
        .0;
        require_keys_eq!(
            ctx.accounts.tick_array_lower.key(),
            expected_tick_lower,
            VaultError::InvalidPosition
        );
        require_keys_eq!(
            ctx.accounts.tick_array_upper.key(),
            expected_tick_upper,
            VaultError::InvalidPosition
        );

        let before_0 = token_account_0.amount;
        let before_1 = token_account_1.amount;
        invoke_open_position(
            &ctx.accounts,
            ctx.remaining_accounts,
            primary_is_token_0,
            vault_key,
            vault.position_nonce,
            nft_mint_bump,
            tick_lower,
            tick_upper,
            tick_array_lower_start,
            tick_array_upper_start,
        )?;
        invoke_increase_position_liquidity(
            &ctx.accounts,
            ctx.remaining_accounts,
            primary_is_token_0,
            liquidity,
            amount_0_max,
            amount_1_max,
        )?;

        ctx.accounts.vault_token_account.reload()?;
        ctx.accounts.secondary_vault_token_account.reload()?;
        let (after_0, after_1) = if primary_is_token_0 {
            (
                ctx.accounts.vault_token_account.amount,
                ctx.accounts.secondary_vault_token_account.amount,
            )
        } else {
            (
                ctx.accounts.secondary_vault_token_account.amount,
                ctx.accounts.vault_token_account.amount,
            )
        };
        let spent_0 = before_0
            .checked_sub(after_0)
            .ok_or(VaultError::InvalidVaultState)?;
        let spent_1 = before_1
            .checked_sub(after_1)
            .ok_or(VaultError::InvalidVaultState)?;
        require!(
            spent_0 <= amount_0_max && spent_1 <= amount_1_max,
            VaultError::SlippageExceeded
        );

        let vault = &mut ctx.accounts.vault_state;
        vault.total_tokens = ctx.accounts.vault_token_account.amount;
        vault.secondary_total_tokens = ctx.accounts.secondary_vault_token_account.amount;
        vault.position_nft_mint = expected_nft_mint;
        vault.position_nft_account = expected_nft_account;
        vault.personal_position = expected_personal_position;
        vault.position_tick_lower = tick_lower;
        vault.position_tick_upper = tick_upper;
        vault.position_liquidity = liquidity;
        vault.position_nonce = vault
            .position_nonce
            .checked_add(1)
            .ok_or(VaultError::MathOverflow)?;
        vault.position_active = true;
        Ok(())
    }

    pub fn collect_position_fees<'info>(
        ctx: Context<'_, '_, '_, 'info, PositionOperation<'info>>,
    ) -> Result<()> {
        require!(ctx.accounts.vault_state.position_active, VaultError::PositionNotActive);
        validate_position_accounts(&ctx.accounts)?;
        require!(
            ctx.accounts.share_mint.supply == ctx.accounts.vault_state.total_shares,
            VaultError::InvalidVaultState
        );
        let primary_is_token_0 = pool_primary_is_token_0(
            &ctx.accounts.vault_state,
            &ctx.accounts.pool_state,
            &ctx.accounts.pool_vault_0,
            &ctx.accounts.pool_vault_1,
        )?;
        let before_primary = ctx.accounts.vault_token_account.amount;
        let before_secondary = ctx.accounts.secondary_vault_token_account.amount;
        let vault_bump_seed = [ctx.accounts.vault_state.bump];
        let vault_seeds: &[&[u8]] = &[
            b"vault",
            ctx.accounts.vault_state.token_mint.as_ref(),
            &vault_bump_seed,
        ];
        let signer_seeds: &[&[&[u8]]] = &[vault_seeds];
        let accounts = decrease_liquidity_accounts(&ctx.accounts, primary_is_token_0);
        let cpi_context = CpiContext::new_with_signer(
            ctx.accounts.raydium_program.to_account_info(),
            accounts,
            signer_seeds,
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec());
        cpi::decrease_liquidity_v2(cpi_context, 0, 0, 0)?;

        ctx.accounts.vault_token_account.reload()?;
        ctx.accounts.secondary_vault_token_account.reload()?;
        let primary_fees = ctx.accounts.vault_token_account.amount
            .checked_sub(before_primary)
            .ok_or(VaultError::InvalidVaultState)?;
        let secondary_fees = ctx.accounts.secondary_vault_token_account.amount
            .checked_sub(before_secondary)
            .ok_or(VaultError::InvalidVaultState)?;
        let vault = &mut ctx.accounts.vault_state;
        vault.total_tokens = ctx.accounts.vault_token_account.amount;
        vault.secondary_total_tokens = ctx.accounts.secondary_vault_token_account.amount;
        vault.fees_collected_primary = vault.fees_collected_primary
            .checked_add(primary_fees)
            .ok_or(VaultError::MathOverflow)?;
        vault.fees_collected_secondary = vault.fees_collected_secondary
            .checked_add(secondary_fees)
            .ok_or(VaultError::MathOverflow)?;
        Ok(())
    }

    pub fn close_position<'info>(
        ctx: Context<'_, '_, '_, 'info, PositionOperation<'info>>,
        minimum_amount_0: u64,
        minimum_amount_1: u64,
    ) -> Result<()> {
        require!(ctx.accounts.vault_state.position_active, VaultError::PositionNotActive);
        require!(
            ctx.accounts.vault_state.position_liquidity > 0,
            VaultError::ZeroLiquidity
        );
        validate_position_accounts(&ctx.accounts)?;
        require!(
            ctx.accounts.share_mint.supply == ctx.accounts.vault_state.total_shares,
            VaultError::InvalidVaultState
        );
        let primary_is_token_0 = pool_primary_is_token_0(
            &ctx.accounts.vault_state,
            &ctx.accounts.pool_state,
            &ctx.accounts.pool_vault_0,
            &ctx.accounts.pool_vault_1,
        )?;
        let before_primary = ctx.accounts.vault_token_account.amount;
        let before_secondary = ctx.accounts.secondary_vault_token_account.amount;
        let vault_bump_seed = [ctx.accounts.vault_state.bump];
        let vault_seeds: &[&[u8]] = &[
            b"vault",
            ctx.accounts.vault_state.token_mint.as_ref(),
            &vault_bump_seed,
        ];
        let signer_seeds: &[&[&[u8]]] = &[vault_seeds];
        let fee_accounts = decrease_liquidity_accounts(&ctx.accounts, primary_is_token_0);
        let collect_context = CpiContext::new_with_signer(
            ctx.accounts.raydium_program.to_account_info(),
            fee_accounts,
            signer_seeds,
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec());
        cpi::decrease_liquidity_v2(collect_context, 0, 0, 0)?;

        ctx.accounts.vault_token_account.reload()?;
        ctx.accounts.secondary_vault_token_account.reload()?;
        let primary_fees = ctx.accounts.vault_token_account.amount
            .checked_sub(before_primary)
            .ok_or(VaultError::InvalidVaultState)?;
        let secondary_fees = ctx.accounts.secondary_vault_token_account.amount
            .checked_sub(before_secondary)
            .ok_or(VaultError::InvalidVaultState)?;

        let decrease_accounts = decrease_liquidity_accounts(&ctx.accounts, primary_is_token_0);
        let decrease_context = CpiContext::new_with_signer(
            ctx.accounts.raydium_program.to_account_info(),
            decrease_accounts,
            signer_seeds,
        )
        .with_remaining_accounts(ctx.remaining_accounts.to_vec());
        cpi::decrease_liquidity_v2(
            decrease_context,
            ctx.accounts.vault_state.position_liquidity,
            minimum_amount_0,
            minimum_amount_1,
        )?;

        let close_accounts = cpi::accounts::ClosePosition {
            nft_owner: ctx.accounts.vault_state.to_account_info(),
            position_nft_mint: ctx.accounts.position_nft_mint.to_account_info(),
            position_nft_account: ctx.accounts.position_nft_account.to_account_info(),
            personal_position: ctx.accounts.personal_position.to_account_info(),
            system_program: ctx.accounts.system_program.to_account_info(),
            token_program: ctx.accounts.token_program.to_account_info(),
        };
        let close_context = CpiContext::new_with_signer(
            ctx.accounts.raydium_program.to_account_info(),
            close_accounts,
            signer_seeds,
        );
        cpi::close_position(close_context)?;

        ctx.accounts.vault_token_account.reload()?;
        ctx.accounts.secondary_vault_token_account.reload()?;
        let returned_primary = ctx.accounts.vault_token_account.amount
            .checked_sub(before_primary)
            .ok_or(VaultError::InvalidVaultState)?;
        let returned_secondary = ctx.accounts.secondary_vault_token_account.amount
            .checked_sub(before_secondary)
            .ok_or(VaultError::InvalidVaultState)?;
        let vault = &mut ctx.accounts.vault_state;
        vault.total_tokens = ctx.accounts.vault_token_account.amount;
        vault.secondary_total_tokens = ctx.accounts.secondary_vault_token_account.amount;
        vault.fees_collected_primary = vault.fees_collected_primary
            .checked_add(primary_fees)
            .ok_or(VaultError::MathOverflow)?;
        vault.fees_collected_secondary = vault.fees_collected_secondary
            .checked_add(secondary_fees)
            .ok_or(VaultError::MathOverflow)?;
        vault.last_close_primary = returned_primary;
        vault.last_close_secondary = returned_secondary;
        vault.position_nft_mint = Pubkey::default();
        vault.position_nft_account = Pubkey::default();
        vault.personal_position = Pubkey::default();
        vault.position_tick_lower = 0;
        vault.position_tick_upper = 0;
        vault.position_liquidity = 0;
        vault.position_active = false;
        Ok(())
    }
}

fn validate_idle_accounting(vault: &VaultState, tokens: u64, shares: u64) -> Result<()> {
    // SPL transfers into the Vault and burns by share holders can bypass Vault instructions.
    // Existing holders absorb primary donations and partial burns through the live share price.
    require!(
        tokens >= vault.total_tokens && shares <= vault.total_shares,
        VaultError::InvalidVaultState
    );
    require!(shares > 0 || tokens == 0, VaultError::InvalidVaultState);
    Ok(())
}

fn calculate_deposit_shares(net_amount: u64, total_tokens: u64, total_shares: u64) -> Result<u64> {
    if total_tokens == 0 || total_shares == 0 {
        require!(
            total_tokens == 0 && total_shares == 0,
            VaultError::InvalidVaultState
        );
        return u64_to_result(net_amount as u128);
    }

    let numerator = (net_amount as u128)
        .checked_mul(total_shares as u128)
        .ok_or(VaultError::MathOverflow)?;
    let shares = numerator
        .checked_div(total_tokens as u128)
        .ok_or(VaultError::MathOverflow)?;
    u64_to_result(shares)
}

fn u64_to_result(value: u128) -> Result<u64> {
    u64::try_from(value).map_err(|_| VaultError::MathOverflow.into())
}

fn calculate_withdraw_tokens(
    shares_to_burn: u64,
    total_tokens: u64,
    total_shares: u64,
) -> Result<u64> {
    require!(shares_to_burn > 0, VaultError::ZeroAmount);
    require!(total_tokens > 0 && total_shares > 0, VaultError::VaultEmpty);
    let tokens = (shares_to_burn as u128)
        .checked_mul(total_tokens as u128)
        .ok_or(VaultError::MathOverflow)?
        .checked_div(total_shares as u128)
        .ok_or(VaultError::MathOverflow)?;
    let tokens = u64_to_result(tokens)?;
    require!(tokens > 0, VaultError::WithdrawTooSmall);
    Ok(tokens)
}

#[inline(never)]
fn invoke_open_position<'info>(
    accounts: &OpenPosition<'info>,
    remaining_accounts: &[AccountInfo<'info>],
    primary_is_token_0: bool,
    vault_key: Pubkey,
    nonce: u64,
    nft_mint_bump: u8,
    tick_lower: i32,
    tick_upper: i32,
    tick_array_lower_start: i32,
    tick_array_upper_start: i32,
) -> Result<()> {
    let nonce_bytes = nonce.to_le_bytes();
    let mint_bump_seed = [nft_mint_bump];
    let nft_mint_seeds: &[&[u8]] = &[
        b"position_nft",
        vault_key.as_ref(),
        nonce_bytes.as_ref(),
        &mint_bump_seed,
    ];
    let signer_seeds: &[&[&[u8]]] = &[nft_mint_seeds];
    let token_account_0 = if primary_is_token_0 {
        accounts.vault_token_account.to_account_info()
    } else {
        accounts.secondary_vault_token_account.to_account_info()
    };
    let token_account_1 = if primary_is_token_0 {
        accounts.secondary_vault_token_account.to_account_info()
    } else {
        accounts.vault_token_account.to_account_info()
    };
    let vault_0_mint = if primary_is_token_0 {
        accounts.token_mint.to_account_info()
    } else {
        accounts.secondary_token_mint.to_account_info()
    };
    let vault_1_mint = if primary_is_token_0 {
        accounts.secondary_token_mint.to_account_info()
    } else {
        accounts.token_mint.to_account_info()
    };
    let cpi_accounts = cpi::accounts::OpenPositionV2 {
        payer: accounts.admin.to_account_info(),
        position_nft_owner: accounts.vault_state.to_account_info(),
        position_nft_mint: accounts.position_nft_mint.to_account_info(),
        position_nft_account: accounts.position_nft_account.to_account_info(),
        metadata_account: accounts.metadata_account.to_account_info(),
        pool_state: accounts.pool_state.to_account_info(),
        protocol_position: accounts.protocol_position.to_account_info(),
        tick_array_lower: accounts.tick_array_lower.to_account_info(),
        tick_array_upper: accounts.tick_array_upper.to_account_info(),
        personal_position: accounts.personal_position.to_account_info(),
        token_account_0,
        token_account_1,
        token_vault_0: accounts.pool_vault_0.to_account_info(),
        token_vault_1: accounts.pool_vault_1.to_account_info(),
        rent: accounts.rent.to_account_info(),
        system_program: accounts.system_program.to_account_info(),
        token_program: accounts.token_program.to_account_info(),
        associated_token_program: accounts.associated_token_program.to_account_info(),
        metadata_program: accounts.metadata_program.to_account_info(),
        token_program_2022: accounts.token_program_2022.to_account_info(),
        vault_0_mint,
        vault_1_mint,
    };
    let cpi_context = CpiContext::new_with_signer(
        accounts.raydium_program.to_account_info(),
        cpi_accounts,
        signer_seeds,
    )
    .with_remaining_accounts(remaining_accounts.to_vec());
    cpi::open_position_v2(
        cpi_context,
        tick_lower,
        tick_upper,
        tick_array_lower_start,
        tick_array_upper_start,
        0,
        0,
        0,
        false,
        None,
    )
}

#[inline(never)]
fn invoke_increase_position_liquidity<'info>(
    accounts: &OpenPosition<'info>,
    remaining_accounts: &[AccountInfo<'info>],
    primary_is_token_0: bool,
    liquidity: u128,
    amount_0_max: u64,
    amount_1_max: u64,
) -> Result<()> {
    let vault_bump_seed = [accounts.vault_state.bump];
    let vault_seeds: &[&[u8]] = &[
        b"vault",
        accounts.vault_state.token_mint.as_ref(),
        &vault_bump_seed,
    ];
    let signer_seeds: &[&[&[u8]]] = &[vault_seeds];
    let token_account_0 = if primary_is_token_0 {
        accounts.vault_token_account.to_account_info()
    } else {
        accounts.secondary_vault_token_account.to_account_info()
    };
    let token_account_1 = if primary_is_token_0 {
        accounts.secondary_vault_token_account.to_account_info()
    } else {
        accounts.vault_token_account.to_account_info()
    };
    let vault_0_mint = if primary_is_token_0 {
        accounts.token_mint.to_account_info()
    } else {
        accounts.secondary_token_mint.to_account_info()
    };
    let vault_1_mint = if primary_is_token_0 {
        accounts.secondary_token_mint.to_account_info()
    } else {
        accounts.token_mint.to_account_info()
    };
    let cpi_accounts = cpi::accounts::IncreaseLiquidityV2 {
        nft_owner: accounts.vault_state.to_account_info(),
        nft_account: accounts.position_nft_account.to_account_info(),
        pool_state: accounts.pool_state.to_account_info(),
        protocol_position: accounts.protocol_position.to_account_info(),
        personal_position: accounts.personal_position.to_account_info(),
        tick_array_lower: accounts.tick_array_lower.to_account_info(),
        tick_array_upper: accounts.tick_array_upper.to_account_info(),
        token_account_0,
        token_account_1,
        token_vault_0: accounts.pool_vault_0.to_account_info(),
        token_vault_1: accounts.pool_vault_1.to_account_info(),
        token_program: accounts.token_program.to_account_info(),
        token_program_2022: accounts.token_program_2022.to_account_info(),
        vault_0_mint,
        vault_1_mint,
    };
    let cpi_context = CpiContext::new_with_signer(
        accounts.raydium_program.to_account_info(),
        cpi_accounts,
        signer_seeds,
    )
    .with_remaining_accounts(remaining_accounts.to_vec());
    cpi::increase_liquidity_v2(
        cpi_context,
        liquidity,
        amount_0_max,
        amount_1_max,
        None,
    )
}

fn tick_array_start_index(tick_index: i32, tick_spacing: u16) -> Result<i32> {
    require!(tick_spacing > 0, VaultError::InvalidTickRange);
    let array_span = TICK_ARRAY_SIZE
        .checked_mul(tick_spacing as i32)
        .ok_or(VaultError::MathOverflow)?;
    Ok(tick_index.div_euclid(array_span) * array_span)
}

fn pool_primary_is_token_0(
    vault: &Account<VaultState>,
    pool_state: &AccountLoader<PoolState>,
    pool_vault_0: &Account<TokenAccount>,
    pool_vault_1: &Account<TokenAccount>,
) -> Result<bool> {
    let pool = pool_state.load()?;
    require!(
        (pool.token_mint_0 == vault.token_mint
            && pool.token_mint_1 == vault.secondary_token_mint)
            || (pool.token_mint_1 == vault.token_mint
                && pool.token_mint_0 == vault.secondary_token_mint),
        VaultError::InvalidPool
    );
    require_keys_eq!(pool.token_vault_0, pool_vault_0.key(), VaultError::InvalidPool);
    require_keys_eq!(pool.token_vault_1, pool_vault_1.key(), VaultError::InvalidPool);
    require!(
        pool_vault_0.mint == pool.token_mint_0 && pool_vault_1.mint == pool.token_mint_1,
        VaultError::InvalidPool
    );
    Ok(pool.token_mint_0 == vault.token_mint)
}

fn validate_position_accounts(accounts: &PositionOperation) -> Result<()> {
    let vault = &accounts.vault_state;
    require_keys_eq!(
        vault.position_nft_mint,
        accounts.position_nft_mint.key(),
        VaultError::InvalidPosition
    );
    require_keys_eq!(
        vault.position_nft_account,
        accounts.position_nft_account.key(),
        VaultError::InvalidPosition
    );
    require_keys_eq!(
        vault.personal_position,
        accounts.personal_position.key(),
        VaultError::InvalidPosition
    );
    require!(
        accounts.position_nft_mint.owner == &anchor_spl::token::ID
            && accounts.position_nft_account.owner == vault.key()
            && accounts.position_nft_account.mint == vault.position_nft_mint
            && accounts.position_nft_account.amount == 1,
        VaultError::InvalidPosition
    );
    require!(
        accounts.personal_position.nft_mint == vault.position_nft_mint
            && accounts.personal_position.pool_id == vault.raydium_pool
            && accounts.personal_position.tick_lower_index == vault.position_tick_lower
            && accounts.personal_position.tick_upper_index == vault.position_tick_upper
            && accounts.personal_position.liquidity == vault.position_liquidity,
        VaultError::InvalidPosition
    );
    require_keys_eq!(
        accounts.pool_state.key(),
        vault.raydium_pool,
        VaultError::InvalidPool
    );
    let tick_lower_bytes = vault.position_tick_lower.to_le_bytes();
    let tick_upper_bytes = vault.position_tick_upper.to_le_bytes();
    let expected_protocol_position = Pubkey::find_program_address(
        &[
            POSITION_SEED.as_bytes(),
            accounts.pool_state.key().as_ref(),
            tick_lower_bytes.as_ref(),
            tick_upper_bytes.as_ref(),
        ],
        &raydium_clmm_cpi::ID,
    )
    .0;
    require_keys_eq!(
        accounts.protocol_position.key(),
        expected_protocol_position,
        VaultError::InvalidPosition
    );
    let tick_spacing = accounts.pool_state.load()?.tick_spacing;
    let lower_start = tick_array_start_index(vault.position_tick_lower, tick_spacing)?;
    let upper_start = tick_array_start_index(vault.position_tick_upper, tick_spacing)?;
    let expected_lower = Pubkey::find_program_address(
        &[
            TICK_ARRAY_SEED.as_bytes(),
            accounts.pool_state.key().as_ref(),
            &lower_start.to_be_bytes(),
        ],
        &raydium_clmm_cpi::ID,
    )
    .0;
    let expected_upper = Pubkey::find_program_address(
        &[
            TICK_ARRAY_SEED.as_bytes(),
            accounts.pool_state.key().as_ref(),
            &upper_start.to_be_bytes(),
        ],
        &raydium_clmm_cpi::ID,
    )
    .0;
    require_keys_eq!(
        accounts.tick_array_lower.key(),
        expected_lower,
        VaultError::InvalidPosition
    );
    require_keys_eq!(
        accounts.tick_array_upper.key(),
        expected_upper,
        VaultError::InvalidPosition
    );
    require!(
        accounts.tick_array_lower.load()?.pool_id == vault.raydium_pool
            && accounts.tick_array_upper.load()?.pool_id == vault.raydium_pool,
        VaultError::InvalidPosition
    );
    Ok(())
}

fn decrease_liquidity_accounts<'info>(
    accounts: &PositionOperation<'info>,
    primary_is_token_0: bool,
) -> cpi::accounts::DecreaseLiquidityV2<'info> {
    let (recipient_token_account_0, recipient_token_account_1, vault_0_mint, vault_1_mint) =
        if primary_is_token_0 {
            (
                accounts.vault_token_account.to_account_info(),
                accounts.secondary_vault_token_account.to_account_info(),
                accounts.token_mint.to_account_info(),
                accounts.secondary_token_mint.to_account_info(),
            )
        } else {
            (
                accounts.secondary_vault_token_account.to_account_info(),
                accounts.vault_token_account.to_account_info(),
                accounts.secondary_token_mint.to_account_info(),
                accounts.token_mint.to_account_info(),
            )
        };
    cpi::accounts::DecreaseLiquidityV2 {
        nft_owner: accounts.vault_state.to_account_info(),
        nft_account: accounts.position_nft_account.to_account_info(),
        personal_position: accounts.personal_position.to_account_info(),
        pool_state: accounts.pool_state.to_account_info(),
        protocol_position: accounts.protocol_position.to_account_info(),
        token_vault_0: accounts.pool_vault_0.to_account_info(),
        token_vault_1: accounts.pool_vault_1.to_account_info(),
        tick_array_lower: accounts.tick_array_lower.to_account_info(),
        tick_array_upper: accounts.tick_array_upper.to_account_info(),
        recipient_token_account_0,
        recipient_token_account_1,
        token_program: accounts.token_program.to_account_info(),
        token_program_2022: accounts.token_program_2022.to_account_info(),
        memo_program: accounts.memo_program.to_account_info(),
        vault_0_mint,
        vault_1_mint,
    }
}

#[derive(Accounts)]
pub struct InitializeVault<'info> {
    #[account(
        init,
        payer = admin,
        space = VaultState::LEN,
        seeds = [b"vault", token_mint.key().as_ref()],
        bump
    )]
    pub vault_state: Account<'info, VaultState>,

    #[account(
        init,
        payer = admin,
        token::mint = token_mint,
        token::authority = vault_state,
        seeds = [b"vault_tokens", token_mint.key().as_ref()],
        bump
    )]
    pub vault_token_account: Account<'info, TokenAccount>,

    #[account(
        init,
        payer = admin,
        token::mint = secondary_token_mint,
        token::authority = vault_state,
        seeds = [b"vault_tokens_b", token_mint.key().as_ref()],
        bump
    )]
    pub secondary_vault_token_account: Account<'info, TokenAccount>,

    #[account(
        init,
        payer = admin,
        mint::decimals = 6,
        mint::authority = vault_state,
        seeds = [b"share_mint", token_mint.key().as_ref()],
        bump
    )]
    pub share_mint: Account<'info, Mint>,

    pub token_mint: Account<'info, Mint>,

    #[account(
        constraint = secondary_token_mint.key() != token_mint.key()
            @ VaultError::InvalidVaultState
    )]
    pub secondary_token_mint: Account<'info, Mint>,

    #[account(
        constraint = fee_wallet.mint == token_mint.key()
    )]
    pub fee_wallet: Account<'info, TokenAccount>,

    /// CHECK: The admin-selected pool is fully validated before any CPI is attempted.
    pub raydium_pool: UncheckedAccount<'info>,

    #[account(mut)]
    pub admin: Signer<'info>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

#[derive(Accounts)]
pub struct CreateUserCard<'info> {
    #[account(
        seeds = [b"vault", vault_state.token_mint.as_ref()],
        bump = vault_state.bump
    )]
    pub vault_state: Account<'info, VaultState>,

    #[account(
        init,
        payer = user,
        space = UserCard::LEN,
        seeds = [b"user_card", vault_state.key().as_ref(), user.key().as_ref()],
        bump
    )]
    pub user_card: Box<Account<'info, UserCard>>,

    #[account(mut)]
    pub user: Signer<'info>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SetPaused<'info> {
    #[account(
        mut,
        seeds = [b"vault", vault_state.token_mint.as_ref()],
        bump = vault_state.bump,
        has_one = admin @ VaultError::Unauthorized
    )]
    pub vault_state: Account<'info, VaultState>,

    pub admin: Signer<'info>,
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    #[account(
        mut,
        seeds = [b"vault", vault_state.token_mint.as_ref()],
        bump = vault_state.bump,
        constraint = vault_state.fee_wallet == fee_wallet.key() @ VaultError::InvalidVaultState
    )]
    pub vault_state: Account<'info, VaultState>,

    #[account(
        mut,
        seeds = [b"vault_tokens", vault_state.token_mint.as_ref()],
        bump,
        token::mint = token_mint,
        token::authority = vault_state
    )]
    pub vault_token_account: Account<'info, TokenAccount>,

    #[account(
        seeds = [b"vault_tokens_b", vault_state.token_mint.as_ref()],
        bump,
        token::mint = secondary_token_mint,
        token::authority = vault_state
    )]
    pub secondary_vault_token_account: Account<'info, TokenAccount>,

    #[account(
        mut,
        seeds = [b"share_mint", vault_state.token_mint.as_ref()],
        bump,
        mint::authority = vault_state
    )]
    pub share_mint: Account<'info, Mint>,

    #[account(
        constraint = token_mint.key() == vault_state.token_mint @ VaultError::InvalidVaultState
    )]
    pub token_mint: Account<'info, Mint>,

    #[account(address = vault_state.secondary_token_mint)]
    pub secondary_token_mint: Account<'info, Mint>,

    #[account(
        mut,
        seeds = [b"user_card", vault_state.key().as_ref(), user.key().as_ref()],
        bump = user_card.bump,
        constraint = user_card.owner == user.key() @ VaultError::Unauthorized,
        constraint = user_card.vault == vault_state.key() @ VaultError::InvalidVaultState
    )]
    pub user_card: Box<Account<'info, UserCard>>,

    #[account(
        mut,
        constraint = user_token_account.owner == user.key() @ VaultError::Unauthorized,
        constraint = user_token_account.mint == token_mint.key() @ VaultError::InvalidVaultState
    )]
    pub user_token_account: Account<'info, TokenAccount>,

    #[account(
        mut,
        constraint = fee_wallet.mint == token_mint.key() @ VaultError::InvalidVaultState,
        constraint = fee_wallet.key() == vault_state.fee_wallet @ VaultError::InvalidVaultState
    )]
    pub fee_wallet: Account<'info, TokenAccount>,

    #[account(
        mut,
        constraint = user_share_account.owner == user.key() @ VaultError::Unauthorized,
        constraint = user_share_account.mint == share_mint.key() @ VaultError::InvalidVaultState
    )]
    pub user_share_account: Account<'info, TokenAccount>,

    pub user: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    #[account(
        mut,
        seeds = [b"vault", vault_state.token_mint.as_ref()],
        bump = vault_state.bump
    )]
    pub vault_state: Account<'info, VaultState>,

    #[account(
        mut,
        seeds = [b"vault_tokens", vault_state.token_mint.as_ref()],
        bump,
        token::mint = token_mint,
        token::authority = vault_state
    )]
    pub vault_token_account: Account<'info, TokenAccount>,

    #[account(
        seeds = [b"vault_tokens_b", vault_state.token_mint.as_ref()],
        bump,
        token::mint = secondary_token_mint,
        token::authority = vault_state
    )]
    pub secondary_vault_token_account: Account<'info, TokenAccount>,

    #[account(
        mut,
        seeds = [b"share_mint", vault_state.token_mint.as_ref()],
        bump,
        mint::authority = vault_state
    )]
    pub share_mint: Account<'info, Mint>,

    #[account(
        constraint = token_mint.key() == vault_state.token_mint @ VaultError::InvalidVaultState
    )]
    pub token_mint: Account<'info, Mint>,

    #[account(address = vault_state.secondary_token_mint)]
    pub secondary_token_mint: Account<'info, Mint>,

    #[account(
        mut,
        seeds = [b"user_card", vault_state.key().as_ref(), user.key().as_ref()],
        bump = user_card.bump,
        constraint = user_card.owner == user.key() @ VaultError::Unauthorized,
        constraint = user_card.vault == vault_state.key() @ VaultError::InvalidVaultState
    )]
    pub user_card: Box<Account<'info, UserCard>>,

    #[account(
        mut,
        constraint = user_share_account.owner == user.key() @ VaultError::Unauthorized,
        constraint = user_share_account.mint == share_mint.key() @ VaultError::InvalidVaultState
    )]
    pub user_share_account: Account<'info, TokenAccount>,

    #[account(
        mut,
        constraint = user_token_account.owner == user.key() @ VaultError::Unauthorized,
        constraint = user_token_account.mint == token_mint.key() @ VaultError::InvalidVaultState
    )]
    pub user_token_account: Account<'info, TokenAccount>,

    pub user: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct OpenPosition<'info> {
    #[account(
        mut,
        seeds = [b"vault", vault_state.token_mint.as_ref()],
        bump = vault_state.bump,
        has_one = admin @ VaultError::Unauthorized
    )]
    pub vault_state: Box<Account<'info, VaultState>>,

    #[account(
        mut,
        seeds = [b"vault_tokens", vault_state.token_mint.as_ref()],
        bump,
        token::mint = token_mint,
        token::authority = vault_state
    )]
    pub vault_token_account: Box<Account<'info, TokenAccount>>,

    #[account(
        mut,
        seeds = [b"vault_tokens_b", vault_state.token_mint.as_ref()],
        bump,
        token::mint = secondary_token_mint,
        token::authority = vault_state
    )]
    pub secondary_vault_token_account: Box<Account<'info, TokenAccount>>,

    #[account(
        seeds = [b"share_mint", vault_state.token_mint.as_ref()],
        bump,
        mint::authority = vault_state
    )]
    pub share_mint: Box<Account<'info, Mint>>,

    #[account(address = vault_state.token_mint)]
    pub token_mint: Box<Account<'info, Mint>>,

    #[account(address = vault_state.secondary_token_mint)]
    pub secondary_token_mint: Box<Account<'info, Mint>>,

    pub raydium_program: Program<'info, RaydiumClmm>,

    #[account(mut, address = vault_state.raydium_pool)]
    pub pool_state: AccountLoader<'info, PoolState>,

    #[account(address = pool_state.load()?.amm_config)]
    pub amm_config: Box<Account<'info, AmmConfig>>,

    #[account(
        mut,
        address = pool_state.load()?.token_vault_0,
        constraint = pool_vault_0.mint == pool_state.load()?.token_mint_0 @ VaultError::InvalidPool
    )]
    pub pool_vault_0: Box<Account<'info, TokenAccount>>,

    #[account(
        mut,
        address = pool_state.load()?.token_vault_1,
        constraint = pool_vault_1.mint == pool_state.load()?.token_mint_1 @ VaultError::InvalidPool
    )]
    pub pool_vault_1: Box<Account<'info, TokenAccount>>,

    /// CHECK: The mint is a PDA signed by this program and initialized by the Raydium CPI.
    #[account(mut)]
    pub position_nft_mint: UncheckedAccount<'info>,

    /// CHECK: Raydium creates this associated token account for the Vault PDA.
    #[account(mut)]
    pub position_nft_account: UncheckedAccount<'info>,

    /// CHECK: The PDA is checked against the Metaplex metadata derivation before CPI.
    #[account(mut)]
    pub metadata_account: UncheckedAccount<'info>,

    /// CHECK: Raydium keeps this deprecated compatibility account.
    pub protocol_position: UncheckedAccount<'info>,

    /// CHECK: The expected tick-array PDAs are validated by the handler.
    #[account(mut)]
    pub tick_array_lower: UncheckedAccount<'info>,

    /// CHECK: The expected tick-array PDAs are validated by the handler.
    #[account(mut)]
    pub tick_array_upper: UncheckedAccount<'info>,

    /// CHECK: Raydium initializes this PDA during open_position_v2.
    #[account(mut)]
    pub personal_position: UncheckedAccount<'info>,

    #[account(mut)]
    pub admin: Signer<'info>,

    pub rent: Sysvar<'info, Rent>,
    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub metadata_program: Program<'info, Metadata>,
    pub token_program_2022: Program<'info, Token2022>,
}

#[derive(Accounts)]
pub struct PositionOperation<'info> {
    #[account(
        mut,
        seeds = [b"vault", vault_state.token_mint.as_ref()],
        bump = vault_state.bump,
        has_one = admin @ VaultError::Unauthorized
    )]
    pub vault_state: Box<Account<'info, VaultState>>,

    #[account(
        mut,
        seeds = [b"vault_tokens", vault_state.token_mint.as_ref()],
        bump,
        token::mint = token_mint,
        token::authority = vault_state
    )]
    pub vault_token_account: Box<Account<'info, TokenAccount>>,

    #[account(
        mut,
        seeds = [b"vault_tokens_b", vault_state.token_mint.as_ref()],
        bump,
        token::mint = secondary_token_mint,
        token::authority = vault_state
    )]
    pub secondary_vault_token_account: Box<Account<'info, TokenAccount>>,

    #[account(
        seeds = [b"share_mint", vault_state.token_mint.as_ref()],
        bump,
        mint::authority = vault_state
    )]
    pub share_mint: Box<Account<'info, Mint>>,

    #[account(address = vault_state.token_mint)]
    pub token_mint: Box<Account<'info, Mint>>,

    #[account(address = vault_state.secondary_token_mint)]
    pub secondary_token_mint: Box<Account<'info, Mint>>,

    pub raydium_program: Program<'info, RaydiumClmm>,

    #[account(mut, address = vault_state.raydium_pool)]
    pub pool_state: AccountLoader<'info, PoolState>,

    #[account(address = pool_state.load()?.amm_config)]
    pub amm_config: Box<Account<'info, AmmConfig>>,

    #[account(
        mut,
        address = pool_state.load()?.token_vault_0,
        constraint = pool_vault_0.mint == pool_state.load()?.token_mint_0 @ VaultError::InvalidPool
    )]
    pub pool_vault_0: Box<Account<'info, TokenAccount>>,

    #[account(
        mut,
        address = pool_state.load()?.token_vault_1,
        constraint = pool_vault_1.mint == pool_state.load()?.token_mint_1 @ VaultError::InvalidPool
    )]
    pub pool_vault_1: Box<Account<'info, TokenAccount>>,

    /// CHECK: Checked against VaultState and the position NFT account.
    #[account(mut)]
    pub position_nft_mint: UncheckedAccount<'info>,

    #[account(
        mut,
        constraint = position_nft_account.owner == vault_state.key() @ VaultError::InvalidPosition,
        constraint = position_nft_account.mint == vault_state.position_nft_mint @ VaultError::InvalidPosition
    )]
    pub position_nft_account: Box<Account<'info, TokenAccount>>,

    #[account(
        mut,
        constraint = personal_position.nft_mint == vault_state.position_nft_mint @ VaultError::InvalidPosition,
        constraint = personal_position.pool_id == pool_state.key() @ VaultError::InvalidPosition
    )]
    pub personal_position: Box<Account<'info, PersonalPositionState>>,

    /// CHECK: Deprecated Raydium compatibility account; bound by the Raydium CPI.
    pub protocol_position: UncheckedAccount<'info>,

    #[account(mut)]
    pub tick_array_lower: AccountLoader<'info, TickArrayState>,

    #[account(mut)]
    pub tick_array_upper: AccountLoader<'info, TickArrayState>,

    #[account(mut)]
    pub admin: Signer<'info>,

    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, Token>,
    pub token_program_2022: Program<'info, Token2022>,
    pub memo_program: Program<'info, Memo>,
}

#[derive(Accounts)]
pub struct Swap<'info> {
    #[account(
        mut,
        seeds = [b"vault", vault_state.token_mint.as_ref()],
        bump = vault_state.bump,
        has_one = admin @ VaultError::Unauthorized
    )]
    pub vault_state: Account<'info, VaultState>,

    #[account(
        mut,
        seeds = [b"vault_tokens", vault_state.token_mint.as_ref()],
        bump,
        token::mint = token_mint,
        token::authority = vault_state
    )]
    pub vault_token_account: Account<'info, TokenAccount>,

    #[account(
        mut,
        seeds = [b"vault_tokens_b", vault_state.token_mint.as_ref()],
        bump,
        token::mint = secondary_token_mint,
        token::authority = vault_state
    )]
    pub secondary_vault_token_account: Account<'info, TokenAccount>,

    #[account(
        constraint = token_mint.key() == vault_state.token_mint
            @ VaultError::InvalidVaultState
    )]
    pub token_mint: Account<'info, Mint>,

    #[account(
        constraint = secondary_token_mint.key() == vault_state.secondary_token_mint
            @ VaultError::InvalidVaultState
    )]
    pub secondary_token_mint: Account<'info, Mint>,

    #[account(
        mut,
        seeds = [b"share_mint", vault_state.token_mint.as_ref()],
        bump,
        mint::authority = vault_state
    )]
    pub share_mint: Account<'info, Mint>,

    pub raydium_program: Program<'info, RaydiumClmm>,

    #[account(mut)]
    pub pool_state: AccountLoader<'info, PoolState>,

    #[account(address = pool_state.load()?.amm_config)]
    pub amm_config: Box<Account<'info, AmmConfig>>,

    #[account(mut)]
    pub pool_vault_0: Account<'info, TokenAccount>,

    #[account(mut)]
    pub pool_vault_1: Account<'info, TokenAccount>,

    #[account(mut, address = pool_state.load()?.observation_key)]
    pub observation_state: AccountLoader<'info, ObservationState>,

    pub admin: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub token_program_2022: Program<'info, Token2022>,
    pub memo_program: Program<'info, Memo>,
}

#[account]
pub struct VaultState {
    pub admin: Pubkey,
    pub token_mint: Pubkey,
    pub vault_token_account: Pubkey,
    pub secondary_token_mint: Pubkey,
    pub secondary_vault_token_account: Pubkey,
    pub share_mint: Pubkey,
    pub fee_wallet: Pubkey,
    pub raydium_pool: Pubkey,
    pub total_tokens: u64,
    pub secondary_total_tokens: u64,
    pub total_shares: u64,
    pub position_nft_mint: Pubkey,
    pub position_nft_account: Pubkey,
    pub personal_position: Pubkey,
    pub position_tick_lower: i32,
    pub position_tick_upper: i32,
    pub position_liquidity: u128,
    pub position_nonce: u64,
    pub fees_collected_primary: u64,
    pub fees_collected_secondary: u64,
    pub last_close_primary: u64,
    pub last_close_secondary: u64,
    pub position_active: bool,
    pub paused: bool,
    pub bump: u8,
}

impl VaultState {
    pub const LEN: usize =
        8 + (32 * 11) + (8 * 3) + (4 * 2) + 16 + (8 * 5) + 1 + 1 + 1;
}

#[account]
pub struct UserCard {
    pub vault: Pubkey,
    pub owner: Pubkey,
    pub deposited: u64,
    pub shares: u64,
    pub withdrawn_tokens: u64,
    pub burned_shares: u64,
    pub bump: u8,
}

impl UserCard {
    pub const LEN: usize = 8 + 32 + 32 + 8 + 8 + 8 + 8 + 1;
}

#[error_code]
pub enum VaultError {
    #[msg("The deposit amount must be greater than zero")]
    ZeroAmount,
    #[msg("The deposit is below one whole token")]
    DepositTooSmall,
    #[msg("The calculated share amount is zero")]
    SharesTooSmall,
    #[msg("The vault arithmetic overflowed")]
    MathOverflow,
    #[msg("The vault is paused")]
    VaultPaused,
    #[msg("The signer is unauthorized")]
    Unauthorized,
    #[msg("The vault state is inconsistent")]
    InvalidVaultState,
    #[msg("The vault has no tokens or shares to withdraw")]
    VaultEmpty,
    #[msg("The requested shares would withdraw zero tokens")]
    WithdrawTooSmall,
    #[msg("The user does not own enough shares")]
    InsufficientShares,
    #[msg("The vault contains the secondary asset; deposit and withdrawal are disabled")]
    SecondaryAssetsPresent,
    #[msg("The swap amount exceeds the primary vault balance")]
    InsufficientTokens,
    #[msg("The provided account is not the configured Raydium CLMM program")]
    InvalidRaydiumProgram,
    #[msg("The provided pool or one of its accounts is invalid")]
    InvalidPool,
    #[msg("The swap requires valid Raydium tick-array accounts")]
    MissingTickArrays,
    #[msg("The swap output is below the requested minimum")]
    SlippageExceeded,
    #[msg("A CLMM position is already active")]
    PositionActive,
    #[msg("No CLMM position is active")]
    PositionNotActive,
    #[msg("The requested position liquidity is zero")]
    ZeroLiquidity,
    #[msg("The tick range is invalid or not aligned to the pool tick spacing")]
    InvalidTickRange,
    #[msg("The position account set does not match the stored position")]
    InvalidPosition,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_deposit_returns_net_amount_as_shares() {
        let shares = calculate_deposit_shares(99_000_000, 0, 0).unwrap();
        assert_eq!(shares, 99_000_000);
    }

    #[test]
    fn subsequent_deposit_uses_proportional_shares() {
        let shares = calculate_deposit_shares(198_000_000, 594_000_000, 594_000_000).unwrap();
        assert_eq!(shares, 198_000_000);
    }

    #[test]
    fn proportional_deposit_supports_changed_ratio() {
        let shares = calculate_deposit_shares(50_000_000, 100_000_000, 80_000_000).unwrap();
        assert_eq!(shares, 40_000_000);
    }

    #[test]
    fn zero_shares_is_returned_for_rounding_down() {
        let shares = calculate_deposit_shares(1, 1_000_000, 1).unwrap();
        assert_eq!(shares, 0);
    }

    #[test]
    fn partial_vault_state_is_invalid() {
        assert!(calculate_deposit_shares(1, 100, 0).is_err());
    }

    #[test]
    fn proportional_shares_overflow_is_rejected() {
        assert!(calculate_deposit_shares(u64::MAX, 1, u64::MAX).is_err());
    }

    #[test]
    fn partial_withdrawal_uses_proportional_amount() {
        assert_eq!(calculate_withdraw_tokens(50, 150, 150).unwrap(), 50);
    }

    #[test]
    fn final_share_withdraws_all_remaining_tokens() {
        assert_eq!(calculate_withdraw_tokens(100, 100, 100).unwrap(), 100);
    }

    #[test]
    fn withdraw_rounds_down_for_non_one_to_one_ratio() {
        assert_eq!(calculate_withdraw_tokens(3, 10, 4).unwrap(), 7);
    }

    #[test]
    fn zero_withdraw_is_rejected() {
        assert!(calculate_withdraw_tokens(0, 100, 100).is_err());
    }

    #[test]
    fn zero_token_result_is_rejected() {
        assert!(calculate_withdraw_tokens(1, 1, 100).is_err());
    }

    #[test]
    fn zero_total_shares_is_rejected() {
        assert!(calculate_withdraw_tokens(1, 100, 0).is_err());
    }
}
