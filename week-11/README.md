# Week 11 — AMM и концентрированная ликвидность (CLMM)

## Цель

Создать в Solana Devnet два учебных SPL-токена, Raydium CLMM-пул и одну позицию ликвидности с заданным ценовым диапазоном. Vault не менялся; swap и управление позицией через Vault относятся к следующим неделям.

Для транзакций используется официальный [Raydium SDK V2 demo](https://github.com/raydium-io/raydium-sdk-V2-demo) и закреплённая версия `@raydium-io/raydium-sdk-v2@0.2.87-alpha`. Скрипты принимают только Solana Devnet: перед работой они проверяют genesis hash сети. Ключ кошелька загружается локально из `ANCHOR_WALLET` или `~/.config/solana/id.json`; ключ не копируется в проект и не выводится.

## AMM и CLMM

AMM (automated market maker) задаёт обменный курс и исполнение сделок математической формулой по резервам пула. В обычном AMM ликвидность распределена по всему допустимому диапазону цен. Капитал простаивает на уровнях, где сделки не происходят.

CLMM (concentrated liquidity market maker) позволяет поставщику ликвидности выбрать нижнюю и верхнюю границы цены. Внутри этого диапазона капитал используется эффективнее; за его пределами позиция перестаёт участвовать в обменах и не получает комиссии. При выходе цены за диапазон позиция остаётся в пуле, но становится односторонней — в одном из токенов. Чтобы снова зарабатывать комиссии, диапазон нужно переместить или открыть новую позицию.

Более узкий диапазон может приносить большую долю комиссий на тот же капитал, если сделки проходят внутри диапазона. Одновременно цена чаще выходит за его границы, после чего комиссии перестают начисляться, поэтому за позицией нужно чаще следить и менять диапазон.

## Параметры и фактический результат

| Параметр | Результат |
|---|---|
| Сеть | Devnet |
| Кошелёк | [8e4137ux92gPoVgbAhx3kSYiaG927NWeuj5BDfXinfSF](https://explorer.solana.com/address/8e4137ux92gPoVgbAhx3kSYiaG927NWeuj5BDfXinfSF?cluster=devnet) |
| Raydium CLMM Program ID | [DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH](https://explorer.solana.com/address/DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH?cluster=devnet) |
| AMM config | [CD4aJtX11cqTCAc83nxSPkkh5JW2yjD6uwHeovjqQ1qu](https://explorer.solana.com/address/CD4aJtX11cqTCAc83nxSPkkh5JW2yjD6uwHeovjqQ1qu?cluster=devnet) |
| Комиссия / tick spacing | 0.25% / 60 |
| Mint A — W11A, 6 decimals | [6j2Zgf3zVJ4A98qVPpBYZ1s8q8Ea4XrqqcAtbGLt38xq](https://explorer.solana.com/address/6j2Zgf3zVJ4A98qVPpBYZ1s8q8Ea4XrqqcAtbGLt38xq?cluster=devnet) |
| Mint B — W11B, 6 decimals | [F3Qyz9uuMWzwFGXCwCn2DVbY4TubYbNTBgb2yP8QJBpk](https://explorer.solana.com/address/F3Qyz9uuMWzwFGXCwCn2DVbY4TubYbNTBgb2yP8QJBpk?cluster=devnet) |
| Выпуск каждого токена | 10,000; исходный supply и баланс кошелька подтверждены |
| Pool ID | [889kbXvW5YXzx9qpfwLw3NbhKQMsGMccPhYRRzNCVrH1](https://explorer.solana.com/address/889kbXvW5YXzx9qpfwLw3NbhKQMsGMccPhYRRzNCVrH1?cluster=devnet) |
| Начальная цена | 1 W11B за 1 W11A |
| Текущая цена при проверке | 1 W11B за 1 W11A |
| Заданный диапазон | 0.9–1.1 W11B за W11A |
| Диапазон после выравнивания по тикам | 0.8976324433–1.0941693603; ticks `-1080..900` |
| Ликвидность пула / позиции | `2272708300` |

Цена указана в порядке mint A / mint B, который проверяется по состоянию пула в сети. Поскольку decimals обоих mint равны 6, начальная цена 1:1 не требует пересчёта масштаба. Диапазон выбран примерно на ±10% вокруг начальной цены; ближайшие допустимые тики определяются spacing 60.

В пуле фактически находится **100 W11A** и **119.465675 W11B**. После открытия позиции остаток на кошельке составляет **9,900 W11A** и **9,880.534325 W11B**. Текущая цена осталась равна начальной и находится внутри диапазона.

## Аккаунты Devnet

Полный набор публичных параметров, mint/ATA, pool vaults, observation state, bitmap extension, тиков, позиции и подписей транзакций находится в [`devnet-pool.json`](./devnet-pool.json). Файл не содержит секретов.

| Аккаунт | Адрес |
|---|---|
| W11A token account кошелька | [7NTpHNciScTY8tvx28yTxBqBxXVWv7GiZJMcthrhGDhS](https://explorer.solana.com/address/7NTpHNciScTY8tvx28yTxBqBxXVWv7GiZJMcthrhGDhS?cluster=devnet) |
| W11B token account кошелька | [FMx4MbVrzQLU7FeN6FXy3ytS2cF1woMGzbRdFyqsNVsX](https://explorer.solana.com/address/FMx4MbVrzQLU7FeN6FXy3ytS2cF1woMGzbRdFyqsNVsX?cluster=devnet) |
| Pool vault A | [q8B7jJ7nMqSgYadpj391CSHYqxLZUfXBwaforkUcFEJ](https://explorer.solana.com/address/q8B7jJ7nMqSgYadpj391CSHYqxLZUfXBwaforkUcFEJ?cluster=devnet) |
| Pool vault B | [Bwrth27u6ZP5o1jZ88WcxW6QDFK6UGbs7pDMvcPvCQcd](https://explorer.solana.com/address/Bwrth27u6ZP5o1jZ88WcxW6QDFK6UGbs7pDMvcPvCQcd?cluster=devnet) |
| Observation state | [BpeiTF6gHJwscV7Fu7aJ68T4gVakSnEk1if5nHtV8Zys](https://explorer.solana.com/address/BpeiTF6gHJwscV7Fu7aJ68T4gVakSnEk1if5nHtV8Zys?cluster=devnet) |
| Tick-array bitmap extension | [7aHnisaQ1HvZ2jC8y9Dd16iS1ArJoHa2JHdvm1R3qbkv](https://explorer.solana.com/address/7aHnisaQ1HvZ2jC8y9Dd16iS1ArJoHa2JHdvm1R3qbkv?cluster=devnet) |
| Tick array lower / upper | [6s3FhRpQUxSx9zntMKDvLQP6Nb1QgJxev6NsNqBLt8tR](https://explorer.solana.com/address/6s3FhRpQUxSx9zntMKDvLQP6Nb1QgJxev6NsNqBLt8tR?cluster=devnet) / [498nJAxiAEFVQdGiGyKKKHWtjZQKoJxZJ1jXfZpXpFHr](https://explorer.solana.com/address/498nJAxiAEFVQdGiGyKKKHWtjZQKoJxZJ1jXfZpXpFHr?cluster=devnet) |
| Personal position | [ArZjKXYhGivamFiiZNNTPw5fUWTKc1uSoTKyTf7gbzku](https://explorer.solana.com/address/ArZjKXYhGivamFiiZNNTPw5fUWTKc1uSoTKyTf7gbzku?cluster=devnet) |
| Position NFT mint (Token-2022) | [3C97idnj1yXa97hgfXF6ZKsA3qicoQuMmq67mU2fMfYZ](https://explorer.solana.com/address/3C97idnj1yXa97hgfXF6ZKsA3qicoQuMmq67mU2fMfYZ?cluster=devnet) |
| Position NFT token account кошелька | [3Z42o5qPh5GPMgB7vouf6pkxaCJai142c4E99cxpFEZm](https://explorer.solana.com/address/3Z42o5qPh5GPMgB7vouf6pkxaCJai142c4E99cxpFEZm?cluster=devnet) |

`protocolPosition` и Metaplex metadata PDA также сохранены в конфигурации как дополнительные адреса. На момент проверки они не были инициализированы отдельными аккаунтами; NFT использует Token-2022 metadata extension.

## Подтверждённые транзакции

Все восемь транзакций получили статус **Finalized**, поле ошибки отсутствует:

| Действие | Devnet Explorer |
|---|---|
| Создание mint W11A | [4yCa3VoFVDoqKMMmmZJ6s1K2PnY42y2mKgiJH9dqivusi9WFuGEWKPja1t2te2e7zZbwjnVRuKycjmK1vdffwh6r](https://explorer.solana.com/tx/4yCa3VoFVDoqKMMmmZJ6s1K2PnY42y2mKgiJH9dqivusi9WFuGEWKPja1t2te2e7zZbwjnVRuKycjmK1vdffwh6r?cluster=devnet) |
| Создание ATA W11A | [2Fhzc9Zx6G5u5r1hQMznmSfBBWPDNMcZyNLhABbmcDcT8y5YZSaQuhiAcCPAMWmc34JJpETHZT34Ac4X3QBrf53B](https://explorer.solana.com/tx/2Fhzc9Zx6G5u5r1hQMznmSfBBWPDNMcZyNLhABbmcDcT8y5YZSaQuhiAcCPAMWmc34JJpETHZT34Ac4X3QBrf53B?cluster=devnet) |
| Выпуск W11A | [4qqXWJBKqoafzDAGAQkNKAgChSBaujYXXB1XzCF8siA11ruu5wRr8aBPSr4CBEHPEJUR3vd297ELepkXKCGE9Qt9](https://explorer.solana.com/tx/4qqXWJBKqoafzDAGAQkNKAgChSBaujYXXB1XzCF8siA11ruu5wRr8aBPSr4CBEHPEJUR3vd297ELepkXKCGE9Qt9?cluster=devnet) |
| Создание mint W11B | [2R7jtiW68PNBH4WfoT2FhuP1XPJpzVaPDKakJBANz2NCJBNMQ9S3eAbdMqfxtatFZPhhGhAhTwUfAvq5t52UuGTL](https://explorer.solana.com/tx/2R7jtiW68PNBH4WfoT2FhuP1XPJpzVaPDKakJBANz2NCJBNMQ9S3eAbdMqfxtatFZPhhGhAhTwUfAvq5t52UuGTL?cluster=devnet) |
| Создание ATA W11B | [2FbyxHqBZ2dSA1PDAa3vTpJMntnRgFYvH1mz6dUkPMV6n5rP6uuK7uqHskBxttTw2Pf7jXW85LGTqjnkgFtar7tA](https://explorer.solana.com/tx/2FbyxHqBZ2dSA1PDAa3vTpJMntnRgFYvH1mz6dUkPMV6n5rP6uuK7uqHskBxttTw2Pf7jXW85LGTqjnkgFtar7tA?cluster=devnet) |
| Выпуск W11B | [5TPx2e7ktDVuCmLVJRMeG1MzykVfRYqg6W5pfvJ5KWf4hfLXR6ChXuQ5j3g935UCdwsBR5ZZW6jBzoxRamGiKVuE](https://explorer.solana.com/tx/5TPx2e7ktDVuCmLVJRMeG1MzykVfRYqg6W5pfvJ5KWf4hfLXR6ChXuQ5j3g935UCdwsBR5ZZW6jBzoxRamGiKVuE?cluster=devnet) |
| Создание CLMM pool | [5o7brzj8ajUHjLL5KfaSbGSwKCunR6GNbGWutt1oL8a3fFEKQjpgtLcUVShLreDxFebZMLbKQZaAkK4HxHDJzU6b](https://explorer.solana.com/tx/5o7brzj8ajUHjLL5KfaSbGSwKCunR6GNbGWutt1oL8a3fFEKQjpgtLcUVShLreDxFebZMLbKQZaAkK4HxHDJzU6b?cluster=devnet) |
| Открытие CLMM position | [L93ZdUSkKTmF6NwFp3HhmqCW7Nu7jULaH8utw889qPprkWsFPuzzotcSYg8pjRhzHwx3TK6rsZaBR8nhtFhfY4B](https://explorer.solana.com/tx/L93ZdUSkKTmF6NwFp3HhmqCW7Nu7jULaH8utw889qPprkWsFPuzzotcSYg8pjRhzHwx3TK6rsZaBR8nhtFhfY4B?cluster=devnet) |

До операций в кошельке было 2.54029044 SOL; после создания токенов, пула и позиции осталось **2.37813456 SOL**. Фактическое уменьшение баланса — 0.16215588 SOL, включая rent новых аккаунтов; суммарные сетевые комиссии восьми транзакций — 0.000175 SOL.

## Запуск скриптов

```bash
cd week-11
yarn install --frozen-lockfile
yarn build
yarn tokens:devnet
yarn pool:devnet
yarn position:devnet
yarn info:devnet
```

Для другого пути к восстановленному кошельку задайте `ANCHOR_WALLET=/путь/к/id.json`. Не копируйте этот файл в репозиторий. Скрипты проверяют сохранённые mint, pool и personal position и пропускают уже выполненные операции; скрипт информации повторно проверяет supply/балансы, owner NFT, vault liquidity и статусы подписей.

### Совместимость SDK

У Raydium SDK `getPoolInfoFromRpc` ожидает уже существующие tick arrays и падает на только что созданном пустом пуле. Для чтения пула до открытия позиции скрипты используют `getSimplePoolInfo` и on-chain RPC данные. Позиция NFT создана через Token-2022, поэтому её наличие и владельца скрипты проверяют напрямую по personal-position account и NFT ATA, а не через SDK owner cache, который не включил этот Token-2022 аккаунт в данном запуске.

## Готовность к Week 12

Week 11 завершена: тестовые mint, пул, vault accounts и NFT-позиция доступны в Devnet; адреса и подписи сохранены. Week 12 может использовать этот пул для отдельной работы над swap. Swap через Liquidity Vault и управление позицией здесь не реализованы.
