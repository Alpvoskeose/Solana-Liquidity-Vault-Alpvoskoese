# Week 12 — Swap через Raydium CLMM

## Цель

Добавить к Liquidity Vault второе SPL-хранилище и выполнить обмен W11A на W11B в существующем Raydium CLMM пуле через CPI. Swap разрешён только администратору Vault, а `minimum_amount_out` ограничивает допустимое проскальзывание. Новая программа Week 12 развернута отдельно; предыдущие недели не менялись.

## Архитектура и безопасность

- `vault_state` — PDA состояния, привязанный к mint W11A.
- Два SPL token account принадлежат PDA состояния: основной для W11A и дополнительный для W11B.
- Mint share-токена тоже контролируется PDA.
- Для вызова `swap` нужен signer-администратор, совпадающий с `vault_state.admin`. Программа проверяет ID Raydium, настроенный pool, mint-пару, AMM config, observation state, оба pool vault и соответствие фактических балансов сохранённому состоянию.
- Программа вызывает официальный Raydium CLMM `swap_v2` через CPI и передаёт PDA как подписанта, используя seeds `["vault", mint_W11A, bump]`. Внешняя транзакция подписана администратором, но authority исходных токенов — PDA; пользователь не может напрямую распоряжаться активами Vault.
- TypeScript-скрипт получает точную котировку через Raydium SDK V2 и задаёт минимум с допуском 1% (99% от ожидаемого выхода). On-chain программа передаёт этот минимум Raydium; выход ниже минимума отклоняется атомарно.

## Адреса Devnet

Все параметры доступны в [`devnet-vault.json`](./devnet-vault.json).

| Объект | Адрес |
|---|---|
| Vault Week 12 Program ID | [DUhqJ2aRVM1LRishh9MpBfBU3aexWitptW2JUL64zUCh](https://explorer.solana.com/address/DUhqJ2aRVM1LRishh9MpBfBU3aexWitptW2JUL64zUCh?cluster=devnet) |
| Raydium CLMM Program ID | [DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH](https://explorer.solana.com/address/DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH?cluster=devnet) |
| CLMM pool W11A/W11B | [889kbXvW5YXzx9qpfwLw3NbhKQMsGMccPhYRRzNCVrH1](https://explorer.solana.com/address/889kbXvW5YXzx9qpfwLw3NbhKQMsGMccPhYRRzNCVrH1?cluster=devnet) |
| AMM config | [CD4aJtX11cqTCAc83nxSPkkh5JW2yjD6uwHeovjqQ1qu](https://explorer.solana.com/address/CD4aJtX11cqTCAc83nxSPkkh5JW2yjD6uwHeovjqQ1qu?cluster=devnet) |
| W11A mint, 6 decimals | [6j2Zgf3zVJ4A98qVPpBYZ1s8q8Ea4XrqqcAtbGLt38xq](https://explorer.solana.com/address/6j2Zgf3zVJ4A98qVPpBYZ1s8q8Ea4XrqqcAtbGLt38xq?cluster=devnet) |
| W11B mint, 6 decimals | [F3Qyz9uuMWzwFGXCwCn2DVbY4TubYbNTBgb2yP8QJBpk](https://explorer.solana.com/address/F3Qyz9uuMWzwFGXCwCn2DVbY4TubYbNTBgb2yP8QJBpk?cluster=devnet) |
| Vault state PDA | [CPzv7PpkErdF2kLABAskgJH9myfpKhDGizANgHj24Z3F](https://explorer.solana.com/address/CPzv7PpkErdF2kLABAskgJH9myfpKhDGizANgHj24Z3F?cluster=devnet) |
| W11A Vault token account | [soiGXKmtg6cc1wR23kahZGhh1FY3USfmqwCi4pQX9NN](https://explorer.solana.com/address/soiGXKmtg6cc1wR23kahZGhh1FY3USfmqwCi4pQX9NN?cluster=devnet) |
| W11B Vault token account | [Co2SQjL2gZ3bRZJ8WRL44ztYSu2QhkZ2jduLEjyhxWAH](https://explorer.solana.com/address/Co2SQjL2gZ3bRZJ8WRL44ztYSu2QhkZ2jduLEjyhxWAH?cluster=devnet) |
| Share mint | [H8NtKKJdVVERzvamn5ZnJbJdK47xaBwcoJgGqFhVPza3](https://explorer.solana.com/address/H8NtKKJdVVERzvamn5ZnJbJdK47xaBwcoJgGqFhVPza3?cluster=devnet) |

Pool token vaults are `q8B7jJ7nMqSgYadpj391CSHYqxLZUfXBwaforkUcFEJ` and `Bwrth27u6ZP5o1jZ88WcxW6QDFK6UGbs7pDMvcPvCQcd`; observation state is `BpeiTF6gHJwscV7Fu7aJ68T4gVakSnEk1if5nHtV8Zys`; tick-array bitmap extension is `7aHnisaQ1HvZ2jC8y9Dd16iS1ArJoHa2JHdvm1R3qbkv`. These public accounts are also recorded in the JSON configuration.

## Проверенный результат

Цена указана как W11B за W11A. До успешного обмена она составляла `1`; после обмена — `0.9997805842820624`.

| Баланс Vault | До swap | После успешного swap |
|---|---:|---:|
| W11A | 1.98 | 1.73 |
| W11B | 0 | 0.249347 |
| Share supply | 1.98 | 1.98 |

Успешный обмен: `0.25 W11A`; котировка и фактический выход — `0.249347 W11B`; минимум (99%) — `0.246853 W11B`. Подтверждённая транзакция содержит inner instruction Raydium CLMM CPI: [Explorer](https://explorer.solana.com/tx/2kSFgYP89tMYDzGTvwmYREiy62TSycr6k4EKLzH13g51Sms4xSwSAk9pBaLyS65ma6a4pHL79DyAWgBG1b7pofwS?cluster=devnet).

Контролируемый отказ был отправлен с `minimum_amount_out = 0.498584 W11B`, вдвое выше котировки `0.249292 W11B`. Devnet подтвердил ошибку Raydium `TooLittleOutputReceived` (custom error 6018). Inner CPI присутствует в метаданных отказавшей транзакции; атомарный rollback сохранил оба баланса и цену пула. Комиссия неуспешной транзакции — 5,000 lamports: [Explorer](https://explorer.solana.com/tx/2tzTdAxNH6dvKVEvnooMzagiZGZdA8dY7TQTJjZusR9uvvpjoEc5u96C7bPSATGdRj4T6ZXdkWHwwVgxDxvdjokc?cluster=devnet).

После публикации программы кошелёк имел `0.18552412 SOL`; после Vault setup, депозита и обеих swap-транзакций остаток составил `0.17665492 SOL`. На каждую swap-транзакцию списана комиссия 5,000 lamports. Setup включает аренду созданных аккаунтов и комиссии.

## Запуск и проверка

Из каталога `week-12` (кошелёк берётся локально из `ANCHOR_WALLET` либо стандартного `~/.config/solana/id.json`; ключ не хранится в проекте):

```bash
yarn install --frozen-lockfile
yarn build
yarn typecheck
yarn test
yarn setup:devnet
yarn swap:devnet success
yarn swap:devnet slippage-fail
yarn verify:devnet
```

Скрипты требуют Devnet genesis hash, сверяют Program ID и сохранённые адреса, проверяют подписи/балансы и пропускают уже записанные swaps. Отрицательный сценарий сначала проверяет ожидаемую ошибку симуляцией, затем отправляет одну реальную транзакцию без preflight и сохраняет signature сразу после отправки. Проверка on-chain статуса подтверждает Raydium error и CPI; тестовая симуляция не выдаётся за транзакцию.

Проверки выполнения: сборка Anchor, TypeScript typecheck, 16 unit-тестов Rust и 11 интеграционных тестов Localnet прошли. Devnet-проверка подтвердила состояние Vault, успешный CPI, реальную on-chain slippage-ошибку и ожидаемые отказные условия.

## Ограничения

Share-токен и прежняя бухгалтерия рассчитаны на однотокенные активы. После swap Vault хранит W11A и W11B, но проект не реализует совместную оценку этих активов или переоценку shares. Поэтому deposit и withdraw блокируются, пока вторичный баланс не равен нулю; их нельзя безопасно использовать как будто Vault держит только W11A. Управление CLMM-позицией и swap от имени пользователей не реализованы.
