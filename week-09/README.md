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

Деплой выполнен в **Solana Devnet** для отдельного Program ID Week 09. Адреса и операции ниже считаны из завершённого запуска `deposit:devnet`; перечисленные транзакции имеют статус **Finalized**.

```bash
cd week-09
solana config set --url devnet
anchor deploy --provider.cluster devnet
ANCHOR_PROVIDER_URL=https://api.devnet.solana.com \
ANCHOR_WALLET="$HOME/.config/solana/id.json" \
  corepack yarn@1.22.22 deposit:devnet
```

Скрипт создаёт отдельный тестовый mint, vault, fee wallet, карточку и выполняет депозит 100 токенов. Каждый запуск создаёт независимый набор аккаунтов.

| Ресурс | Адрес и Devnet Explorer |
|---|---|
| Wallet / admin | [8e4137ux92gPoVgbAhx3kSYiaG927NWeuj5BDfXinfSF](https://explorer.solana.com/address/8e4137ux92gPoVgbAhx3kSYiaG927NWeuj5BDfXinfSF?cluster=devnet) |
| Program ID | [92dT9GDc4vmdbXaxJsxhoJbxWF2uHjiqHkPvsbFyU6Lk](https://explorer.solana.com/address/92dT9GDc4vmdbXaxJsxhoJbxWF2uHjiqHkPvsbFyU6Lk?cluster=devnet) |
| ProgramData | [CX7i1CHp9ekKSXUUke2wdLMoq2t18qCEYxPy6NJtZWek](https://explorer.solana.com/address/CX7i1CHp9ekKSXUUke2wdLMoq2t18qCEYxPy6NJtZWek?cluster=devnet) |
| Token mint (6 decimals) | [HudLvijXqnMDqReSarK5B7K8YwixnZxaof4HJG2azdSK](https://explorer.solana.com/address/HudLvijXqnMDqReSarK5B7K8YwixnZxaof4HJG2azdSK?cluster=devnet) |
| Vault state | [66fP7xURsJWHRtNd66wXUMFBXuiAkUJUu6rB2Ui88Geg](https://explorer.solana.com/address/66fP7xURsJWHRtNd66wXUMFBXuiAkUJUu6rB2Ui88Geg?cluster=devnet) |
| Share mint | [83Vq7eMWLpaGLCuiXgy8YHXBNmYs16Xw4Bzo2xkwXHSc](https://explorer.solana.com/address/83Vq7eMWLpaGLCuiXgy8YHXBNmYs16Xw4Bzo2xkwXHSc?cluster=devnet) |
| Vault token account | [4xEXEmvbKd8rRTykAzi6dQgVZuU4ppzGRpnpzvg556AM](https://explorer.solana.com/address/4xEXEmvbKd8rRTykAzi6dQgVZuU4ppzGRpnpzvg556AM?cluster=devnet) |
| Fee wallet token account | [jUCDCdoU8ca3EG7Nw6nF8k4zp4TaBymTruFbTaXB82E](https://explorer.solana.com/address/jUCDCdoU8ca3EG7Nw6nF8k4zp4TaBymTruFbTaXB82E?cluster=devnet) |
| User card | [4bmSRPUUeTP2fsP6dPeBZAVP78q6gsPU8bXW7xvKVnpr](https://explorer.solana.com/address/4bmSRPUUeTP2fsP6dPeBZAVP78q6gsPU8bXW7xvKVnpr?cluster=devnet) |
| User token account | [2obSYH5X2ijFDibhGnMpjRi94498ta2uzgLLKe971cUv](https://explorer.solana.com/address/2obSYH5X2ijFDibhGnMpjRi94498ta2uzgLLKe971cUv?cluster=devnet) |
| User share account | [2ZdP71prcLawSeSTJ9TazdsJqsm2C1mSGEYN17PxRZwv](https://explorer.solana.com/address/2ZdP71prcLawSeSTJ9TazdsJqsm2C1mSGEYN17PxRZwv?cluster=devnet) |

### Подтверждённые транзакции

| Операция | Signature | Статус |
|---|---|---|
| Деплой программы | [dA8GbUiaRRYThnmCUMgcXWqQxWdt3sGr6J39HLUAeYbsVTbTFjaeYkbLszh8A4bKcLhzX8SwgvFNTjD7XqF24Jx](https://explorer.solana.com/tx/dA8GbUiaRRYThnmCUMgcXWqQxWdt3sGr6J39HLUAeYbsVTbTFjaeYkbLszh8A4bKcLhzX8SwgvFNTjD7XqF24Jx?cluster=devnet) | Finalized |
| Инициализация vault | [4gKSMtQpvyBnxgyR6zCuTQS9SGqKhG9E7Xnp2GUDx2s8KAwR4k8pG2YgAtHawLPnaT5qZUKEcL5hSWQXRTWSWHA3](https://explorer.solana.com/tx/4gKSMtQpvyBnxgyR6zCuTQS9SGqKhG9E7Xnp2GUDx2s8KAwR4k8pG2YgAtHawLPnaT5qZUKEcL5hSWQXRTWSWHA3?cluster=devnet) | Finalized |
| Создание user card | [4TkL58TGsXqmmdCwMtnFCbXnVFRHkfR89JBhEsGjMauR1SJtzK9JJkSJoJC67vdEgSTiWFbSDCJBPttc69Ecj6uf](https://explorer.solana.com/tx/4TkL58TGsXqmmdCwMtnFCbXnVFRHkfR89JBhEsGjMauR1SJtzK9JJkSJoJC67vdEgSTiWFbSDCJBPttc69Ecj6uf?cluster=devnet) | Finalized |
| Deposit | [3TJLGmuHZ5RzpXDPC4g8V1XXQjpQVR9xr1jn9hsFhgW7QuwdNwaUqfGBWMNjJVWiHfLdYNLzt4iVtJ4iQPAuUZZv](https://explorer.solana.com/tx/3TJLGmuHZ5RzpXDPC4g8V1XXQjpQVR9xr1jn9hsFhgW7QuwdNwaUqfGBWMNjJVWiHfLdYNLzt4iVtJ4iQPAuUZZv?cluster=devnet) | Finalized |

Депозит `100.000000` токенов дал `99.000000` shares и перечислил `1.000000` токен в fee wallet. После транзакции: vault balance и `total_tokens` — `99_000_000` минимальных единиц; share supply, пользовательский share balance и `total_shares` — `99_000_000`; карточка содержит `deposited = 99_000_000`, `shares = 99_000_000`; fee wallet получил `1_000_000`. Исходный пользовательский token account после депозита: 0.

Деплой подтверждён `solana confirm` со статусом Finalized. `solana program show` подтвердил Program ID, ProgramData и upgrade authority. Баланс wallet после деплоя и сценария депозита: **1.88217732 SOL**. В ходе работы RPC однажды ответил HTTP 429; повтор запроса завершился успешно.

### Фактические проверки

- Week 08 integration tests: **5 passed, 0 failed**.
- Week 09 Rust unit tests: **7 passed, 0 failed**.
- Week 09 localnet integration tests: **7 passed, 0 failed**.
- Week 09 TypeScript type-check: успешно.
- Week 09 SBF build: успешно.
- Devnet init, deposit, fee transfer и share mint: выполнены и подтверждены.

## Известные ограничения

- Нет withdraw и закрытия карточки.
- Нет Raydium.
