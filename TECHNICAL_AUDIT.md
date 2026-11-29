# Технический аудит Liquidity Vault — Weeks 08–13

Исходная проверка от 2026-11-29 выполнена на `f90d777` (`Complete Week 13 Devnet CLMM lifecycle`). Дополнение от 2026-11-30 охватывает изменения Week 13 после `232550c` и `32b0006`.

## Дополнение Week 13 от 2026-11-30

- **Учёт средств.** На старом Localnet-бинарнике прямое SPL-пополнение действующего primary vault воспроизвело `InvalidVaultState` (6006) при следующем депозите. Обновлённые `deposit` и `withdraw` в одноактивном режиме берут фактический primary balance и share supply. Изменение учитывает пополнения primary и частичное внешнее сжигание shares при наличии владельцев долей. Модель сохраняет округление вниз и блокирует пользовательские операции при активной позиции или ненулевом secondary.
- **Crash Test на Localnet.** Три пользователя последовательно вносили и погашали shares по меняющемуся курсу. После каждой успешной или отклонённой операции тест сверял пользовательские SPL-балансы, fee wallet, UserCard, VaultState и share supply. Начальные 30 000 000 raw units сошлись с суммой средств пользователей, комиссии и vault. Последний вывод забрал остаток округления. Повторный вывод был отклонён. Новый депозит и полный вывод прошли.
- **Настоящий Raydium CPI на Localnet.** Пять тестов проверили exact-input swap, откат slippage (Raydium 6018), NFT у Vault PDA, сбор комиссии после реального трейда, повторный collect, откат close при недостижимом minimum-out, восстановление после finalized close/swap/open и обратный swap всего secondary. Ветка истечения неизвестной подписи проверялась через заданную границу валидности. Снимок аккаунтов прочитан из Devnet в слоте `527699229`, ProgramData — в слоте `527699236`. SHA-256 Raydium `60255f5ce990ef6ac6847e2316400d2dc2cb83968cb885bf44d6dfac2531ad43`. Authority двух копий SPL mint назначена временному Localnet payer для финансирования фикстуры. Инструкции отправлялись только на Localnet.
- **Mock-проверки.** Семь тестов покрыли прерывание перед и после отправки, восстановление с исходной подписью, повтор после finalized-ошибки, отказ при неопределённости RPC или расхождении состояния, точность параметров и границу `u64`. Подменены RPC и переходы состояния. Файловый журнал записывается через рабочую реализацию. [Тесты восстановления](week-13/tests/rebalance_mock.ts)
- **Сборка и IDL.** `anchor build`, `yarn typecheck` и 13 Rust-тестов прошли. Основной `anchor test` дал 21 pass, включая 13 тестов Vault/SPL, семь mock-проверок и одну проверку IDL. Пять CPI-тестов прошли в отдельном запуске. Версионируемый артефакт совпал с IDL из сборки и сохранил ABI Week 13. [Anchor IDL v0.1.0](week-13/idl/liquidity_vault.json)
- **Devnet read-only.** Finalized slot `527699431` подтвердил primary `1,979,067`, secondary `0`, share supply `1,980,000`, nonce `2` и отсутствие активной позиции. Баланс кошелька `16.992491 SOL`. Сверка ProgramData в слоте `527700435` подтвердила SHA-256 прежнего Devnet-бинарника. В рамках дополнения выполнено только чтение Devnet.

## Краткий вывод исходного аудита

Учебный on-chain прототип прошёл повторные Rust-тесты, Localnet integration-тесты и проверку TypeScript. В Devnet пакетно проверены 48 опубликованных подписей и отдельно прочитаны транзакции, аккаунты программ, ProgramData, токен-балансы и NFT. Единственная транзакция с ошибкой — намеренно отклонённый Week 12 swap из-за slippage (`Custom 6018`); это ожидаемое поведение, а не ошибка программы.

Во время аудита не отправлялись новые платные транзакции и не выполнялся деплой. Недавние изменения ограничивают частоту RPC в Week 13 verifier после подтверждённых `429`; Program ID и бинарник Week 13 не менялись. Баланс кошелька, прочитанный в Devnet: **16.992491 SOL**.

**Оценка готовности:** подтверждённая Devnet-основа учебного проекта, но не production-ready backend для пользовательских средств. Главные оставшиеся задачи — автоматизированные тесты Raydium CPI/позиционных сценариев, восстановление многошаговых операций и production-grade управление upgrade authority.

## Статус недель

| Неделя | Реализация и Devnet | Повторные локальные проверки | Статус |
|---|---|---|---|
| 08 | PDA `VaultState`, share mint, token account и user card. Программа `4sPijvz6HPcDKjFx8BWZEomVy5G3N1oJpeZXMCtPL2qs`; deployment и инициализация подтверждены. | `cargo test`: 1; Localnet: 5; TypeScript: pass. | Pass |
| 09 | Deposit, 1% fee и mint shares. Программа `92dT9GDc4vmdbXaxJsxhoJbxWF2uHjiqHkPvsbFyU6Lk`; Devnet депозит 100 токенов. | `cargo test`: 7; Localnet: 7; TypeScript: pass. | Pass |
| 10 | Пропорциональный withdraw, burn shares и SPL transfer через PDA. Программа `6rVURfzadvbRYtRddazvyAVcZLuzXcApjdxYnZzTj3Wh`; Devnet partial/full withdraw. | `cargo test`: 13; Localnet: 11; TypeScript: pass. | Pass |
| 11 | Два SPL mint, Raydium CLMM pool и NFT-позиция. Anchor Vault-программы на этой неделе нет. | Raydium SDK TypeScript build: pass; on-chain адреса и аккаунты проверены через Devnet RPC. | Pass |
| 12 | Второе хранилище, admin-only swap через Raydium CPI и `minimum_amount_out`. Программа `DUhqJ2aRVM1LRishh9MpBfBU3aexWitptW2JUL64zUCh`. | `cargo test`: 13; Localnet: 11; TypeScript: pass. | Pass с тестовым пробелом |
| 13 | Vault CPI swaps, CLMM NFT-позиции, collect fees, close, rebalance, возврат к одному токену. Программа `HoP4zCHEA73gfjMkJie5tXxszwyYACBPbEP4fGBDbKgr`. | `cargo test`: 13; Localnet: 12; TypeScript: pass; rate-limited `yarn verify:devnet`: pass. | Pass с тестовым пробелом |

`anchor test` выполнялся с `--provider.cluster localnet`; Devnet не использовался как среда интеграционных тестов. При локальной компиляции присутствуют предупреждения Anchor 0.31.1 о macro cfg/deprecated `AccountInfo::realloc`; сборки и тесты завершились успешно.

## IDL, конфигурации и опубликованные программы

- Публичные ключи program keypairs получены локально командой `solana-keygen pubkey` без чтения/вывода секретного содержимого. Они совпали с `declare_id!`, `Anchor.toml`, IDL и опубликованными адресами для недель 08, 09, 10, 12 и 13.
- Локально сгенерированные Anchor IDL адреса совпали с Program ID. Week 11 не имеет Anchor IDL, так как это SDK-скрипты для Raydium, а не собственная программа.
- Devnet RPC вернул executable-аккаунты всех пяти Vault-программ под Upgradeable BPF Loader. ProgramData и upgrade authority:

| Неделя | Program ID | ProgramData | Upgrade authority |
|---|---|---|---|
| 08 | [4sPijvz6HPcDKjFx8BWZEomVy5G3N1oJpeZXMCtPL2qs](https://explorer.solana.com/address/4sPijvz6HPcDKjFx8BWZEomVy5G3N1oJpeZXMCtPL2qs?cluster=devnet) | [9dPKWs519gdSUzaii71wPSykqLxEtrsrrBgPXxcTJWBv](https://explorer.solana.com/address/9dPKWs519gdSUzaii71wPSykqLxEtrsrrBgPXxcTJWBv?cluster=devnet) | admin wallet |
| 09 | [92dT9GDc4vmdbXaxJsxhoJbxWF2uHjiqHkPvsbFyU6Lk](https://explorer.solana.com/address/92dT9GDc4vmdbXaxJsxhoJbxWF2uHjiqHkPvsbFyU6Lk?cluster=devnet) | [CX7i1CHp9ekKSXUUke2wdLMoq2t18qCEYxPy6NJtZWek](https://explorer.solana.com/address/CX7i1CHp9ekKSXUUke2wdLMoq2t18qCEYxPy6NJtZWek?cluster=devnet) | admin wallet |
| 10 | [6rVURfzadvbRYtRddazvyAVcZLuzXcApjdxYnZzTj3Wh](https://explorer.solana.com/address/6rVURfzadvbRYtRddazvyAVcZLuzXcApjdxYnZzTj3Wh?cluster=devnet) | [9SNwD9YQLyi4opqed2aAS4HSsbfVTQ44gz5mqdFDnhTa](https://explorer.solana.com/address/9SNwD9YQLyi4opqed2aAS4HSsbfVTQ44gz5mqdFDnhTa?cluster=devnet) | admin wallet |
| 12 | [DUhqJ2aRVM1LRishh9MpBfBU3aexWitptW2JUL64zUCh](https://explorer.solana.com/address/DUhqJ2aRVM1LRishh9MpBfBU3aexWitptW2JUL64zUCh?cluster=devnet) | [3D2iCJVfJsZJ5nreGfS239cF9ToJXcodMTVKftBwJacB](https://explorer.solana.com/address/3D2iCJVfJsZJ5nreGfS239cF9ToJXcodMTVKftBwJacB?cluster=devnet) | admin wallet |
| 13 | [HoP4zCHEA73gfjMkJie5tXxszwyYACBPbEP4fGBDbKgr](https://explorer.solana.com/address/HoP4zCHEA73gfjMkJie5tXxszwyYACBPbEP4fGBDbKgr?cluster=devnet) | [Cd4BZ8EBB2rScJgCzTWn8BZgqyEFuNCipN21mDQgosLa](https://explorer.solana.com/address/Cd4BZ8EBB2rScJgCzTWn8BZgqyEFuNCipN21mDQgosLa?cluster=devnet) | admin wallet |

Один и тот же адрес администратора/upgrade authority — `8e4137ux92gPoVgbAhx3kSYiaG927NWeuj5BDfXinfSF`. Это соответствует учебной модели, но для продукта потребует мультиподписи, процедур восстановления и аудируемого процесса upgrades.

Сгенерированные IDL находятся в игнорируемых `target/idl`, а не в Git. В ходе аудита IDL были локально пересобраны и сверены, но будущим backend/client сборкам нужен версионируемый артефакт IDL с тестом совместимости.

## Независимая проверка Devnet

RPC `https://api.devnet.solana.com` вернул `429 Too Many Requests` при первом полном `verify:devnet`. Одиночный `solana balance` при этом прошёл. В Week 13 verifier добавлен интервал 1 секунда между его RPC-вызовами; после изменения `yarn typecheck` и полный read-only `yarn verify:devnet` прошли. Проверялись сохранённые подписи, Raydium traces, текущие pool/Vault balances и share supply. Ошибки RPC отделялись от ошибок транзакций.

Всего через `getSignatureStatuses(searchTransactionHistory: true)` проверены **48 уникальных подписей** из недельных README/config: все имеют `finalized`. У 47 `err = null`; оставшаяся — ожидаемый Week 12 slippage failure (`Custom 6018`). В подробных `getTransaction`-проверках:

- Week 08 initialize, Week 09 deposit и Week 10 withdraw вызвали соответствующие Vault Program ID и SPL Token CPI.
- Week 11 pool creation и open-position адресованы Raydium CLMM Program ID `DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH`; CLMM pool принадлежит этой программе, mint-пара совпадает с конфигурацией.
- Week 12 успешный swap содержит top-level вызов Vault и inner CPI Raydium. Реальная slippage-failure транзакция finalized с `Custom 6018`, содержит Raydium CPI, имеет комиссию 5,000 lamports и не содержит изменений token balances.
- Week 13 Vault swaps/open/collect/close содержат inner Raydium CPI. Сделки отдельного временного trader подписаны trader wallet и вызывают Raydium напрямую, что соответствует назначению этого сценария, а не swap через Vault.
- NFT Week 11 находится на кошельке пользователя: token account содержит 1 NFT. В Week 13 open-транзакции NFT был выпущен token authority `VaultState PDA`, amount `1`; соответствующая close-транзакция сожгла/закрыла NFT account. Это подтверждено для обеих исторических позиций.

Дополнительно сверены finalized per-account token deltas для депозитов Week 09 и Week 10: в каждом случае source account уменьшился на `100,000,000` raw units, Vault получил `99,000,000`, fee account — `1,000,000`, а share token account получил `99,000,000` shares отдельного mint. Это подтверждает распределение 1% комиссии и соответствие депозитов выпуску shares; ссылки на транзакции приведены ниже.

| Проверка состояния | Сверенные значения |
|---|---|
| Week 11 mint | Оба mint: 6 decimals, supply `10,000,000,000` raw units каждый; wallet NFT balance `1`. |
| Week 12 Vault после CPI swap | Primary `1,730,000`, secondary `249,347`, shares `1,980,000` raw units. Реальные SPL balances и share supply совпали с полями on-chain Vault state. |
| Week 13 pool | Pool ID `889kbXvW5YXzx9qpfwLw3NbhKQMsGMccPhYRRzNCVrH1`; цена `1.000026979498352` W11B/W11A; liquidity `2,272,708,300`. |
| Week 13 комиссии | Подтверждённая collect transaction увеличила Vault balances на `192` raw units W11A и `192` raw units W11B; pool vault balances уменьшились на те же суммы. |
| Week 13 deposit/withdraw smoke test | Deposit `1,000,000` raw units выпустил `990,467` shares; withdraw сжёг их. Wallet token delta за цикл `-1` raw unit из-за округления. |
| Week 13 финальное состояние | Primary `1,979,067`, secondary `0`, shares `1,980,000`; `positionActive = false`. SPL balances/supply совпали с Vault state. |
| SOL | Текущие `16.992491 SOL`; аудит не отправлял Devnet-транзакций. |

Ключевые ссылки на транзакции:

- Week 08 [инициализация Vault](https://explorer.solana.com/tx/4UjKBNCd3e4C9jD7omHyEdVFhpP8L9aKQqwbMPFmE7epf11VWvWGYdj2e1BeChjATxgjQ5jJLrusg5EK4yNiE7TP?cluster=devnet).
- Week 09 [депозит 100 токенов](https://explorer.solana.com/tx/3TJLGmuHZ5RzpXDPC4g8V1XXQjpQVR9xr1jn9hsFhgW7QuwdNwaUqfGBWMNjJVWiHfLdYNLzt4iVtJ4iQPAuUZZv?cluster=devnet).
- Week 10 [partial withdraw](https://explorer.solana.com/tx/5jvHqxncSiMGuQWsKpBow1nu52TDCqUxktfGoguDLeQNcxbzfmgeqBoAuP7S5dghXWsmpJP1G9nyoYLqGnxQkxJp?cluster=devnet) и [full withdraw](https://explorer.solana.com/tx/21i36PYeum93QHgPmEd7Y2X68RSP2T76r3ZNvB4rpV6KtXw3ZCxiJaRwzjG463Fw131iacKLa8Z4GyeQsgrZzZ21?cluster=devnet).
- Week 11 [создание пула](https://explorer.solana.com/tx/5o7brzj8ajUHjLL5KfaSbGSwKCunR6GNbGWutt1oL8a3fFEKQjpgtLcUVShLreDxFebZMLbKQZaAkK4HxHDJzU6b?cluster=devnet) и [открытие позиции](https://explorer.solana.com/tx/L93ZdUSkKTmF6NwFp3HhmqCW7Nu7jULaH8utw889qPprkWsFPuzzotcSYg8pjRhzHwx3TK6rsZaBR8nhtFhfY4B?cluster=devnet).
- Week 12 [успешный CPI swap](https://explorer.solana.com/tx/2kSFgYP89tMYDzGTvwmYREiy62TSycr6k4EKLzH13g51Sms4xSwSAk9pBaLyS65ma6a4pHL79DyAWgBG1b7pofwS?cluster=devnet) и [slippage rejection](https://explorer.solana.com/tx/2tzTdAxNH6dvKVEvnooMzagiZGZdA8dY7TQTJjZusR9uvvpjoEc5u96C7bPSATGdRj4T6ZXdkWHwwVgxDxvdjokc?cluster=devnet).
- Week 13 [открытие позиции через Vault](https://explorer.solana.com/tx/r4zQswHwUEtMqXpYMbfdwG4gYewJCLpyzd7qxdPAYC4LcHLqG5kmKuUgEBTpNEuYVPXGHN4Ud2MbDhShrqJ5GNv?cluster=devnet), [сбор комиссий](https://explorer.solana.com/tx/3Yv429SSaSwxGgSkPp5Gxz4MydATarFd3t2GyczW1q6vKUbFiZJ762YyxgDTzQ9b1jFL4CZidMwBvw5z85dtdD3D?cluster=devnet), [закрытие позиции](https://explorer.solana.com/tx/ZanBRQZpXxDSpqkQ5xf8R5PDTzSg8hUGPqzMA2ZKWmeTQFdtmWgArepBUtfAm86VW4s9i87SoqzhDwqqh1reNYu?cluster=devnet), [reverse swap](https://explorer.solana.com/tx/5H4RFZHmc8s1hzaRt6eQHN1UgCHSr8TCcJsZGu3AWyQ8yoFdLAed9vNFBFUQJFxHxr77Gvq1tJg6EBFiUEKgaLu1?cluster=devnet) и [deposit after close](https://explorer.solana.com/tx/5K7bvadEhm62xwQnCPBbKgXpMtLvxngsMrW3Jyhib8ur4WmpveGsRFP4AVPjG2dfPVG2HvPUPcw9i6tmfJF9fqHz?cluster=devnet)/[withdraw](https://explorer.solana.com/tx/3D6b7sPuzmWZBddfR4aCtiCraCcq6AATcHQKrC6kTQWFwFo61cCdEL4Y8xkgZcoiURJ6oP7oTZHTnaZwbV4M9kxa?cluster=devnet).

Все остальные проверенные подписи и подробные адреса находятся в недельных документах: [Week 08](week-08/README.md), [Week 09](week-09/README.md), [Week 10](week-10/README.md), [Week 11](week-11/README.md), [Week 12](week-12/README.md), [Week 13](week-13/README.md) и JSON-конфигурациях недель 11–13.

## Результаты security review

Независимый read-only review не подтвердил эксплуатируемых уязвимостей Critical/High. Единственный кандидат — отсутствие `paused`-проверки в withdraw — отклонён как false positive: интерфейс и документация определяют pause как **остановку новых депозитов**, а доступность вывода намеренно сохраняет пользовательский exit. Это явно описано в Week 09/10 README; менять контрактную логику не следует без смены модели pause.

Проверка Git не обнаружила tracked-файлов с именами `id.json`, `keypair`, `secret`, `mnemonic` или `seed`, а также очевидных приватных ключей в формате PEM или сериализованного 64-байтового secret key среди tracked-файлов. Локальные wallet/keypair-файлы не читались для отчёта и не включались в изменения.

| Severity | Замечание | Статус после дополнения |
|---|---|---|
| 🟡 MEDIUM | В Week 12 и исходном Week 13 отсутствовала локальная regression suite для Raydium/CLMM. | Для Week 13 пройден набор с настоящим Raydium на Localnet. Историческое покрытие Week 12 сохранено. |
| 🟡 MEDIUM | Прерывание `close → swap → open` оставляло локальное состояние без надёжного способа определить следующий шаг. | Журнал Week 13 сохраняет подпись заранее и сверяет finalized-результат с SPL и данными позиции. Неизвестный исход истёкшей подписи или расхождение требуют ручной сверки. |
| 🟡 MEDIUM | Прямой SPL transfer primary в действующий vault мешал пользовательскому учёту. Частичный внешний burn shares создавал расхождение supply. | Для одноактивных `deposit`/`withdraw` приняты фактические primary balance и supply в пределах допустимых изменений. Новый бинарник проверен на Localnet. |
| 🟡 MEDIUM | Upgrade authority пяти программ — один hot/admin wallet. | Сохраняется учебная модель. Для пользовательских средств нужен отдельный процесс хранения ключей и обновлений. |
| ⚪ LOW | Клиентский код зависел от локального Anchor IDL. | Для Week 13 добавлен версионируемый IDL и тест совпадения со сборкой и Program ID. |

### Многошаговое восстановление

Каждая транзакция close/swap/open атомарна отдельно. CLI сохраняет шаг, подписанную транзакцию, подпись и срок жизни blockhash до отправки в `.devnet-tmp/rebalance.json`. Он читает finalized VaultState и SPL-аккаунты согласованным снимком, сверяет pre/post token balances той же транзакции, supply, nonce и NFT. Стадия продвигается после проверки инвариантов. При известной finalized-ошибке повторная котировка разрешена после сверки отката. Пока подпись действительна, повторное отправление использует те же байты.

Операции записи через Yarn сериализуются в одном checkout с `flock`. У других процессов с тем же admin key и у пользователей Vault остаётся прямой доступ к on-chain инструкциям. Отдельные шаги видны в сети между стадиями. Отклонение фактического состояния останавливает журнал. Ранее прерванные операции без журнала и истёкшие подписи с неизвестным результатом требуют ручной сверки. [Команды восстановления](week-13/README.md#восстановление-ребалансировки)

## Готовность к Week 14

Week 13 готов для учебной frontend-интеграции по зафиксированному IDL и проверенным Localnet-сценариям. Week 14 в этом дополнении ещё не начата. Перед проверкой исправленного учёта с экранами, подключёнными к Devnet, потребуется отдельное одобренное обновление бинарника Week 13.

Для реальных пользовательских средств остаются ограничения учебной модели. Межшаговая атомарность и распределённая сериализация отсутствуют. Общий NAV для CLMM и двух активов не рассчитывается. Поступление токенов при нулевом share supply, полное внешнее сжигание всех shares и расхождения supply в CLMM-режиме требуют отдельной политики. Upgrade authority остаётся единственным ключом. Исторические реализации Week 08–12 и Devnet deployment не менялись.
