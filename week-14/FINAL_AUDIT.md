# Appcycling — Week 14.5 Final Audit

30 ноября 2026 г. Область проверки — клиент Week 14, Liquidity Vault Week 13, Order Escrow и их опубликованные Devnet-состояния. Исторические заключения использованы как исходные данные. [TECHNICAL_AUDIT](../TECHNICAL_AUDIT.md) · [SECURITY-REVIEW](../SECURITY-REVIEW.md) · [Crash Test](CRASH_TEST_REPORT.md)

## Итог

Appcycling готов к университетской демонстрации с Localnet и к read-only показу Devnet. Для показа с подписанием в настоящем Phantom нужна ручная проверка из отдельного тестового профиля. В Chromium проверено переключение между двумя тестовыми аккаунтами через Wallet Standard. Выплата, возврат, расчёты Vault и реальное исполнение Raydium CPI проверены отдельно. Демонстрационные W11A, W11B, shares и SOL используются исключительно в тестовых сетях. Известные риски доступности Vault препятствуют публичному финансовому запуску. [Запуск и сценарий защиты](DEMO_GUIDE.md)

Проверка Devnet выполнялась чтением. Исторический код Weeks 08–13 и ELF обоих контрактов сохранены. Переход к Week 15 требует отдельного задания.

## Реестр результатов

Оценка относится к риску в Appcycling. Записи npm приводятся отдельно с уровнем, установленным advisory.

| ID | Уровень | Результат и статус |
|---|---|---|
| H1 | High | Внешний перевод W11B в idle Vault блокирует deposit/withdraw, а строгая сверка SPL со счётчиками блокирует swap/open. Блокировка пользовательских операций воспроизводится существующим Localnet-тестом. У контракта отсутствует согласованный маршрут сверки вторичного баланса. Требуется разрешение на изменение Week 13 и отдельное решение по Devnet. |
| H2 | High | Внешнее SPL burn доли во время активной CLMM-позиции меняет live supply. Localnet показал `InvalidVaultState` для collect/close и блокировку вывода, при сохранённых остатках W11A/W11B. Исправление требует согласования Week 13. |
| H3 | High | Первичное прямое пополнение пустого Vault или полное внешнее сжигание shares при остатке W11A оставляет `tokens > 0, shares == 0`. Сверка idle отклоняет это состояние. Подтверждено кодом, кейс отдельного восстановления на валидаторе не запускался. Что делать с активами без владельцев shares, требует решения по модели учёта. |
| H4 | High | Оба ProgramData имеют одну действующую upgrade authority. Компрометация этого ключа даёт контроль над кодом обоих контрактов. Полномочия проверены публичным RPC. Изменение модели управления требует отдельного решения. |
| H5 | High | Anchor зависел от TOML `3.0.0` с шестью advisory. Достижимость связана с разбором TOML в Node-инструментах, web bundle использует browser entrypoint Anchor. Исправлено узким override на `5.0.1`, по lock-файлу. |
| M1 | Medium | Во время восстановления UI мог оставлять кнопку сверки заблокированной или показывать финализацию до записи результата сверки. Исправлено реактивным состоянием загрузки, последовательной сверкой сети и журнала и локализованным сообщением при сбое чтения. Браузер проверяет потерю ответа, ошибку чтения, повторную сверку той же подписи и reload. |
| M2 | Medium | Совпадающие обновления списка Escrow умножали вызовы RPC. Исправлено совместным ожиданием одного чтения на кошелёк с очередью для более свежего `minContextSlot`. E2E сразу вызывает refresh дважды и сверяет ровно три запроса по ролям. |
| M3 | Medium | Между дедлайном и концом арбитража распоряжается только арбитр. При его отсутствии заказ ждёт `arbitration_end`, после чего клиент может вернуть сумму. Мастер рискует остаться без оплаты, если работы выполнены и спор не рассмотрен. Остаток модели демо. |
| M4 | Medium | Settlement требует текущего системного счета назначения. Для ранее отсутствующего получателя платёж меньше необходимого rent может быть отклонён сетью. Получатель может предварительно пополнить свой системный счёт, либо используется предусмотренный контрактом refund в подходящий период. Проверка поведения произвольных внешних кошельков остаётся отдельной задачей. |
| L1 | Low | My Orders загружал фото каждого черновика из IndexedDB. Фото теперь загружается при открытии карточки, Blob URL освобождается при закрытии. Превью раскрытой карточки проходит проверку после перезагрузки. |
| L2 | Low | В предпросмотре Escrow ТЗ могло оставаться на языке создания. Eco-Patron называл Devnet на Localnet. Предпросмотр использует текущий словарь и сохранённые данные черновика. Текст Eco-Patron учитывает выбранную сеть. |
| L3 | Low | Терминальные PDA Escrow сохраняют storage rent и любые дополнительные входящие lamports без механизма вывода. Localnet проверил, что выплачивается только зафиксированная сумма. Клиент видит условия хранения в предпросмотре. |
| L4 | Low | `bigint-buffer@1.1.5` остаётся в дереве установленных зависимостей. Для используемых путей подтверждён JS fallback. Подробности и границы меры ниже. |
| L5 | Low | Казахский пункт «Тапсырыстарым» выходил из своей колонки при 360 и 390 px. Добавлены перенос внутри мобильной колонки и точка переноса для этого слова. После исправления проверены все ширины и языки. |
| L6 | Low | Tailwind сканировал тесты и отчёты QA и генерировал лишние утилиты. Поиск классов ограничен `src`, размер CSS снизился с 42,52 до 39,05 кБ в чистом каталоге с теми же тестами. |
| I1 | Informational | Тест Week 14 мог запрашивать запись транзакции сразу после подтверждения, пока RPC ещё её индексировал. Добавлено ограниченное ожидание с проверкой настоящих `innerInstructions`. |

| Critical | High | Medium | Low | Informational | Всего |
|---|---|---|---|---|---|
| 0 из 0 закрыто | 1 из 5 закрыто | 2 из 4 закрыто | 4 из 6 закрыто | 1 из 1 закрыто | **8 из 16 закрыто** |

## Контракты и полномочия

- **Vault.** `VaultState` и token accounts связаны через Anchor PDA seeds, адреса SPL mint/fee, владельцев и signer. Share-токены свободно передаются. Владение UserCard не даёт права на вывод чужих shares. Депозит удерживает `floor(amount × 100 / 10 000)` raw units, а выпуск и погашение используют проверенные операции `u128`, округление вниз и сужение до `u64` с проверкой. Проверены подмена fee/source/card, сторонний admin, недостаточный баланс, повтор карточки, перенос shares, округление и итоговые остатки. Pause и условия CLMM проверяются отдельно. Сведения о H1–H3 сохраняют актуальность.
- **Raydium.** Vault фиксирует pool и CLMM program ID. Проверяются CPI program, pool config, token mints, vault accounts, tick-array PDA, NFT и personal position. Лимиты входа/выхода и откат при slippage проверены на реальной программе Raydium в Localnet, а восстановление сверяет finalized snapshot и историю записанного шага. Рядом существует отдельный mocked набор для неоднозначного RPC и остановки при расхождении.
- **Order Escrow.** `create_and_fund_order` атомарно создаёт `Order` PDA из `order`, client и UUID и переводит SOL от подписавшего клиента. Участники, сумма и сроки записываются единожды. Обе settlement-инструкции требуют signer и `Account<Order>` с правильными seeds/owner, подтверждают системный адрес получателя и переходят из `Funded` в один терминальный статус. Границы разрешений — `t < deadline`, `deadline ≤ t < arbitration_end`, `t ≥ arbitration_end`. Проверены overflow срока, диапазоны, нулевой amount, повторные попытки, подмена, лишние lamports и rent-exemption. У Escrow отдельные program ID, PDA, SOL и авторизация. Vault W11A, W11B, shares и CLMM не участвуют в Escrow.
- **Управление и residual risk.** `initialize_vault` назначает первого администратора выбранного PDA. Для используемого Devnet Vault PDA уже инициализирован и текущий администратор проверен. Оба upgrade authority действуют. Организационный контроль ключа и отдельная эксплуатационная политика выходят за область данного коммита. [Solana Loader и полномочия](https://solana.com/developers/docs/programs/deploying)

## npm audit и воспроизводимость

Дата проверки 30 ноября 2026 г. Исходный `npm audit` и production-подмножество вернули по **6 High** записей. После override оба вернули по **4 High**, все из одного advisory для нативного `bigint-buffer`. npm считает уязвимые зависимости и затронутые пакеты-потребители отдельно. `npm audit fix --force` не использовался. [Сводка registry](audit-evidence/dependencies.json)

| Путь в lock-файле | Advisory, применимость и решение |
|---|---|
| `@coral-xyz/anchor → toml` | Production-зависимость по манифесту. Код parser используется при загрузке Anchor workspace в Node, где риск связан с чтением TOML из недоверенного источника. Фото и черновики проходят по отдельным путям. Узкий override на `5.0.1` убрал все шесть advisory и запись Anchor из отчёта. Парсинг буфера реального `escrow/Anchor.toml`, чистый `npm ci`, тесты и SBF и клиентские сборки прошли. [GHSA-82x6-q7mm-w9cf](https://github.com/advisories/GHSA-82x6-q7mm-w9cf) · [GHSA-v5mp-jgw5-2x6j](https://github.com/advisories/GHSA-v5mp-jgw5-2x6j) · [GHSA-4qx8-w7c3-pj3p](https://github.com/advisories/GHSA-4qx8-w7c3-pj3p) · [GHSA-9j65-hcg3-gc64](https://github.com/advisories/GHSA-9j65-hcg3-gc64) · [GHSA-9qmh-m7c6-f92p](https://github.com/advisories/GHSA-9qmh-m7c6-f92p) · [GHSA-h895-cgqg-jf52](https://github.com/advisories/GHSA-h895-cgqg-jf52) |
| `@raydium-io/raydium-sdk-v2 → @solana/spl-token → @solana/buffer-layout-utils → bigint-buffer` | Production. `CVE-2025-3194` относится к нативному `toBigIntLE`. Патча для используемого пакета registry не предлагает. `allowScripts.bigint-buffer=false` блокирует сборку нативного модуля. После чистого `npm ci` найдено 0 файлов `.node` под `bigint-buffer`, а тесты явно использовали JS fallback. В browser bundle этот путь использует реализацию JS. Сохраняется риск, если окружение принудительно включает или вручную собирает нативный модуль. Замена SPL/Raydium-стека требует проверки совместимости реального CPI. [CVE-2025-3194](https://github.com/advisories/GHSA-3gc7-fjrx-p6mg) · [npm allowScripts](https://docs.npmjs.com/cli/v11/using-npm/config/) |

Чистая установка выделена в `/tmp`, Node `24.22.3`, npm `11.19.1`, Vite `7.3.8`, React `19.3.1`. npm сообщил о непокрытых install scripts `bufferutil`, `esbuild` и `utf-8-validate`. Установка, тесты и сборка успешно завершились с действующей политикой. Версионируемые lock-файлы и IDL сохранены. Проверка 223 текстовых blobs в истории репозитория и файлов нового коммита не обнаружила Solana keypair JSON и литералов проверяемых форматов приватных ключей и токенов. `.gitignore` исключает keypair и `.env`, Escrow дополнительно исключает `.local/`. История внешнего оригинального Appcycling и старые веб-деплои не входили в проверку.

## Devnet

[JSON-снимок RPC и 26 подписей](audit-evidence/devnet.json) включает публичные адреса, размеры и SHA-256 бинарников, IDL hashes, upgrade authority и контекст finalized слота `527778716`.

| Программа | ELF и история |
|---|---|
| Liquidity Vault `HoP4zCHEA73gfjMkJie5tXxszwyYACBPbEP4fGBDbKgr` | 622 296 байт, SHA-256 `f02fa9db446cec5d190b9e01e7d005a7e5f7ac6b4c13937540653b809be49425` совпал с локальным ELF. [ProgramData](https://explorer.solana.com/address/Cd4BZ8EBB2rScJgCzTWn8BZgqyEFuNCipN21mDQgosLa?cluster=devnet) · [Upgrade и smoke](CORE_WEB3.md#devnet-upgrade-и-smoke-transaction) |
| Order Escrow `2GQrEeMiNQFpzMyESucpfymbcm8dKYwnQEjf9M8sQFmD` | 217 776 байт, SHA-256 `b8c494b1f569de2c1b2113497e3921038140a8dcde902e18cbf7d66288d4172f` совпал с локальным ELF. [ProgramData](https://explorer.solana.com/address/5eseZYKsLnN4Jda8ad8xebSWDbcyQbyAg19GpUzTFAhi?cluster=devnet) · [Deployment и smoke](ESCROW.md) |

Оба локально сгенерированных Anchor IDL побайтово совпали с отслеживаемыми JSON и Program IDs. Проверены ссылки Week 14.2 и 14.4, сохранённые транзакции и позиции Week 13 из конфигурации. Все **26** уникальных подписей имели `finalized` и `err: null`. Состояние Vault — `1 979 068` W11A, `0` W11B, `1 980 000` shares в raw units, совпали отслеживаемые значения. CLMM-позиция закрыта, nonce `2`. В пуле Raydium тик `0`, liquidity `2 272 708 300`, обе исторические personal positions и их NFT token accounts отсутствуют. Оба Escrow PDA имеют запись суммы `1 000 000` lamports и остаток `1 432 560` lamports. Первый `Released`, второй `Refunded`. Баланс спонсора `15.81222776 Devnet SOL`. Новых транзакций и расходов в рамках проверки нет.

## Интерфейс, локализация и доступность

Chromium `159.0.8154.6`, viewport height `900` CSS px. Прогнаны **108** комбинаций экрана, ширины и языка. В итоговом прогоне горизонтального переполнения, выхода текста из мобильной колонки и перекрытия навигации селектором языка не обнаружено. Проверены реальная клавиатурная активация ссылки «К содержимому», видимость фокуса, поля, раскрытие предпросмотра, пустые результаты, ошибки и состояние неопределённой транзакции. Admin открыт эфемерным пользователем, который действительно записан администратором тестового Vault.

Измерение контраста axe-core на 390 px дало **0 нарушений в 18 прогонах**. Для нативных `select`, которые axe оставил на ручную проверку, вычисленные цвета текста и фона `#212121` / `#ffffff` дают примерно `16.1:1`. Визуальная проверка изображений охватила загрузку и кадрирование hero, каталога, превью Studio и карточки заказа. Существующие фотографии, 25 концептов и палитра сохранены. [Браузерные замеры](audit-evidence/browser.json)

### Скриншоты Chromium

| Экран | 360 px | 390 px | 768 px | 1024 px | 1440 px | 1920 px |
|---|---|---|---|---|---|---|
| Home | [360](audit-evidence/screenshots/home-360.jpg) | [390](audit-evidence/screenshots/home-390.jpg) | [768](audit-evidence/screenshots/home-768.jpg) | [1024](audit-evidence/screenshots/home-1024.jpg) | [1440](audit-evidence/screenshots/home-1440.jpg) | [1920](audit-evidence/screenshots/home-1920.jpg) |
| AI Studio | [360](audit-evidence/screenshots/studio-360.jpg) | [390](audit-evidence/screenshots/studio-390.jpg) | [768](audit-evidence/screenshots/studio-768.jpg) | [1024](audit-evidence/screenshots/studio-1024.jpg) | [1440](audit-evidence/screenshots/studio-1440.jpg) | [1920](audit-evidence/screenshots/studio-1920.jpg) |
| Обзор | [360](audit-evidence/screenshots/explore-360.jpg) | [390](audit-evidence/screenshots/explore-390.jpg) | [768](audit-evidence/screenshots/explore-768.jpg) | [1024](audit-evidence/screenshots/explore-1024.jpg) | [1440](audit-evidence/screenshots/explore-1440.jpg) | [1920](audit-evidence/screenshots/explore-1920.jpg) |
| Мои заказы | [360](audit-evidence/screenshots/orders-360.jpg) | [390](audit-evidence/screenshots/orders-390.jpg) | [768](audit-evidence/screenshots/orders-768.jpg) | [1024](audit-evidence/screenshots/orders-1024.jpg) | [1440](audit-evidence/screenshots/orders-1440.jpg) | [1920](audit-evidence/screenshots/orders-1920.jpg) |
| Eco Vault | [360](audit-evidence/screenshots/vault-360.jpg) | [390](audit-evidence/screenshots/vault-390.jpg) | [768](audit-evidence/screenshots/vault-768.jpg) | [1024](audit-evidence/screenshots/vault-1024.jpg) | [1440](audit-evidence/screenshots/vault-1440.jpg) | [1920](audit-evidence/screenshots/vault-1920.jpg) |
| Admin | [360](audit-evidence/screenshots/admin-360.jpg) | [390](audit-evidence/screenshots/admin-390.jpg) | [768](audit-evidence/screenshots/admin-768.jpg) | [1024](audit-evidence/screenshots/admin-1024.jpg) | [1440](audit-evidence/screenshots/admin-1440.jpg) | [1920](audit-evidence/screenshots/admin-1920.jpg) |

Дополнительно сохранены казахское меню при 360 px, предпросмотр Escrow с локализованным ТЗ и сетевое состояние после потерянного ответа. Base58-адреса в доказательствах публичны. Подписи с `customUrl` принадлежат одноразовому Localnet. [KK меню](audit-evidence/screenshots/home-kk-360.jpg) · [Предпросмотр](audit-evidence/screenshots/checkout-kk-390.jpg) · [Неизвестный результат](audit-evidence/screenshots/unknown-en-390.jpg)

## Production build и RPC

| Выход Vite | Minified | Gzip |
|---|---:|---:|
| Основной JS | 304,10 кБ | 95,97 кБ |
| `FinanceRoutes` | 601,84 кБ | 178,63 кБ |
| `clmm` | 714,47 кБ | 196,59 кБ |
| CSS | 39,05 кБ | 6,82 кБ |

Finance загружается при входе в заказы или Vault. SDK Raydium загружается по запросу Admin. Главная не обращалась к Solana RPC в браузере. Hero загружается сразу, изображения галереи и фото черновиков ленивые, ассеты локальные WebP. Измерение выполнено на production-сборке. Vite сохраняет предупреждение для двух отложенных чанков крупнее 500 кБ. Дополнительное разбиение потребует профилирования загрузки и кэша. CSS ограничен пользовательским исходным деревом. [Tailwind source detection](https://tailwindcss.com/docs/detecting-classes-in-source-files)

Браузерная очередь Devnet сохраняет интервал 800 мс, read-only CLI — 1 c. Проверка HTTP 429 наблюдала повтор web3.js после 500 мс и успешное чтение с Localnet. Повторное обновление Escrow делит запросы одного кошелька и отдаёт приоритет актуальному `minContextSlot`. Чтение по трём ролям нужно из-за отдельных memcmp-полей Solana. В браузере не было неожиданных ошибок консоли. Ожидаемые 429, потеря интернета и сброс соединения перечислены в JSON. IndexedDB открылся после reload, хранение фото и черновика проверено, Blob URL ограничены открытыми превью. Продолжительная проверка утечек и нагрузка с большим числом заказов остаются за рамками прогона. [Браузерные доказательства](audit-evidence/browser.json)

## Границы выпуска

Ручная сессия в Phantom, Firefox/Safari, скринридер и мобильные устройства остаются непроверенными. Для закрытия H1–H3 требуется согласовать исправления контрактных правил Week 13, затем подтвердить их реальными Localnet сценариями и отдельно решить вопрос об обновлении Devnet. Для demo используются известные тестовые участники Escrow и проверенные балансы. Готовность к Week 15 ограничена учебным сценарием и отдельным планированием следующего этапа. [Инструкция запуска и ручной проверки](DEMO_GUIDE.md)
