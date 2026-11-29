use anchor_lang::prelude::*;
use anchor_spl::token::{
    burn, mint_to, transfer, Burn, Mint, MintTo, Token, TokenAccount, Transfer,
};
use anchor_spl::{memo::Memo, token_2022::Token2022};
use raydium_clmm_cpi::{
    cpi,
    program::RaydiumClmm,
    states::{AmmConfig, ObservationState, PoolState},
};

declare_id!("DUhqJ2aRVM1LRishh9MpBfBU3aexWitptW2JUL64zUCh");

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
            vault.secondary_total_tokens == 0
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
        require!(
            actual_tokens == vault.total_tokens,
            VaultError::InvalidVaultState
        );
        require!(
            ctx.accounts.share_mint.supply == vault.total_shares,
            VaultError::InvalidVaultState
        );
        let fee = (amount as u128)
            .checked_mul(100)
            .and_then(|value| value.checked_div(10_000))
            .ok_or(VaultError::MathOverflow)?
            .try_into()
            .map_err(|_| VaultError::MathOverflow)?;
        let net_amount = amount.checked_sub(fee).ok_or(VaultError::MathOverflow)?;
        require!(net_amount > 0, VaultError::DepositTooSmall);

        let shares = calculate_deposit_shares(net_amount, vault.total_tokens, vault.total_shares)?;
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
        vault.total_tokens = vault
            .total_tokens
            .checked_add(net_amount)
            .ok_or(VaultError::MathOverflow)?;
        vault.total_shares = vault
            .total_shares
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
            vault.secondary_total_tokens == 0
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
        require!(
            ctx.accounts.vault_token_account.amount == vault.total_tokens
                && ctx.accounts.share_mint.supply == vault.total_shares,
            VaultError::InvalidVaultState
        );
        require!(
            shares_to_burn <= ctx.accounts.user_share_account.amount
                && shares_to_burn <= vault.total_shares,
            VaultError::InsufficientShares
        );

        let tokens_out =
            calculate_withdraw_tokens(shares_to_burn, vault.total_tokens, vault.total_shares)?;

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
        vault.total_tokens = vault
            .total_tokens
            .checked_sub(tokens_out)
            .ok_or(VaultError::InvalidVaultState)?;
        vault.total_shares = vault
            .total_shares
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
    ) -> Result<()> {
        require!(amount_in > 0, VaultError::ZeroAmount);
        require!(minimum_amount_out > 0, VaultError::ZeroAmount);

        let token_mint = ctx.accounts.vault_state.token_mint;
        let secondary_token_mint = ctx.accounts.vault_state.secondary_token_mint;
        let pool_key = ctx.accounts.vault_state.raydium_pool;
        let vault_bump = ctx.accounts.vault_state.bump;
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
        require!(
            amount_in <= ctx.accounts.vault_token_account.amount,
            VaultError::InsufficientTokens
        );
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

        let zero_for_one = if mint_0 == token_mint && mint_1 == secondary_token_mint {
            true
        } else if mint_1 == token_mint && mint_0 == secondary_token_mint {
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
        let input_vault_mint = ctx.accounts.token_mint.to_account_info();
        let output_vault_mint = ctx.accounts.secondary_token_mint.to_account_info();

        let input_before = ctx.accounts.vault_token_account.amount;
        let output_before = ctx.accounts.secondary_vault_token_account.amount;
        let cpi_accounts = cpi::accounts::SwapSingleV2 {
            payer: ctx.accounts.vault_state.to_account_info(),
            amm_config: ctx.accounts.amm_config.to_account_info(),
            pool_state: ctx.accounts.pool_state.to_account_info(),
            input_token_account: ctx.accounts.vault_token_account.to_account_info(),
            output_token_account: ctx.accounts.secondary_vault_token_account.to_account_info(),
            input_vault,
            output_vault,
            observation_state: ctx.accounts.observation_state.to_account_info(),
            token_program: ctx.accounts.token_program.to_account_info(),
            token_program_2022: ctx.accounts.token_program_2022.to_account_info(),
            memo_program: ctx.accounts.memo_program.to_account_info(),
            input_vault_mint,
            output_vault_mint,
        };
        let token_mint_seed = token_mint.as_ref();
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
        let actual_amount_out = ctx
            .accounts
            .secondary_vault_token_account
            .amount
            .checked_sub(output_before)
            .ok_or(VaultError::InvalidVaultState)?;
        require!(
            actual_amount_out >= minimum_amount_out,
            VaultError::SlippageExceeded
        );
        let amount_spent = input_before
            .checked_sub(ctx.accounts.vault_token_account.amount)
            .ok_or(VaultError::InvalidVaultState)?;
        require!(amount_spent == amount_in, VaultError::InvalidVaultState);

        let vault = &mut ctx.accounts.vault_state;
        vault.total_tokens = ctx.accounts.vault_token_account.amount;
        vault.secondary_total_tokens = ctx.accounts.secondary_vault_token_account.amount;
        Ok(())
    }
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
    pub paused: bool,
    pub bump: u8,
}

impl VaultState {
    pub const LEN: usize = 8 + (32 * 8) + (8 * 3) + 1 + 1;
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
