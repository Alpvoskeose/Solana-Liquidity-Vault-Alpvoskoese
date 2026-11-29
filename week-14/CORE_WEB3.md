# Appcycling — Week 14.2 Core Web3

## Запуск

Из `week-14` используйте Node 24 и npm 11.19 или совместимую версию npm с поддержкой `allowScripts`. Для чистого checkout выполните `npm ci`, затем `npm run dev`. Откройте Local URL, который выведет Vite, и перейдите в **Eco Vault**. Приложение выбирает Devnet по умолчанию и проверяет genesis hash. Для Localnet используйте `VITE_APPCYCLING_CLUSTER=localnet` с fixture, использующей адреса Week 13. [Конфигурация](src/config/vault.ts)

## Что работает

- Единый Wallet Standard provider сохраняет выбранный кошелёк при навигации по разделам. Eco Vault предлагает обнаруженные Phantom и Solflare, поддерживает отключение и обновляет данные при смене аккаунта. Fashion-Tech страницы доступны сразу.
- Балансы SOL, W11A, W11B и shares считываются из сети. Пользовательские балансы учитывают все его SPL token accounts, а каждый deposit/withdraw использует один подходящий незамороженный source account. Позиция пользователя показывает текущие shares отдельно от накопительных счётчиков UserCard. Доли выше нуля включают демонстрационный статус Eco-Patron.
- Поддерживаются создание UserCard, депозит и погашение shares. Недостающая карточка или ATA создаются атомарно в той же операции, когда это необходимо. Предпросмотр использует целые raw units, 1% комиссии для deposit и фактическое соотношение SPL balances/supply. UserCard и CLMM NFT относятся к разным инструкциям. Pause сохраняет вывод из одноактивного Vault. Активная позиция, secondary balance и несовместимый учёт блокируют пользовательские операции.
- Вкладка Admin сверяет адрес с `VaultState.admin`. Программа повторно проверяет подпись. Реализованы swap, open CLMM, close CLMM и collect fees. Отображаются цена, тик, комиссия, ликвидность пула, диапазон тиков, NFT и собранные комиссии. Swap показывает сумму входа и minimum out, open — верхние пределы списания, close — минимальные суммы возврата. Slippage 1% следует проверенным Week 13 сценариям. Два токена и выпущенные shares нужны для open.
- Перед подписанием приложение перечитывает состояние и симулирует инструкции. Затем проверяет, что кошелёк подписал исходное сообщение, и сохраняет подпись в LocalStorage до broadcast. Реальный Explorer URL, проверка finalized, изменение балансов из метаданных транзакции и комиссия сети доступны после подтверждения. При таймауте UI читает статус и текущие балансы и удерживает блокировку для данной подписи. При истёкшем blockhash и неизвестном результате нужна сверка Explorer/RPC и состояния владельца и Vault. Повторная отправка под новой подписью автоматически не выполняется.
- Многошаговая ребалансировка остаётся в CLI Week 13 с журналом восстановления. Прямые операции Admin и CLI следует выполнять последовательно. Второй актив и активная CLMM-позиция отключают одноактивный пользовательский режим. Общий NAV и APY отсутствуют.

## Devnet upgrade и smoke transaction

ID программы `HoP4zCHEA73gfjMkJie5tXxszwyYACBPbEP4fGBDbKgr`, ProgramData `Cd4BZ8EBB2rScJgCzTWn8BZgqyEFuNCipN21mDQgosLa`, администратор и upgrade authority `8e4137ux92gPoVgbAhx3kSYiaG927NWeuj5BDfXinfSF`.

- На finalized slot `527734551` проверены authority, исходный ELF, ProgramData и состояние счета перед обновлением. Бинарник собран из Week 13 в `3f8a914`, сгенерированный IDL побайтово совпал с tracked IDL, PDA и форматы VaultState/UserCard сохранились.
- ProgramData расширена на 10 240 байт до 632 352 байт под ELF, использован один буфер. Upgrade finalized в слоте `527734759`, SHA-256 ELF `f02fa9db446cec5d190b9e01e7d005a7e5f7ac6b4c13937540653b809be49425`. У буфера осталось 0 lamports. Десять проверенных аккаунтов сохранили адреса, владельцев, размер, данные и lamports. До smoke проверки primary/secondary/supply составляли `1979067 / 0 / 1980000` raw units. Фактические расходы upgrade составили `0.0551142 SOL`, включая `0.0520192 SOL` на расширение. [Финализированный upgrade](https://explorer.solana.com/tx/aUNzm1K2B6PxBQjdw42iHeuQxrzscFW4YyQPzVEv6vLMsnG8rDFSiYMKHgPoBokMC4TUcKX3PuTTnjnk96mNNsK?cluster=devnet)
- Одна Devnet-транзакция с инструкциями нового клиентского кода внесла 1 W11A и погасила только 990 466 выпущенных shares. Получено 989 999 raw units W11A из Vault. После округления primary `1979068`, secondary `0`, общий supply `1980000`. Транзакция подписана локальным тестовым signer и finalized в слоте `527736851`. Стоимость сети 5 000 lamports. Баланс администратора после проверки **16.9373718 SOL**. [Devnet smoke transaction](https://explorer.solana.com/tx/5tFrLvQpPTnoZ2nWCKLobHAfK2iGGCwyNH7GBZh7hioVCUvPeobz3i7MySHSTskDNetVpnooHNzwvxD31Mpx4kju?cluster=devnet)

## Проверки и ручной прогон

`npm test` — 9 тестов IDL/PDA, точных сумм, user card/ATA, deposit/withdraw, блокировок, рендера вкладки Admin, ошибок симуляции и проверки подписи. `npm run build` включает TypeScript и production build. Крупные чанки Web3 и Raydium загружаются по требованию. `npm run test:raydium` использует собранный Week 13 ELF и публичную копию Raydium на отдельном Localnet. Новый клиент прошёл deposit с UserCard/ATA, swap, open, collect, close, обратный swap и полный withdraw. Для административных инструкций проверены реальные inner CPI. Доступ постороннего signer отклонён клиентом и симуляцией validator. Chrome с отдельным профилем отобразил действительные Devnet-балансы, варианты кошельков и скрытую вкладку Admin в отсутствие подключённого пользователя.

Read-only `npm run setup:demo` подтвердил подготовленный admin wallet. Исторический трейдер `9rtNtZbhKghVaeqM84UW2DJxh2hHFgRp5aEhFvnUSjUz` пуст, без SOL и ATA. Для отдельного клиента используйте уже существующий тестовый аккаунт Phantom или Solflare либо создайте отдельный Devnet-аккаунт в расширении. Передайте только **публичный адрес** для `npm run setup:demo -- --wallet <public-address>`. Для прогона потребуется SOL на комиссии и создание недостающих аккаунтов, плюс не менее 1 W11A.

После запуска в обычном профиле Chrome подключите тестовый аккаунт в Eco Vault, сверьте адрес и снимок балансов. Подготовьте депозит 1 W11A и сначала отклоните подпись, затем подготовьте его снова и подпишите только после сверки предпросмотра. Проверьте finalized Explorer URL и обновление shares. Переключите аккаунт и проверьте, что Admin появляется только для назначенного адреса. Фактическое расширение Phantom/Solflare в автоматическом headless профиле отсутствовало, поэтому подключение и подпись настоящим расширением остаются ручной проверкой. Для браузерной проверки администрирования нужен уже подключаемый администратор, проверенный CLI signer остаётся вне браузера.

## npm audit

| Область | Результат |
|---|---|
| Production | Точечный override `jayson@5.1.0` только для `@solana/web3.js` сохранил совместимый импорт `jayson/lib/client/browser` и убрал цепочки `stream-json` и устаревший `uuid`. Изменение проверено в Chrome с Devnet RPC и на Localnet CPI. Основные Anchor/Web3/SPL версии сохранены. |
| Development | Вместо широкого polyfill-плагина подключены только `buffer` и `process`. Это убрало цепочку `crypto-browserify/elliptic` из dev-зависимостей. |
| Остаток | В production и полном дереве npm audit осталось по 6 high и 0 moderate/critical. Шесть записей представляют две исходные транзитивные проблемы и зависимые пакеты. |

Anchor зависит от `toml` для своего tooling. Appcycling использует JSON IDL и не принимает TOML от пользователя. Совместимого исправления в установленной цепочке нет. SPL Token и Raydium наследуют `bigint-buffer`; advisory относится к native binding. В браузере работает JS-версия, а npm 11 блокирует сборку native binding через `allowScripts.bigint-buffer=false`. Проверено, что явный `npm rebuild bigint-buffer` не создал binding. npm audit по-прежнему помечает пакет по версии. Откат SPL Token на 0.1.8 ломает текущий API. [Политика npm allowScripts](https://docs.npmjs.com/cli/v11/using-npm/config/) · [CVE-2025-3194](https://github.com/advisories/GHSA-3gc7-fjrx-p6mg)

Техническая основа Week 14.2 готова для интеграции продуктовых экранов Week 14.3. Для университетской демонстрации остаются выбор публичного адреса клиента и ручная проверка расширения.
