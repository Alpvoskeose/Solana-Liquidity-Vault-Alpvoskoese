# Week 13 — управление CLMM-позицией через Vault

## Цель

Добавить к Liquidity Vault управление одной позицией Raydium CLMM: открыть позицию, собирать накопленные комиссии, закрыть позицию, а также безопасно подготовить Vault к повторному размещению ликвидности. Все операции с позицией выполняются программой через CPI; authority — PDA Vault. Предыдущие недели не меняются.

## AMM, CLMM и диапазон

В обычном AMM ликвидность обычно участвует в обмене по всему ценовому диапазону. В CLMM поставщик задаёт нижнюю и верхнюю границы: его ликвидность используется только пока цена находится внутри этого диапазона. При выходе цены за границу позиция становится односторонней и перестаёт зарабатывать торговые комиссии до возвращения цены в диапазон либо ребалансировки.

Скрипт открытия вычисляет границы примерно на 5% ниже и выше текущей цены и округляет их по tick spacing пула. Это учебный стартовый диапазон, а не инвестиционная рекомендация. Более узкий диапазон может эффективнее использовать капитал и получать большую долю комиссий, но быстрее становится неактивным и требует чаще отслеживать цену и ребалансировать позицию.

Цена и границы не зафиксированы в документации: их следует получать перед операцией через `yarn verify:devnet` и `yarn position:open`. Цена CLMM меняется после каждого обмена.

## Реализация

- `vault_state` хранит детерминированные адреса NFT mint, NFT token account, Raydium personal position, диапазон и ликвидность позиции.
- Открытие создаёт позицию с NFT, принадлежащим PDA Vault, и добавляет ликвидность в ту же транзакцию с проверкой допустимых сумм токенов.
- Сбор комиссий, уменьшение ликвидности и закрытие позиции выполняются CPI в Raydium CLMM. Вызовы с PDA authority подписываются `invoke_signed`.
- Скрипты сверяют сохранённые адреса с PDA, выводят текущий баланс/цену, проверяют подтверждённые транзакции и наличие Raydium inner instruction.
- Текущий share accounting оценивает только базовый токен, а не совокупную стоимость токенов и ликвидности позиции. Поэтому deposit/withdraw блокируются при активной позиции или ненулевых вторичных активах. Программа не выпускает shares после торговли или управления позицией.
- Пулы с активными reward emissions пока отклоняются скриптами: сбор таких наград не реализован.

## Публичные Devnet-адреса

| Объект | Адрес |
|---|---|
| Настроенный Program ID Week 13 | [HoP4zCHEA73gfjMkJie5tXxszwyYACBPbEP4fGBDbKgr](https://explorer.solana.com/address/HoP4zCHEA73gfjMkJie5tXxszwyYACBPbEP4fGBDbKgr?cluster=devnet) |
| Raydium CLMM Program ID | [DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH](https://explorer.solana.com/address/DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH?cluster=devnet) |
| Пул W11A/W11B | [889kbXvW5YXzx9qpfwLw3NbhKQMsGMccPhYRRzNCVrH1](https://explorer.solana.com/address/889kbXvW5YXzx9qpfwLw3NbhKQMsGMccPhYRRzNCVrH1?cluster=devnet) |
| W11A mint, 6 decimals | [6j2Zgf3zVJ4A98qVPpBYZ1s8q8Ea4XrqqcAtbGLt38xq](https://explorer.solana.com/address/6j2Zgf3zVJ4A98qVPpBYZ1s8q8Ea4XrqqcAtbGLt38xq?cluster=devnet) |
| W11B mint, 6 decimals | [F3Qyz9uuMWzwFGXCwCn2DVbY4TubYbNTBgb2yP8QJBpk](https://explorer.solana.com/address/F3Qyz9uuMWzwFGXCwCn2DVbY4TubYbNTBgb2yP8QJBpk?cluster=devnet) |

Pool vaults, AMM config, wallet, expected token order and RPC are recorded in [`devnet-vault.json`](./devnet-vault.json). Vault account addresses and position details are filled in only after their actual Devnet transactions succeed.

**Статус Devnet:** программа Week 13 не развернута, Vault и позиция Week 13 не созданы; подтверждённых транзакций Week 13 нет. Поэтому ссылки на Program ID выше показывают только настроенный публичный адрес, а не подтверждение публикации. Последний известный баланс кошелька из предыдущей проверки — `0.17665492 SOL`; текущий баланс здесь не перепроверялся. Бинарник занимает `622112` байт. Rent-exempt расчёт Devnet для ProgramData (622157 байт с метаданными loader) и Program account (36 байт) составляет `3.1612078 SOL` и `0.00083312 SOL` соответственно, итого минимум `3.16204092 SOL` только для конечных аккаунтов, до комиссий и возможного временного буфера. При указанном последнем балансе средств недостаточно; деплой и платные Devnet-операции не выполнялись.

## Команды

Запускайте из каталога `week-13`. Кошелёк загружается локально из `ANCHOR_WALLET` или стандартного `~/.config/solana/id.json`; ключи не хранятся в проекте.

```bash
yarn install --frozen-lockfile
yarn build
yarn typecheck
cargo test --manifest-path programs/liquidity_vault/Cargo.toml
```

После пополнения Devnet-кошелька и отдельного деплоя с Program ID из `Anchor.toml`:

```bash
yarn setup:devnet
yarn verify:devnet
yarn swap:devnet primary-to-secondary 0.25
yarn position:open 0.2
yarn position:verify
yarn position:collect-fees
yarn position:close
yarn return:single-asset
yarn position:rebalance primary-to-secondary 0.25
```

`setup:devnet` идемпотентен к уже созданным аккаунтам и существующему депозиту. До открытия позиции необходимо иметь достаточный баланс обоих токенов в Vault; swap возможен только без активной позиции. `return:single-asset` закрывает позицию и меняет весь остаток вторичного токена обратно на основной. `position:rebalance` закрывает текущую позицию, выполняет заданный swap и открывает позицию снова; проверяйте баланс и цену перед запуском. Каждый платный шаг требует Devnet SOL на комиссию и rent.

## Проверки и фактический результат

- `anchor build` — успешно после последних изменений программы.
- `yarn typecheck` — успешно после добавления скриптов позиции и ребалансировки.
- `cargo test --manifest-path programs/liquidity_vault/Cargo.toml` — 13 Rust unit tests passed.
- `anchor test --provider.cluster localnet` — 12 integration tests passed, включая проверку, что deposit/withdraw не меняют токен- и share-балансы при наличии вторичных активов.
- Реальный Devnet CPI, создание позиции, сбор комиссий и закрытие не выполнялись из-за недостатка средств на деплой; результаты не симулировались и не представлены как подтверждённые.
