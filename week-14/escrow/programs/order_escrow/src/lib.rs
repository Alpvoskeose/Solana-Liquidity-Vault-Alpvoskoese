use anchor_lang::prelude::*;
use anchor_lang::system_program;

declare_id!("2GQrEeMiNQFpzMyESucpfymbcm8dKYwnQEjf9M8sQFmD");

pub const MAX_DEADLINE_SECONDS: i64 = 30 * 24 * 60 * 60;
pub const MAX_ARBITRATION_SECONDS: i64 = 7 * 24 * 60 * 60;

#[program]
pub mod order_escrow {
    use super::*;

    pub fn create_and_fund_order(
        ctx: Context<CreateOrder>,
        order_id: [u8; 16],
        amount: u64,
        deadline: i64,
        arbitration_seconds: i64,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let arbitration_end = validate_schedule(now, deadline, arbitration_seconds)?;
        require!(amount > 0, EscrowError::InvalidAmount);
        require!(order_id != [0; 16], EscrowError::InvalidOrderId);
        let client = ctx.accounts.client.key();
        let maker = ctx.accounts.maker.key();
        let arbiter = ctx.accounts.arbiter.key();
        require!(
            client != maker && client != arbiter && maker != arbiter
                && maker != Pubkey::default() && arbiter != Pubkey::default()
                && ctx.accounts.maker.data_is_empty() && ctx.accounts.arbiter.data_is_empty(),
            EscrowError::InvalidParticipants
        );

        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.to_account_info(),
                system_program::Transfer {
                    from: ctx.accounts.client.to_account_info(),
                    to: ctx.accounts.order.to_account_info(),
                },
            ),
            amount,
        )?;

        ctx.accounts.order.set_inner(Order {
            client, maker, arbiter, order_id, amount, created_at: now, deadline, arbitration_end,
            status: OrderStatus::Funded, bump: ctx.bumps.order,
        });
        Ok(())
    }

    pub fn release_payment(ctx: Context<SettleOrder>) -> Result<()> {
        settle(ctx, OrderStatus::Released)
    }

    pub fn refund_order(ctx: Context<SettleOrder>) -> Result<()> {
        settle(ctx, OrderStatus::Refunded)
    }
}

fn validate_schedule(now: i64, deadline: i64, duration: i64) -> Result<i64> {
    let wait = deadline.checked_sub(now).ok_or(EscrowError::Arithmetic)?;
    require!(
        (1..=MAX_DEADLINE_SECONDS).contains(&wait)
            && (1..=MAX_ARBITRATION_SECONDS).contains(&duration),
        EscrowError::InvalidSchedule
    );
    deadline.checked_add(duration).ok_or_else(|| error!(EscrowError::Arithmetic))
}

fn permitted(order: &Order, signer: Pubkey, now: i64, next: OrderStatus) -> bool {
    if next == OrderStatus::Funded {
        return false;
    }
    if now < order.deadline {
        return match next {
            OrderStatus::Released => signer == order.client,
            OrderStatus::Refunded => signer == order.maker,
            OrderStatus::Funded => false,
        };
    }
    if now < order.arbitration_end {
        return signer == order.arbiter;
    }
    next == OrderStatus::Refunded && signer == order.client
}

fn settle(ctx: Context<SettleOrder>, next: OrderStatus) -> Result<()> {
    let order = &mut ctx.accounts.order;
    require!(order.status == OrderStatus::Funded, EscrowError::TerminalOrder);
    require!(
        permitted(order, ctx.accounts.authority.key(), Clock::get()?.unix_timestamp, next),
        EscrowError::EscrowUnauthorized
    );
    let recipient = &ctx.accounts.destination;
    let expected = if next == OrderStatus::Released { order.maker } else { order.client };
    require_keys_eq!(recipient.key(), expected, EscrowError::WrongDestination);
    let info = order.to_account_info();
    let remaining = info.lamports().checked_sub(order.amount).ok_or(EscrowError::EscrowBalance)?;
    require!(
        remaining >= Rent::get()?.minimum_balance(info.data_len()),
        EscrowError::EscrowBalance
    );
    // Compute both balances before mutating either account.
    let received = recipient.lamports().checked_add(order.amount).ok_or(EscrowError::Arithmetic)?;
    **info.try_borrow_mut_lamports()? = remaining;
    **recipient.to_account_info().try_borrow_mut_lamports()? = received;
    order.status = next;
    Ok(())
}

#[derive(Accounts)]
#[instruction(order_id: [u8; 16])]
pub struct CreateOrder<'info> {
    #[account(mut)]
    pub client: Signer<'info>,
    pub maker: SystemAccount<'info>,
    pub arbiter: SystemAccount<'info>,
    #[account(
        init, payer = client, space = 8 + Order::INIT_SPACE,
        seeds = [b"order", client.key().as_ref(), order_id.as_ref()], bump,
    )]
    pub order: Account<'info, Order>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SettleOrder<'info> {
    pub authority: Signer<'info>,
    #[account(
        mut, seeds = [b"order", order.client.as_ref(), order.order_id.as_ref()],
        bump = order.bump,
    )]
    pub order: Account<'info, Order>,
    #[account(mut)]
    pub destination: SystemAccount<'info>,
}

#[account]
#[derive(InitSpace)]
pub struct Order {
    pub client: Pubkey,
    pub maker: Pubkey,
    pub arbiter: Pubkey,
    pub order_id: [u8; 16],
    pub amount: u64,
    pub created_at: i64,
    pub deadline: i64,
    pub arbitration_end: i64,
    pub status: OrderStatus,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, InitSpace, PartialEq, Eq)]
pub enum OrderStatus {
    Funded,
    Released,
    Refunded,
}

#[error_code]
pub enum EscrowError {
    #[msg("Order amount must be positive")]
    InvalidAmount,
    #[msg("The order identifier cannot be all zeros")]
    InvalidOrderId,
    #[msg("Client, maker and arbiter must be distinct wallet addresses")]
    InvalidParticipants,
    #[msg("Deadline or arbitration duration is out of bounds")]
    InvalidSchedule,
    #[msg("Order is already settled")]
    TerminalOrder,
    #[msg("This signer cannot perform the escrow action at this time")]
    EscrowUnauthorized,
    #[msg("Escrow cannot pay the recorded amount and retain rent exemption")]
    EscrowBalance,
    #[msg("The destination must be the wallet recorded for this action")]
    WrongDestination,
    #[msg("Arithmetic overflow")]
    Arithmetic,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permissions_at_exact_boundaries() {
        let order = Order {
            client: Pubkey::new_unique(), maker: Pubkey::new_unique(), arbiter: Pubkey::new_unique(),
            order_id: [1; 16], amount: 10, created_at: 0, deadline: 10, arbitration_end: 15,
            status: OrderStatus::Funded, bump: 255,
        };
        for now in [9, 10, 14, 15, i64::MAX] {
            let early = now < 10;
            let arbitration = (10..15).contains(&now);
            for (key, release, refund) in [
                (order.client, early, now >= 15),
                (order.maker, false, early),
                (order.arbiter, arbitration, arbitration),
                (Pubkey::new_unique(), false, false),
            ] {
                assert_eq!(permitted(&order, key, now, OrderStatus::Released), release);
                assert_eq!(permitted(&order, key, now, OrderStatus::Refunded), refund);
            }
        }
    }

    #[test]
    fn schedule_bounds_and_overflow() {
        assert_eq!(validate_schedule(10, 11, 1).unwrap(), 12);
        assert!(validate_schedule(10, 10, 1).is_err());
        assert!(validate_schedule(10, 11, 0).is_err());
        assert!(validate_schedule(10, 11 + MAX_DEADLINE_SECONDS, 1).is_err());
        assert!(validate_schedule(10, 11, MAX_ARBITRATION_SECONDS + 1).is_err());
        assert!(validate_schedule(i64::MAX - 1, i64::MAX, 1).is_err());
    }
}
