# Appcycling — Week 14.1 Foundation

Актуальный запуск, результаты Devnet upgrade и Core Web3 описаны отдельно. [Week 14.2 Core Web3](CORE_WEB3.md)

## Локальный запуск

Node.js 24.22.3 и npm 11.19.1 использованы для проверки. Из `week-14` установите зависимости по lockfile с `npm ci`, затем запустите `npm run dev`. `npm test` проверяет контракт адресов, ограничения Vault, словари, маршруты и demo-каталог. `npm run build` проверяет TypeScript и собирает `dist/`. `npm run preview` обслуживает сборку на loopback. По умолчанию выбран Localnet. Для Devnet установите публичный селектор `VITE_APPCYCLING_CLUSTER=devnet`. Для Localnet с новым fixture используйте его фактические mint и pool. Адреса инициализированных Devnet-аккаунтов относятся к Devnet.

## Повторное использование Appcycling

Из оригинальной ревизии `2cc3631` перенесены в типизированном виде категории джинсовых курток, пиджаков, рубашек и джинсовых сумок, а также модель конструктора «цвет, детали, текст». Последовательность «фото → концепт → кастомизация → заказ» сохранена как направление для Week 14.3. Мобильная навигация, адаптивность и ненавязчивые переходы учтены в новой оболочке. Старые компоненты, Framer Motion, жёстко зашитые русские строки, checkout и хранение заказов в LocalStorage заменены foundation-компонентами, CSS, общими словарями и интерфейсом IndexedDB. Старый React 19/TypeScript/Vite совместим по поколению с новым стеком. Tailwind 4 использует CSS-токены вместо конфигурации Tailwind 3.

В ревизии отсутствуют отдельно отслеживаемые логотип, локальные фото и файл лицензии. Старые страницы ссылаются на внешние изображения без зафиксированных условий использования. Foundation использует типографический бренд и локальный Inter Variable. Старый таймер экранов AI имитировал генерацию с готовыми изображениями. Новый каталог помечает каждый подготовленный концепт как `demo`.

Подтверждён риск конфигурации Telegram. `src/config/telegram.ts` читает `VITE_TELEGRAM_BOT_TOKEN`, а отправка заказа использует Telegram API из клиента. Любой реальный токен, переданный так при сборке, доступен из опубликованного JS. В проверенном tracked-снимке HEAD литерал формата Telegram bot token не найден. Старые опубликованные сборки и полная история здесь не проверялись. Если переменная использовалась с реальным токеном, его следует отозвать и проверить опубликованные сборки. Telegram, старый generate endpoint и отслеживаемый `ngrok.exe` исключены из новой основы. [Оригинальный Appcycling](https://github.com/Alpvoskeose/appcycling-mvp/tree/2cc3631)

## Конфигурация Liquidity Vault

`src/config/vault.ts` использует оригинальные [Devnet-адреса](../week-13/devnet-vault.json) и [IDL Week 13 v0.1.0](../week-13/idl/liquidity_vault.json). Исторические Program ID перечислены в [техническом аудите](../TECHNICAL_AUDIT.md). Week 14 использует только программу Week 13.

| Аккаунт | Devnet |
|---|---|
| Program ID | `HoP4zCHEA73gfjMkJie5tXxszwyYACBPbEP4fGBDbKgr` |
| ProgramData | `Cd4BZ8EBB2rScJgCzTWn8BZgqyEFuNCipN21mDQgosLa` |
| Admin и upgrade authority | `8e4137ux92gPoVgbAhx3kSYiaG927NWeuj5BDfXinfSF` |
| VaultState | `DhemQHSGW47JgzeBfJKNyPbbvnkFYizSpYfNkURdfudz` |
| W11A primary / W11B secondary | `6j2Zgf3zVJ4A98qVPpBYZ1s8q8Ea4XrqqcAtbGLt38xq` / `F3Qyz9uuMWzwFGXCwCn2DVbY4TubYbNTBgb2yP8QJBpk` |
| Share mint / fee ATA | `6fTppcHyKZzqUQ6CZmspLBGunFTE9e5me3MkM8p3hzpi` / `7NTpHNciScTY8tvx28yTxBqBxXVWv7GiZJMcthrhGDhS` |
| Raydium CLMM / pool | `DRayAUgENGQBKVaX8owNhgzkEDyoHTGVEGHVJT1E9pfH` / `889kbXvW5YXzx9qpfwLw3NbhKQMsGMccPhYRRzNCVrH1` |
| AmmConfig | `CD4aJtX11cqTCAc83nxSPkkh5JW2yjD6uwHeovjqQ1qu` |

PDA используют seeds `vault`, `vault_tokens`, `vault_tokens_b`, `share_mint`, каждый с primary mint. Карточка использует `[user_card, vault, owner]`. NFT mint использует `[position_nft, vault, nonce u64 LE]`, ATA принадлежит Vault PDA. Raydium personal position использует `[position, nftMint]`, protocol position — `[position, pool, lower i32 LE, upper i32 LE]`, tick arrays — `[tick_array, pool, start i32 BE]`. CLMM tick spacing 60. AmmConfig в слоте `527731605` показал trade fee `2500/1_000_000` (0,25%) и raw protocol/fund rates `120000`/`40000`. Week 13 скрипты используют 1% slippage и стартовый диапазон цены ±5% с выравниванием тиков. Frontend должен перечитывать цену, ликвидность и tick arrays для каждой котировки.

Публичные пользовательские инструкции `create_user_card`, `deposit(u64)`, `withdraw(u64)`. `initialize_vault` однократно создаёт конкретный PDA и назначает signer администратором. Остальные инструкции `set_paused`, `swap`, `open_position`, `collect_position_fees`, `close_position` требуют signer, совпадающего с VaultState.admin. Upgrade authority управляет ProgramData и имеет отдельную роль от полномочий Vault, даже когда ключ совпадает. Rebalance выполняется тремя отдельными транзакциями через журнал Week 13.

VaultState (451 байт с discriminator) хранит admin, mints, SPL vault accounts, pool, fee wallet, totals, pause и данные позиции: NFT, ticks, liquidity, nonce, комиссии. UserCard (105 байт) хранит владельца, Vault и накопительные счётчики deposit/mint/withdraw/burn. Для пользовательской позиции считываются реальные SPL shares: они переводимы, поэтому накопительные `UserCard.shares` не определяют текущий баланс. Eco-Patron будет read-only признаком ненулевого SPL share balance. W11A, W11B и shares используют 6 decimals. Вносится минимум 1 W11A, комиссия 1% округляется вниз до raw units, выпуск/погашение пропорциональны и округляются вниз. Учитывайте недостаток SPL средств, dust и нулевой результат. Pause блокирует deposit и оставляет withdraw доступным в одноактивном режиме. Активная CLMM-позиция или ненулевой secondary блокируют обе операции. Общего NAV нет.

## Обновление Devnet

Read-only сверка в слоте `527731605` подтвердила Loader-v3, неизменную ProgramData с deployment slot `527675970`, authority и старый SHA-256 `f85ba76f2cfded6540c3c7678f8fac5ed119204b97e71980bc6ae1cb96ea9619`. Баланс payer `16.992491 SOL`. Сравнение `f90d777..3f8a914` показало изменения в логике idle accounting и в проверке tick spacing. IDL, Program ID, PDA seeds, типы и размер существующих аккаунтов сохранены. Миграция или переинициализация Vault при upgrade не требуются. Существующий бинарник на Devnet пока применяет прежние проверки idle accounting.

| Показатель | Измерение или оценка |
|---|---|
| Текущая ёмкость ProgramData под ELF | 622 112 байт |
| Исправленный ELF | 622 296 байт, SHA-256 `f02fa9db446cec5d190b9e01e7d005a7e5f7ac6b4c13937540653b809be49425` |
| Недостающее место | 184 байта |
| Увеличение ProgramData на 10 240 байт | 0,0520192 SOL дополнительного rent по текущей RPC-котировке |
| Временный Buffer с заголовком 37 байт | 3,16210188 SOL rent, освобождаемый при успешном upgrade |
| Транзакционные комиссии | Порядка 0,003–0,005 SOL без priority fee и повторов. Точное значение зависит от числа write-транзакций. |

Заложить около 3,22 Devnet SOL на время операции без priority fee и с резервом сверху. После согласования проверить authority и хеши свежей сборки, сохранить копию прежнего ELF и срез счетов, отрепетировать extend/upgrade на Localnet, затем использовать существующий Program ID с действующим upgrade authority. CLI 2.1.0 поддерживает явный `program extend` и автоматическое расширение при `program deploy`. Увеличение на 10 KiB учитывает документированный минимум для активированного SIMD-0431. Проверить slot, новый хеш, баланс и неизменность PDA после finalize. При обрыве загрузки проверять существующий Buffer и его authority перед возобновлением или закрытием. Обновление целиком зависит от одного ключа. Изменение бинарника при незавершённом rebalance добавило бы неопределённость и требует предварительной сверки журнала. [Документация Loader-v3](https://solana.com/docs/core/programs/program-deployment)

## Архитектура и проверка

- `src/ui`, `src/pages`, `src/assets` — база компонентов, оболочка пяти разделов, дизайн-токены и политика ассетов. Eco Vault загружает Wallet Adapter отдельно от основного интерфейса.
- `src/config`, `src/blockchain`, `src/wallet` — адреса, исходный IDL, PDA/ATA, декодирование VaultState, проверки режима, Explorer и провайдеры Wallet Standard. Подключение и подписание в UI относятся к Week 14.2.
- `src/localization` — общие словари ru/en/kk, смена `document.lang` и сохранение языка в LocalStorage.
- `src/services`, `src/types` — каталог Demo Design Provider, сменные интерфейсы дизайна и заказов, IndexedDB для фото и черновиков. Оплата заказов останется отделена от средств Vault/CLMM.
- `scripts/setup-devnet-demo.ts` — read-only режим по умолчанию, проверка genesis, SOL, SPL mint, ATA, VaultState и готовности. Адресы можно передать через повторяемый `--wallet`. `--mode create-atas` и `--mode distribute --target-raw 1000000` показывают план. Отправка требует одновременно `--apply --signer <локальный-файл>` и явно заданные адреса. Раздача доводит баланс до цели из существующего primary ATA signer. Запуски выполнять последовательно, после таймаута сначала смотреть напечатанную подпись. CLI удерживает 1 с между RPC-запросами, а web3.js повторяет 429 с backoff. `SOLANA_RPC_URL` относится только к Node CLI. Write-режимы представлены кодом и проверкой аргументов. На Devnet выполнен read-only прогон.
- Сборка Vite и три теста прошли. HTTP smoke test подтвердил раздачу HTML и JS через Vite Preview. Визуальную проверку в браузере предстоит выполнить при создании полноценных экранов. Devnet dry-run в слоте `527733151` подтвердил существующие пользовательскую карту и три ATA администратора, share balance `1 980 000` raw units и готовность по проверяемым условиям. Источники Weeks 08–13 остались прежними.
- `npm audit --omit=dev` сообщил 18 записей (5 high, 13 moderate), в том числе транзитивные `bigint-buffer` и `toml` в Solana/Anchor-стеке. Рекомендованный npm downgrade SPL Token до 0.1.8 непригоден для используемого API. Foundation использует согласованные Week 13 версии и рассчитана на локальную/Devnet-демонстрацию. До публичной эксплуатации потребуется пересмотр зависимостей и тесты end-to-end.

**Готовность к Week 14.2.** Есть рабочая сборка, совместимый IDL и подтверждённый путь upgrade с сохранением адресов. Для следующего этапа остаются согласование обновления, выбор публичных адресов демонстрационных пользователей и интеграция кошелька, Eco Vault и административных действий.
