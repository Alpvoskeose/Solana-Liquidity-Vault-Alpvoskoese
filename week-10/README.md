# Liquidity Vault — Week 10

## Цель

Добавить вывод токенов по shares с помощью SPL Token CPI `burn` и `transfer`, сохранив работу Week 09.

## Реализовано

- `withdraw(shares_to_burn)` с пропорциональным возвратом токенов.
- Пользователь подписывает сжигание собственных shares.
- Vault PDA подписывает перевод базовых токенов пользователю.
- Проверка пользователя, карточки, mint, token accounts, PDA и глобальных балансов.
- Сохранены deposit, комиссия 1%, минимальный депозит, pause/unpause.
- Вывод не облагается комиссией; пауза депозитов не блокирует вывод.

## Формула и пример

```text
tokens_out = shares_to_burn * total_tokens / total_shares
```

Формула использует `u128` для умножения, integer division с округлением вниз и checked conversion к `u64`. Например, при 150 токенах и 150 shares сжигание 50 shares возвращает 50 токенов. Если пользователь сжигает все оставшиеся shares, он получает весь остаток vault. Нулевое количество shares, нулевой расчёт токенов, превышение реального баланса или несогласованное состояние отклоняются.

## CPI и полномочия

`burn` вызывает SPL Token Program. Подписант — пользователь, который владеет share token account. Затем CPI `transfer` перемещает базовые токены из vault; его authority — PDA состояния vault. Программа подписывает вызов PDA через seeds `["vault", token_mint]` и сохранённый bump.

Администратор не может забрать токены обычной подписью: authority vault token account принадлежит PDA, а инструкция вывода требует принадлежащий пользователю share account и сжигает указанное количество shares. У программы нет административной инструкции для произвольного вывода.

## Аккаунты и учёт

| Аккаунт | Seeds |
|---|---|
| VaultState | `["vault", token_mint]` |
| Vault token account | `["vault_tokens", token_mint]` |
| Share mint | `["share_mint", token_mint]` |
| UserCard | `["user_card", vault_state, user]` |

`UserCard` хранит накопительные показатели: `deposited` и `shares` фиксируют исторические депозиты/выпуск, `withdrawn_tokens` и `burned_shares` — исторические выводы. Это журнал операций, а не текущий баланс кошелька: пользователь может передать shares другому адресу, который сможет их погасить с собственной карточкой. Глобальные `total_tokens` и `total_shares` уменьшаются при выводе.

Перед deposit/withdraw контракт сверяет фактический vault token balance с `total_tokens`, а share mint supply — с `total_shares`. Прямые переводы в vault или внешнее сжигание shares делают бухгалтерское состояние несогласованным, и операции блокируются `InvalidVaultState`, вместо незаметного искажения долей.

## Инструменты

| Инструмент | Версия |
|---|---|
| Rust / Cargo | 1.100.0 |
| Solana CLI | 2.3.0 |
| Anchor CLI / Anchor crates | 0.31.1 |
| Node.js | 24.22.2 |
| Yarn | 1.22.22 |
| `@solana/spl-token` | 0.4.9 |

Program ID Week 10: `6rVURfzadvbRYtRddazvyAVcZLuzXcApjdxYnZzTj3Wh`. Он отдельный от недель 08–09.

## Сборка и тестирование

```bash
cd week-10
corepack yarn@1.22.22 install --frozen-lockfile
anchor build
cargo test --locked
anchor test
corepack yarn@1.22.22 tsc --noEmit
```

Результат проверки: `cargo test --locked` — **13 passed**; `anchor test` — **11 passed**; `anchor build` и `yarn tsc --noEmit` завершились успешно. Интеграционные тесты включают Week 09 и проверяют частичный/полный вывод, нескольких пользователей, перевод shares между кошельками, нулевой и чрезмерный вывод, чужую карточку, подмену share/token accounts и согласованность SPL balances, supply и vault accounting.

## Devnet

Week 10 задеплоена в Devnet с Program ID, отдельным от предыдущих недель. Deployment подтверждён как `Finalized`; RPC возвращал HTTP 429, CLI ограничил deploy двумя попытками подписи, а сценарий проверки успешно завершился со встроенными паузами и повторами RPC.

| Ресурс | Devnet Explorer |
|---|---|
| Wallet / admin | [8e4137ux92gPoVgbAhx3kSYiaG927NWeuj5BDfXinfSF](https://explorer.solana.com/address/8e4137ux92gPoVgbAhx3kSYiaG927NWeuj5BDfXinfSF?cluster=devnet) |
| Program | [6rVURfzadvbRYtRddazvyAVcZLuzXcApjdxYnZzTj3Wh](https://explorer.solana.com/address/6rVURfzadvbRYtRddazvyAVcZLuzXcApjdxYnZzTj3Wh?cluster=devnet) |
| ProgramData | [9SNwD9YQLyi4opqed2aAS4HSsbfVTQ44gz5mqdFDnhTa](https://explorer.solana.com/address/9SNwD9YQLyi4opqed2aAS4HSsbfVTQ44gz5mqdFDnhTa?cluster=devnet) |
| Token mint | [87D3paK4JVuUFSPpSFKnxUjwYjon7dUj9vvNvDd1uBeJ](https://explorer.solana.com/address/87D3paK4JVuUFSPpSFKnxUjwYjon7dUj9vvNvDd1uBeJ?cluster=devnet) |
| Vault state | [B8sGeyY6prhQRLV8YKcWaqat72h9zBcTLZUcbgzHeyEn](https://explorer.solana.com/address/B8sGeyY6prhQRLV8YKcWaqat72h9zBcTLZUcbgzHeyEn?cluster=devnet) |
| Vault token account | [HDbrAnSR4QodD6XZ5Fo8bNzeyyDhyknrjverp1QVCCUG](https://explorer.solana.com/address/HDbrAnSR4QodD6XZ5Fo8bNzeyyDhyknrjverp1QVCCUG?cluster=devnet) |
| Share mint | [AjxdyrCZRUCn4d8vZVZMH4yHend7rzVEQnUyHfuJyaJ6](https://explorer.solana.com/address/AjxdyrCZRUCn4d8vZVZMH4yHend7rzVEQnUyHfuJyaJ6?cluster=devnet) |
| Fee wallet | [FjmVYU4qiioKkP3F3F3uSRPwdbWr2wXrzFh8EZEzwCmZ](https://explorer.solana.com/address/FjmVYU4qiioKkP3F3F3uSRPwdbWr2wXrzFh8EZEzwCmZ?cluster=devnet) |

Confirmed Devnet transactions:

| Операция | Подтверждённая транзакция |
|---|---|
| Deploy | [3YWk4y39g9qqvoKAWSTAX9E7LKGd1UZt1uwetB3vy5XWGpMH5WLyExK9hy9u4ovfszFmbjMpZqb7YDuYW266GudG](https://explorer.solana.com/tx/3YWk4y39g9qqvoKAWSTAX9E7LKGd1UZt1uwetB3vy5XWGpMH5WLyExK9hy9u4ovfszFmbjMpZqb7YDuYW266GudG?cluster=devnet) |
| Initialize vault | [2kv5sAakQDMwmq1SbsefGVLXDDmuCGgB8gfzRKYBsXjdaPXXAzD8MKUzu1c5JG25JY7KehwJ1swzgjzJmBgas4Dg](https://explorer.solana.com/tx/2kv5sAakQDMwmq1SbsefGVLXDDmuCGgB8gfzRKYBsXjdaPXXAzD8MKUzu1c5JG25JY7KehwJ1swzgjzJmBgas4Dg?cluster=devnet) |
| Create user card | [3rhSAQFjtA4ZL5d9u9n5SquiMm3QSB9LBKcahC3jX1tgA6KYL9dwiBtN8rZuUib1MAaa9mfdTNchXHPY6rNSTrCb](https://explorer.solana.com/tx/3rhSAQFjtA4ZL5d9u9n5SquiMm3QSB9LBKcahC3jX1tgA6KYL9dwiBtN8rZuUib1MAaa9mfdTNchXHPY6rNSTrCb?cluster=devnet) |
| Deposit 100 tokens | [35h91NVpW7EJ1rAbZdg3S9yahXSStpeW8giM1UGtmssgAfM9Soyyo4rpnLQHDq1ztPcvJk5RtMrrnRgBDeA7sV4](https://explorer.solana.com/tx/35h91NVpW7EJ1rAbZdg3S9yahXSStpeW8giM1UGtmssgAfM9Soyyo4rpnLQHDq1ztPcvJk5RtMrrnRgBDeA7sV4?cluster=devnet) |
| Partial withdraw 50 shares | [5jvHqxncSiMGuQWsKpBow1nu52TDCqUxktfGoguDLeQNcxbzfmgeqBoAuP7S5dghXWsmpJP1G9nyoYLqGnxQkxJp](https://explorer.solana.com/tx/5jvHqxncSiMGuQWsKpBow1nu52TDCqUxktfGoguDLeQNcxbzfmgeqBoAuP7S5dghXWsmpJP1G9nyoYLqGnxQkxJp?cluster=devnet) |
| Full withdraw remaining 49 shares | [21i36PYeum93QHgPmEd7Y2X68RSP2T76r3ZNvB4rpV6KtXw3ZCxiJaRwzjG463Fw131iacKLa8Z4GyeQsgrZzZ21](https://explorer.solana.com/tx/21i36PYeum93QHgPmEd7Y2X68RSP2T76r3ZNvB4rpV6KtXw3ZCxiJaRwzjG463Fw131iacKLa8Z4GyeQsgrZzZ21?cluster=devnet) |

Сценарий внёс 100 токенов: 1 токен (1%) перечислен в fee wallet, а 99 поступили в vault и были выпущены как 99 shares. Частичный вывод 50 shares вернул 50 токенов; полный вывод оставшихся 49 shares вернул 49. После вывода баланс пользователя — 99 токенов, баланс vault и supply shares — нулевые. Для обоих выводов внутренний учёт совпал с SPL token account и mint supply. В Inner Instructions частичного withdraw подтверждены CPI `burn` и `transfer`.

На момент проверки кошелёк содержит **2.54029044 SOL**. Прерванный предыдущий buffer (359,360 bytes, rent **1.82642764 SOL**) был закрыт с возвратом SOL кошельку; затем сохранённый SBF был загружен под тем же Program ID. Деплой не затрагивал программы предыдущих недель.

Повторить сценарий с новым набором адресов можно так:

```bash
cd week-10
ANCHOR_PROVIDER_URL=https://api.devnet.solana.com \
ANCHOR_WALLET="$HOME/.config/solana/id.json" \
  corepack yarn@1.22.22 withdraw:devnet
```

Скрипт делает deposit 100 токенов, выводит 50 shares и затем оставшиеся 49 shares. Он проверяет фактические token balances, share supply и поля vault/card. Дополнительно извлекает Inner Instructions частичного withdraw и утверждает наличие CPI `burn` и `transfer`.

## Ограничения

- Нет закрытия карточки, Raydium и web UI.
- При внешнем изменении vault token balance или share mint supply операции отклоняются; синхронизация состояния не реализована.
