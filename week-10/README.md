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

Program ID: `6rVURfzadvbRYtRddazvyAVcZLuzXcApjdxYnZzTj3Wh`. Ссылка на [адрес в Devnet Explorer](https://explorer.solana.com/address/6rVURfzadvbRYtRddazvyAVcZLuzXcApjdxYnZzTj3Wh?cluster=devnet) дана для проверки статуса; программа не задеплоена.

Деплой был начат, но не завершён: публичный Devnet RPC вернул HTTP 429 во время загрузки buffer, а `solana program show` не находит Program ID. Поэтому успешной deployment-транзакции, Devnet Vault, депозита/вывода и настоящих Explorer-ссылок на эти операции пока нет. Inner Instructions Burn/Transfer проверяются скриптом и локальными CPI-тестами; Devnet-транзакции для них пока не создавались.

Последняя проверенная сумма в кошельке: **0.05386468 SOL**. Размер Week 10 SBF — 359,360 bytes, оценка rent-exempt deployment — **1.82619904 SOL**. Для повторного деплоя и тестовых аккаунтов следует иметь около **1.85 SOL**; нужно пополнить примерно на **1.80 SOL**. Faucet повторно не вызывался.

| Ресурс | Адрес |
|---|---|
| Test wallet / admin | [8e4137ux92gPoVgbAhx3kSYiaG927NWeuj5BDfXinfSF](https://explorer.solana.com/address/8e4137ux92gPoVgbAhx3kSYiaG927NWeuj5BDfXinfSF?cluster=devnet) |
| Program ID (ещё не создан в сети) | [6rVURfzadvbRYtRddazvyAVcZLuzXcApjdxYnZzTj3Wh](https://explorer.solana.com/address/6rVURfzadvbRYtRddazvyAVcZLuzXcApjdxYnZzTj3Wh?cluster=devnet) |

Для создания независимого тестового набора:

```bash
cd week-10
solana config set --url devnet
anchor deploy --provider.cluster devnet
ANCHOR_PROVIDER_URL=https://api.devnet.solana.com \
ANCHOR_WALLET="$HOME/.config/solana/id.json" \
  corepack yarn@1.22.22 withdraw:devnet
```

Скрипт делает deposit 100 токенов, выводит 50 shares и затем оставшиеся 49 shares. Он проверяет фактические token balances, share supply и поля vault/card. Дополнительно извлекает Inner Instructions частичного withdraw и утверждает наличие CPI `burn` и `transfer`.

## Ограничения

- Нет закрытия карточки, Raydium и web UI.
- При внешнем изменении vault token balance или share mint supply операции отклоняются; синхронизация состояния не реализована.
- Devnet деплой и withdraw ещё не завершены из-за ограничений RPC и недостаточного остатка после неудачной загрузки программы.
