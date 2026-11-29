# Технический аудит Liquidity Vault — Weeks 08–13

Дата проверки: 2026-11-29. Базовая ревизия: `f90d777` (`Complete Week 13 Devnet CLMM lifecycle`).

## Краткий вывод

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

| Severity | Подтверждённое замечание | Влияние / действие |
|---|---|---|
| 🟡 MEDIUM | Localnet tests Week 12/13 не исполняют CLMM CPI/position lifecycle; Week 12 имеет 11, Week 13 — 12 тестов базового Vault и guard-тестов. | Devnet-транзакции доказывают историческое выполнение, но не дают повторяемой regression suite. Добавить локальный validator/Raydium fixture либо специализированные тесты CPI до продуктовой эксплуатации. |
| 🟡 MEDIUM | Rebalance — несколько отдельных транзакций `close → swap → open`; атомарности всей цепочки и автоматического resume/reconciliation нет. Конфигурация записывается после post-transaction reads. | При остановке/RPC-сбое on-chain средства остаются на Vault, но локальный JSON/позиция могут отстать от chain. Восстановление возможно через сверку Vault state и token balances, но сейчас требует ручного state-aware продолжения. Для backend нужен durable operation journal, idempotency и reconcile worker. |
| 🟡 MEDIUM | Upgrade authority пяти программ — один hot/admin wallet. | Потеря или компрометация ключа позволяет обновить программу. Для продукта требуется multisig, ограничение upgrade-процедур и emergency plan. На Devnet это учебная конфигурация. |
| ⚪ LOW | Anchor IDL генерируются в игнорируемом `target/idl` и не версионируются в Git. | Клиентский backend может случайно использовать несовместимый IDL после изменений. Зафиксировать версионируемый IDL/API contract и compatibility tests перед созданием клиентского backend. |

### Многошаговое восстановление

Каждая транзакция close/swap/open атомарна отдельно: сбой отдельного on-chain вызова не оставляет частично применённое состояние этой транзакции. Но вся ребалансировка не атомарна. После close Vault может временно держать оба токена без позиции; после swap — иметь другой баланс без новой позиции. Текущая конфигурация сначала сверяет on-chain state, а `return:single-asset` может обменять оставшийся secondary balance обратно, однако универсального resume-команда/журнала шагов нет. Поэтому при interruption нельзя слепо повторять ту же сумму; сначала нужно читать chain state, балансы и текущую позицию.

## Готовность к дальнейшей разработке

Можно использовать Week 13 как проверенный учебный on-chain прототип и продолжить техническую подготовку, но **не подключать к нему реальные пользовательские средства**. Перед полноценным backend необходимо:

1. Добавить regression coverage для Raydium CPI, slippage rollback, position NFT authority, комиссии и восстановления между этапами rebalance.
2. Сериализовать операции по Vault, сохранять idempotency key/подписи до последующих RPC-чтений и сверять локальную projection с on-chain state.
3. Перейти с единственного upgrade/admin key на согласованный multisig/key-custody process.
4. Версионировать IDL и проверять client/program compatibility.
5. Сохранить однотокенные ограничения shares: нельзя выполнять deposit/withdraw при активной позиции или ненулевом secondary balance; общей оценки CLMM-позиции и двух активов нет.

Week 14 и frontend в рамках аудита не создавались. Программы Week 08–12 не изменялись. Единственный кодовый фикс аудита — rate limiting read-only Week 13 verifier; он не меняет on-chain программу и не требует деплоя.
