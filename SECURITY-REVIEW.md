# Security review — Weeks 08–13

Дата: 2026-11-29. Проверены Anchor/Rust программы, account constraints, signer seeds, swap slippage guards, share accounting, Devnet ProgramData и опубликованные операции.

## Итог

Подтверждённых эксплуатируемых Critical/High уязвимостей не выявлено. Независимый review отметил, что `withdraw` не блокируется флагом `paused`; это false positive: pause намеренно останавливает новые депозиты, но сохраняет пользователям возможность выхода. Исторический аудит и подтверждения Devnet приведены в [TECHNICAL_AUDIT.md](./TECHNICAL_AUDIT.md).

Ниже — подтверждённые риски и пробелы, важные перед использованием в продукте. Они не означают, что в проверенном Devnet-сценарии произошла потеря средств.

| # | Severity | File | Lines | Vulnerability | Confidence |
|---|----------|------|-------|---------------|------------|
| 1 | 🟡 MEDIUM | [week-12/tests/liquidity_vault.ts](./week-12/tests/liquidity_vault.ts), [week-13/tests/liquidity_vault.ts](./week-13/tests/liquidity_vault.ts) | 15 (suite entry) | Localnet regression tests cover Vault accounting and guards, but do not execute Raydium CLMM CPI or the complete position lifecycle; historical Devnet transactions are not a repeatable local regression test. | 9/10 |
| 2 | 🟡 MEDIUM | [week-13/scripts/rebalance.ts](./week-13/scripts/rebalance.ts) | 19–29 | Rebalance is a sequence of separate close/swap/open transactions without a durable operation journal or automatic reconciliation. An interruption requires reading on-chain state before resuming; blindly retrying can be unsafe. | 9/10 |
| 3 | 🟡 MEDIUM | Devnet ProgramData for Vault programs Weeks 08–10, 12–13 | — | A single admin wallet is the upgrade authority for all five programs. Compromise of that key would permit unauthorized program upgrades; use a multisig and controlled upgrade process before handling user funds. | 10/10 |
| 4 | ⚪ LOW | Generated Anchor IDL under `target/idl` (not tracked) | — | IDL is not versioned as a client/program compatibility artifact, so backend clients could build against a stale or incompatible interface. | 10/10 |

## Проверки

- Проверены администраторские ограничения, PDA derivation/signing, внешние program/account constraints, арифметические guards и slippage rollback в актуальных реализациях.
- Devnet Program IDs, ProgramData и upgrade authority сверены с конфигурациями; Raydium CPI traces, NFT ownership и token/share balances подтверждены историческими finalized транзакциями.
- Slippage rejection Week 12 finalized с ожидаемым `Custom 6018` и без token balance deltas.
- Tracked Git paths и содержимое проверены на очевидные приватные keypair files, PEM keys и сериализованные secret-key literals; совпадений не найдено.

## Рекомендации

До подключения пользовательских средств: добавить воспроизводимые CPI/position lifecycle tests, durable rebalance journal и reconcile flow, multisig для upgrade authority, а также версионируемый IDL с compatibility tests. Проверенный учебный проект не является production-ready кастодиальным backend.
