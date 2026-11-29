# Подготовка к защите — Liquidity Vault, Week 10

## Короткие ответы

1. **Что делает withdraw?** Пользователь передаёт количество своих share-токенов для погашения и получает соответствующую долю базовых токенов.
2. **Формула:** `tokens_out = shares_to_burn * total_tokens / total_shares`, целочисленная арифметика с округлением вниз.
3. **Что такое CPI?** Вызов одной Solana-программы из другой. Vault вызывает SPL Token Program, чтобы сжечь shares и перевести базовый токен.
4. **Кто подписывает burn?** Пользователь — он владеет share token account и явно разрешает уменьшить свой баланс.
5. **Кто подписывает перевод из vault?** PDA vault через signer seeds и bump. PDA не имеет приватного ключа, поэтому подпись может создать только программа.
6. **Почему администратор не может просто забрать токены?** Token authority vault account — PDA, а не admin. Нет инструкции для произвольного вывода; withdraw требует burn shares пользователя.
7. **Почему нужны обе CPI?** Сначала burn погашает долю пользователя, затем transfer выдаёт соответствующие базовые токены. Обе операции атомарны вместе с обновлением состояния.
8. **Что хранит карточка?** Историю сумм deposit и mint, а также историю выведенных токенов и сожжённых shares. Это не фактический баланс shares: они передаваемы.
9. **Что произойдёт при ошибке CPI?** Вся транзакция откатится, включая предшествующий CPI и изменения аккаунтов.
10. **Что сохранилось от Week 09?** Deposit, 1% fee, минимум один целый токен, администраторская пауза депозитов и проверки согласованности балансов.

## Демонстрация

1. Запустить `anchor test`: показать сохранённые тесты Week 09 и сценарии вывода.
2. Сделать депозит 100 токенов: 99 поступает в vault и выпускается 99 shares, 1 уходит в fee wallet.
3. Вывести 50 shares: получить 50 токенов и увидеть уменьшение vault/supply до 49.
4. Вывести последние 49 shares: получить оставшиеся 49 токенов, vault и supply становятся нулевыми.
5. Открыть [Devnet-транзакцию частичного вывода](https://explorer.solana.com/tx/5jvHqxncSiMGuQWsKpBow1nu52TDCqUxktfGoguDLeQNcxbzfmgeqBoAuP7S5dghXWsmpJP1G9nyoYLqGnxQkxJp?cluster=devnet) и показать Inner Instructions `burn` и `transfer`.

## Результаты и Devnet

- `cargo test --locked`: **13 passed**.
- `anchor test`: **11 passed**.
- `anchor build` и TypeScript type-check завершились успешно.
- Devnet [деплой](https://explorer.solana.com/tx/3YWk4y39g9qqvoKAWSTAX9E7LKGd1UZt1uwetB3vy5XWGpMH5WLyExK9hy9u4ovfszFmbjMpZqb7YDuYW266GudG?cluster=devnet) финализирован; программа: [6rVURfzadvbRYtRddazvyAVcZLuzXcApjdxYnZzTj3Wh](https://explorer.solana.com/address/6rVURfzadvbRYtRddazvyAVcZLuzXcApjdxYnZzTj3Wh?cluster=devnet).
- [Депозит 100 токенов](https://explorer.solana.com/tx/35h91NVpW7EJ1rAbZdg3S9yahXSStpeW8giM1UGtmssgAfM9Soyyo4rpnLQHDq1ztPcvJk5RtMrrnRgBDeA7sV4?cluster=devnet) выпустил 99 shares и перечислил 1 токен комиссии.
- [Частичный вывод](https://explorer.solana.com/tx/5jvHqxncSiMGuQWsKpBow1nu52TDCqUxktfGoguDLeQNcxbzfmgeqBoAuP7S5dghXWsmpJP1G9nyoYLqGnxQkxJp?cluster=devnet) сжёг 50 shares, перевёл 50 токенов; Inner Instructions содержат `burn` и `transfer`. [Полный вывод](https://explorer.solana.com/tx/21i36PYeum93QHgPmEd7Y2X68RSP2T76r3ZNvB4rpV6KtXw3ZCxiJaRwzjG463Fw131iacKLa8Z4GyeQsgrZzZ21?cluster=devnet) погасил оставшиеся 49 shares.
- После сценария vault token balance и share supply равны нулю; у пользователя 99 токенов, у fee wallet 1 токен. Проверенный остаток кошелька: **2.54029044 SOL** ([Explorer](https://explorer.solana.com/address/8e4137ux92gPoVgbAhx3kSYiaG927NWeuj5BDfXinfSF?cluster=devnet)).
