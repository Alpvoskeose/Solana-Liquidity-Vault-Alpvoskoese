# Week 13 — управление CLMM-позицией через Vault

## Цель и архитектура

Week 13 расширяет Liquidity Vault управлением одной позицией Raydium CLMM: открыть позицию, собирать комиссии, закрыть позицию и ребалансировать активы. Все операции с позицией выполняются Anchor-программой через CPI; token accounts и NFT позиции контролирует PDA Vault. Отдельный скрипт создаёт временный торговый кошелёк только локально и напрямую меняет токены через официальный Raydium SDK, чтобы генерировать комиссии для активной позиции.

- `vault_state` хранит mint-пару, балансы обоих хранилищ, shares и состояние позиции.
- Открытие создаёт position NFT и добавляет ликвидность в выбранном диапазоне. NFT token account принадлежит PDA Vault.
- Сбор комиссий, уменьшение ликвидности и закрытие позиции идут CPI в Raydium CLMM с подписью Vault PDA.
- Для исключения неверной share-бухгалтерии deposit/withdraw блокируются при активной позиции или ненулевом балансе второго токена. После закрытия позиции и обмена остатка обратно на W11A эти операции снова доступны.
- Скрипт отказывается от пула с активными reward emissions: управление дополнительными наградами не реализовано.

В обычном AMM ликвидность участвует в обменах на всём ценовом диапазоне. CLMM концентрирует её между нижним и верхним тиками; за пределами диапазона позиция становится односторонней и не зарабатывает торговые комиссии. Узкий диапазон может повысить долю комиссий на задействованный капитал, но цена быстрее его покидает, поэтому позицию надо чаще отслеживать и ребалансировать.

## Devnet-адреса

| Объект | Адрес |
|---|---|
| Vault Week 13 Program ID | [HoP4zCHEA73gfjMkJie5tXxszwyYACBPbEP4fGBDbKgr](https://explorer.solana.com/address/HoP4zCHEA73gfjMkJie5tXxszwyYACBPbEP4fGBDbKgr?cluster=devnet) |
| ProgramData | [Cd4BZ8EBB2rScJgCzTWn8BZgqyEFuNCipN21mDQgosLa](https://explorer.solana.com/address/Cd4BZ8EBB2rScJgCzTWn8BZgqyEFuNCipN21mDQgosLa?cluster=devnet) |
| Raydium CLMM Program ID | [DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH](https://explorer.solana.com/address/DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH?cluster=devnet) |
| Пул W11A/W11B | [889kbXvW5YXzx9qpfwLw3NbhKQMsGMccPhYRRzNCVrH1](https://explorer.solana.com/address/889kbXvW5YXzx9qpfwLw3NbhKQMsGMccPhYRRzNCVrH1?cluster=devnet) |
| W11A mint, 6 decimals | [6j2Zgf3zVJ4A98qVPpBYZ1s8q8Ea4XrqqcAtbGLt38xq](https://explorer.solana.com/address/6j2Zgf3zVJ4A98qVPpBYZ1s8q8Ea4XrqqcAtbGLt38xq?cluster=devnet) |
| W11B mint, 6 decimals | [F3Qyz9uuMWzwFGXCwCn2DVbY4TubYbNTBgb2yP8QJBpk](https://explorer.solana.com/address/F3Qyz9uuMWzwFGXCwCn2DVbY4TubYbNTBgb2yP8QJBpk?cluster=devnet) |
| Vault state PDA | [DhemQHSGW47JgzeBfJKNyPbbvnkFYizSpYfNkURdfudz](https://explorer.solana.com/address/DhemQHSGW47JgzeBfJKNyPbbvnkFYizSpYfNkURdfudz?cluster=devnet) |
| W11A Vault token account | [EcUW5vww74Y7K1433mCYNL9AjcMAdWSmWViQY1pveN1f](https://explorer.solana.com/address/EcUW5vww74Y7K1433mCYNL9AjcMAdWSmWViQY1pveN1f?cluster=devnet) |
| W11B Vault token account | [3r85DbFMRReWZwKRwVHRfnzWeBxi3MLYLjxtWp1zJczQ](https://explorer.solana.com/address/3r85DbFMRReWZwKRwVHRfnzWeBxi3MLYLjxtWp1zJczQ?cluster=devnet) |
| Share mint | [6fTppcHyKZzqUQ6CZmspLBGunFTE9e5me3MkM8p3hzpi](https://explorer.solana.com/address/6fTppcHyKZzqUQ6CZmspLBGunFTE9e5me3MkM8p3hzpi?cluster=devnet) |

Pool vaults, AMM config, observation state, tick-array bitmap extension, token accounts, PDA positions and all signatures are recorded in [`devnet-vault.json`](./devnet-vault.json). Two positions were opened and closed during the exercise:

1. NFT [7opsV5dybp5APo5hRXLiwfhzJ6787zqTeDogzJ75wHU5](https://explorer.solana.com/address/7opsV5dybp5APo5hRXLiwfhzJ6787zqTeDogzJ75wHU5?cluster=devnet), personal position [EN1nu1bRa8ZF1W1CgqxCU4xfb9y7SBh79ova38mJyUfL](https://explorer.solana.com/address/EN1nu1bRa8ZF1W1CgqxCU4xfb9y7SBh79ova38mJyUfL?cluster=devnet).
2. Rebalanced NFT [Hxh7qrqYzsLdu7KPR1s6GLpdkJLsXTvEKyT6fib8S7XJ](https://explorer.solana.com/address/Hxh7qrqYzsLdu7KPR1s6GLpdkJLsXTvEKyT6fib8S7XJ?cluster=devnet), personal position [GYUY2EXyYRCSsyr4uMXbbru9Ev3spNX8aP1wXXqzxeSD](https://explorer.solana.com/address/GYUY2EXyYRCSsyr4uMXbbru9Ev3spNX8aP1wXXqzxeSD?cluster=devnet).

Обе позиции использовали ticks `-540..480`, диапазон цены W11B/W11A `0.9474346644..1.0491681375` (около ±5% от spot price). На конец сценария активной позиции нет.

## Подтверждённые Devnet-результаты

Деплой выполнен существующим бинарником размером `622112` байт и Program ID через TPU (`--use-tpu-client --use-quic`; `--use-rpc` не использовался). Хэш бинарника и слот записаны в конфигурации.

| Сценарий | Результат и Explorer |
|---|---|
| Deploy Week 13 | [3X4Yy78kyBAEojaszp2m8ZDzPXfybCqG3gmD1fEScfL7vsZnp9ymqKZW4QKCbv8ht8DVHVAZBztDLdpNe78GkApQ](https://explorer.solana.com/tx/3X4Yy78kyBAEojaszp2m8ZDzPXfybCqG3gmD1fEScfL7vsZnp9ymqKZW4QKCbv8ht8DVHVAZBztDLdpNe78GkApQ?cluster=devnet) |
| Инициализация Vault и депозит | [Initialize](https://explorer.solana.com/tx/66jCsShQBKxybh6kkuBty6Y5otJUiRC9uvfoAyTsAwmBU6pbaMy6TRqNhYjwXq93iYKr1XobhgQqfNRZK4gk1SMo?cluster=devnet), [deposit](https://explorer.solana.com/tx/2K41xKvToQSpafuzMnGe3AB3JxKEk8KGNKMGT8J3SqABwrbAEujACdFaqmyz3hQ68tY67oCz9vLStL559o7brmSk?cluster=devnet) |
| Swap через Vault CPI перед открытием позиции | [0.25 W11A → 0.249292 W11B](https://explorer.solana.com/tx/7bsGMf9pAkTdYdWPn9ST6Qj5gojtV2ehV5wDf2NBQHMRT7TftFpUajGwdm2WHX7JjHqsQsZtWE6M3EZGPqyunPN?cluster=devnet); цена `0.9997805843 → 0.9995612408` |
| Открытие первой позиции | [Open](https://explorer.solana.com/tx/r4zQswHwUEtMqXpYMbfdwG4gYewJCLpyzd7qxdPAYC4LcHLqG5kmKuUgEBTpNEuYVPXGHN4Ud2MbDhShrqJ5GNv?cluster=devnet) |
| Два прямых swap с отдельного кошелька `9rtNtZbhKghVaeqM84UW2DJxh2hHFgRp5aEhFvnUSjUz` | [25 W11A → 24.657056 W11B](https://explorer.solana.com/tx/kKVXDo1iLSsZqEytZ1bT4HEN76F6JtfkCfGYpSdBXw2PrgbfvhFzQF9g9jegE3NbZcgm2BQycWt6hxbYwNiXvPs?cluster=devnet), затем [25 W11B → 25.218031 W11A](https://explorer.solana.com/tx/2HwaYXiC6Yg4GGsQXWLVTAYUm4ZV3VGM6zaUSshQ2giR5kqgPfpjqdQL8A9VTFidj2ngUHxaKEMZPSS9emhnkEvj?cluster=devnet). Подписи транзакций — отдельный торговый кошелёк, Program ID Vault не является swap-программой этих двух сделок. Временный signer и его token accounts очищены; приватный ключ не сохранён в Git.
| Сбор комиссий позиции | [Collect](https://explorer.solana.com/tx/3Yv429SSaSwxGgSkPp5Gxz4MydATarFd3t2GyczW1q6vKUbFiZJ762YyxgDTzQ9b1jFL4CZidMwBvw5z85dtdD3D?cluster=devnet): `192` raw units (`0.000192`) каждого токена |
| Закрытие первой позиции | [Close](https://explorer.solana.com/tx/ZanBRQZpXxDSpqkQ5xf8R5PDTzSg8hUGPqzMA2ZKWmeTQFdtmWgArepBUtfAm86VW4s9i87SoqzhDwqqh1reNYu?cluster=devnet) |
| Ребалансировка: обратный swap и повторное открытие | [0.02 W11B → 0.019953 W11A](https://explorer.solana.com/tx/2CZZcJJWAjzBXJSZJyEfky3hYApwJe3hKEBg2Xxxxdn4JzQvYGp1HRYQBWCzXSNnUDLuaE2iV2pFmoXXAk2yo7xn?cluster=devnet), [reopen](https://explorer.solana.com/tx/3Fs4WcWcCir9FmJf8LHxf5KdbcCA9v62Dz7WJLe7H13uj12b2cyQ7bcznmNb9nqRGU59nN8CbZoVDPLi4APj6bZK?cluster=devnet) |
| Возврат к одному токену | [Close второй позиции](https://explorer.solana.com/tx/4eZs6FSbZ4rehsivinjc1MpUtifaVhpjCfTGKtMoK2PNEqhHgjX284tZJAnVZEy75BS8Xk7zfYTe4qsy9oBKh9Hm?cluster=devnet), [0.23051 W11B → 0.22995 W11A](https://explorer.solana.com/tx/5H4RFZHmc8s1hzaRt6eQHN1UgCHSr8TCcJsZGu3AWyQ8yoFdLAed9vNFBFUQJFxHxr77Gvq1tJg6EBFiUEKgaLu1?cluster=devnet) |
| Deposit/withdraw после закрытия позиции | [Deposit 1 W11A](https://explorer.solana.com/tx/5K7bvadEhm62xwQnCPBbKgXpMtLvxngsMrW3Jyhib8ur4WmpveGsRFP4AVPjG2dfPVG2HvPUPcw9i6tmfJF9fqHz?cluster=devnet) и [withdraw 990467 shares](https://explorer.solana.com/tx/3D6b7sPuzmWZBddfR4aCtiCraCcq6AATcHQKrC6kTQWFwFo61cCdEL4Y8xkgZcoiURJ6oP7oTZHTnaZwbV4M9kxa?cluster=devnet); share supply после сценария — `1,980,000` raw units |

Начальная цена пула перед первым swap была `0.9997805842820624` W11B за W11A. После всех swaps последнее записанное значение — `1.000026979498352`. Итоговые балансы Vault: `1.979067 W11A`, `0 W11B`; цена/доступная ликвидность пула остаются внешним состоянием Raydium.

До деплоя кошелёк имел `20.17665492 SOL`; после деплоя — `17.011519 SOL`; после setup и операций — `16.992491 SOL`. Разница на деплое составила `3.16513592 SOL`, включая rent loader-аккаунтов и комиссии. Текущий баланс сохранён в `devnet-vault.json`.

## Запуск

Из каталога `week-13` с установленными зависимостями.

```bash
yarn build
yarn typecheck
cargo test --manifest-path programs/liquidity_vault/Cargo.toml
yarn test
yarn test:mock
yarn test:raydium
```

`yarn test` запускает Vault и SPL-тесты на Localnet, а также mock-тесты журнала и проверку IDL. `yarn test:raydium` читает публичный снимок пула и бинарники Raydium/Metaplex из Devnet, затем запускает отдельный validator на loopback и отправляет все тестовые транзакции туда. Адрес источника можно передать через `SOLANA_RPC_URL`, порты Localnet — через `RAYDIUM_RPC_PORT` и `RAYDIUM_FAUCET_PORT`. Клиентский [IDL Week 13 v0.1.0](idl/liquidity_vault.json) сверяется с результатом `anchor build`.

### Восстановление ребалансировки

```bash
yarn position:rebalance primary-to-secondary 0.25 0.2
yarn position:rebalance --resume
```

Аргументы новой операции задают направление, сумму swap и базовую сумму новой позиции в пользовательских единицах соответствующих токенов. Для следующей операции после завершения или отмены используйте `--new` перед направлением.

Скрипт сохраняет подписанную транзакцию и checkpoint в `.devnet-tmp/rebalance.json` до отправки. При возобновлении он сверяет finalized-статус подписи, SPL-балансы, share supply, nonce позиции и её NFT. Повторная отправка возможна с той же подписью, пока blockhash действителен и состояние совпадает. Если исход истёкшей подписи неизвестен либо данные расходятся, сохраните журнал для ручной сверки. Транзакция с finalized-ошибкой допускает новую котировку при следующем `--resume` после проверки отката.

`--abort` завершает локальную операцию без новых транзакций, когда нет ожидающей подписи. Уже выполненные шаги сохраняются в сети. `yarn return:single-asset` позволяет вернуть средства к одному активу после сверки состояния и завершения журнала. Команды записи через Yarn используют `flock` в одном checkout. Операции под тем же администратором из другого checkout следует выполнять последовательно.

### Остальные команды Devnet

```bash
yarn setup:devnet
yarn swap:devnet primary-to-secondary 0.25
yarn position:open 0.2
yarn position:external-trades
yarn position:collect-fees
yarn return:single-asset
yarn accounting:resume
yarn verify:devnet
```

`position:external-trades` резервирует небольшой тестовый баланс отдельному локальному signer-файлу с правами `0600`, выполняет по одному swap в каждом направлении и возвращает остатки SOL/токенов. Файл игнорируется Git и удаляется после подтверждённой очистки. Программа развёртывается через TPU; скрипты Devnet проверяют genesis hash и работают только с Devnet.

## Проверки и ограничения

- Результаты повторных прогонов и статус развернутого бинарника описаны в [техническом аудите](../TECHNICAL_AUDIT.md).
- На Devnet подтверждены открытие, прямые swaps отдельного кошелька, комиссии, закрытие, обратные swaps, повторное открытие/закрытие и восстановление deposit/withdraw. В транзакциях Vault присутствует Raydium CPI; прямые сделки trader wallet адресованы CLMM напрямую.
- Devnet-скрипты используют общий интервал 1 секунда между RPC-запросами. Ошибку `429` обрабатывает транспорт Solana, а возобновление повторно проверяет статус подписи.
- Shares не оценивают активы внутри CLMM и не пересчитываются по рыночной стоимости. Поэтому доли можно безопасно вносить/погашать только когда позиция закрыта и вторичное хранилище пусто.
