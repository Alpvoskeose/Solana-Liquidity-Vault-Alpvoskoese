# Liquidity Vault — Week 09

## Цель

Реализовать депозит SPL-токенов и пропорциональный выпуск share-токенов.

## Реализовано

- Депозит с 1-процентной комиссией.
- Проверка минимального депозита в один целый токен.
- Административная пауза депозита.
- Зафиксированный fee wallet SPL-токенов.
- CPI-переводы в vault и fee wallet.
- CPI mint_to для share-токенов.
- Защита от подмены mint, token accounts и карточки.

## Как работает депозит

Пользователь создаёт карточку, передаёт `amount` и получает долю vault через share-mint. Программа отдельно переводит 1% комиссии на fee wallet и нетто-сумму в vault. Обновление accounting-полей выполняется только после успешных CPI в одной транзакции.

```mermaid
flowchart LR
    User[Пользователь] -->|deposit: 99%| Vault[Vault Token Account]
    User -->|1% fee| Fee[Fee Wallet]
    Vault -->|mint_to shares| Share[Share Mint]
    Share --> User
```

## Формула shares

```text
fee = amount * 100 / 10000
net_amount = amount - fee

first:  shares = net_amount
later:  shares = net_amount * total_shares / total_tokens
```

Расчёты используют `u128` для промежуточного умножения и округление вниз. Нулевой результат отклоняется как `SharesTooSmall`.

## Учёт балансов

`total_tokens` и `total_shares` являются бухгалтерским состоянием программы. Фактические SPL-балансы находятся в vault token account и share mint. Прямой перевод в vault изменяет реальный баланс, но не accounting-состояние, поэтому депозит отклоняется, если реальный баланс vault не равен `total_tokens`. Внешнее сжигание shares отражается в supply share-mint и приводит к `InvalidVaultState`, если не совпадает с `total_shares`. Карточка не является фактическим балансом shares: токены могут быть переданы другим кошелькам.

## Комиссия и минимум

Комиссия равна `amount * 100 / 10000`, то есть 1%. Комиссия не входит в vault и не формирует долю пользователя. Минимум — `10^decimals` минимальных единиц, для mint с 6 decimals это ровно 1_000_000.

## Pause

Поле `paused` в VaultState по умолчанию равно false. Только vault admin может вызвать `set_paused(true|false)`. Пока пауза включена, deposit возвращает `VaultPaused`.

## Аккаунты и PDA

| Аккаунт | Seeds |
|---|---|
| VaultState | `["vault", token_mint]` |
| Vault token account | `["vault_tokens", token_mint]` |
| Share mint | `["share_mint", token_mint]` |
| UserCard | `["user_card", vault_state, user]` |

`VaultState::LEN = 186`, `UserCard::LEN = 89`.

## Инструменты

| Инструмент | Версия |
|---|---|
| Rust/Cargo | 1.100.0 |
| Solana CLI | 2.3.0 |
| Anchor CLI | 0.31.1 |
| Node.js | 24.22.2 |
| Yarn | 1.22.22 |
| SPL Token SDK | 0.4.9 |

## Сборка и тестирование

```bash
cd week-09
corepack yarn@1.22.22 install --frozen-lockfile
anchor build
cargo test --locked
anchor test --skip-build
corepack yarn@1.22.22 tsc --noEmit
```

Интеграционные тесты проверяют vault, repeat cards, three deposits, fee, SPL balances, pause, insufficient balance, подмены fee wallet и card.

## Devnet

Скрипт:

```bash
cd week-09
solana config set --url devnet
corepack yarn@1.22.22 deposit:devnet
```

Он создаёт независимый тестовый mint, vault, fee wallet, card и выполняет первый депозит. Devnet deployment считается выполненным только после успешного `anchor deploy --provider.cluster devnet` и реальной подтверждённой транзакции.

Текущий wallet: `8e4137ux92gPoVgbAhx3kSYiaG927NWeuj5BDfXinfSF`.

Результат devnet: деплой не выполнен, поскольку wallet имеет недостаточно SOL для rent-программы (требуется примерно 1.70 SOL). Один faucet-запрос был отклонён rate limit. Реальная транзакция депозита отсутствует.

Отдельный Program ID недели 09: `92dT9GDc4vmdbXaxJsxhoJbxWF2uHjiqHkPvsbFyU6Lk`.

## Известные ограничения

- Нет withdraw и закрытия карточки.
- Нет Raydium.
- Devnet не задеплоен до явного запуска с подтверждённым RPC и SOL балансом.
