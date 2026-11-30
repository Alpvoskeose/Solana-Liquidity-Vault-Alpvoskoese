# Appcycling — запуск и демонстрация

## Запуск из чистого checkout

Проверено с Node.js `24.22.3` и npm `11.19.1`. Сборка использует npm lock-файл и `allowScripts` из `package.json`.

```sh
cd week-14
npm ci
npm test
npm run build
VITE_APPCYCLING_CLUSTER=devnet npm run dev
```

Откройте URL, который выведет Vite. Devnet также выбран по умолчанию. Для демонстрации production-сборки запустите `npm run preview`. Фото, черновики и выбранный язык остаются в браузере. Используйте отдельный профиль для защиты, если в основном профиле есть другие кошельки или черновики.

## Короткий сценарий защиты

1. На главной покажите фотографии и переход в AI Studio. Загрузите тестовое JPEG, PNG или WebP до 10 МБ. Выберите концепт, измените материалы или детали и покажите обновление стоимости в KZT и ТЗ. Все 25 концептов подготовлены заранее. [Описание каталога](PRODUCT.md)
2. Через «Обзор» переключитесь между маркетплейсом и мастерами. Выберите Indigo Room, сохраните черновик, откройте «Мои заказы» и перезагрузите страницу. Переключите RU / EN / KK и откройте ТЗ.
3. В «Моих заказах» покажите предпросмотр тестовой оплаты и назначение. KZT относится к оценке работ, SOL — к отдельному Escrow. В «Eco Vault» покажите реальные сетевые балансы Vault, share supply и статус CLMM. Admin появляется только у `VaultState.admin`.
4. Для демонстрации без транзакций откройте [выплаченный Escrow](https://explorer.solana.com/address/4tRfbvRroGxCsvsrYnor1PqosTGJ3KXzVAuEVX7v18fA?cluster=devnet), [возвращённый Escrow](https://explorer.solana.com/address/AYo6z7z4ko7A9fPXsaZYEJCiDxJLiQ54xFTm3pouw2vX?cluster=devnet) и [Vault deposit + withdraw](https://explorer.solana.com/tx/5tFrLvQpPTnoZ2nWCKLobHAfK2iGGCwyNH7GBZh7hioVCUvPeobz3i7MySHSTskDNetVpnooHNzwvxD31Mpx4kju?cluster=devnet). Локальные фото и ТЗ доступны на устройстве, где их сохраняли.

## Ручная сессия с настоящим Phantom

Проведите с отдельными тестовыми кошельками после согласования новых Devnet-транзакций. В Week 14.5 использовался Chromium с тестовым адаптером Wallet Standard и реальным Localnet. Ручная проверка расширения Phantom ожидает выполнения.

1. В расширении Phantom выберите **Settings → Developer Settings → Testnet Mode → Solana Devnet**. В приложении подтвердите бейдж **Devnet**, затем нажмите «Подключить Phantom» и сверьте показанный публичный адрес. [Phantom Testnet Mode](https://help.phantom.com/articles/5997313271699)
2. Запросите немного Devnet SOL на собственный публичный адрес через Solana Faucet. Для Vault владелец демонстрационных W11A передаёт на этот адрес минимум `1 W11A` из существующего тестового баланса. Используйте mint `6j2Zgf3zVJ4A98qVPpBYZ1s8q8Ea4XrqqcAtbGLt38xq`. Read-only проверка из `week-14` — `npm run setup:demo -- --wallet <ПУБЛИЧНЫЙ_АДРЕС>`. Пустой ATA сам по себе не даёт баланс W11A. [Solana Faucet](https://faucet.solana.com/) · [Инструкция SPL Token](https://solana.com/docs/tokens/quickstart) · [Подготовка демо](CORE_WEB3.md)
3. В **Eco Vault** введите `1` для депозита. Проверьте комиссию 1%, ожидаемые shares и создание недостающих аккаунтов. Первый запрос отклоните в Phantom. Убедитесь, что UI показал отказ и балансы не изменились. Получите новый предпросмотр и подпишите в согласованной сессии. Дождитесь финализации, затем выберите вывод и используйте фактически полученные shares. Сверьте имевшийся и оставшийся баланс, учитывая округление.
4. Для **Escrow** сохраните два отдельных черновика. В одном выберите тестового мастера, для которого у оператора есть заранее подготовленный Devnet-кошелёк. Публичные адреса ролей хранятся в [demo-addresses.json](escrow/demo-addresses.json). Для каждого заказа проверьте сумму `0.001 SOL`, дедлайн, арбитражный срок, получателя, отдельный rent и сетевую комиссию. Подпишите финансирование клиентом только после согласования и проверьте статус заказа в сети.
5. До дедлайна с клиентского кошелька подпишите «Выплатить мастеру» для первого заказа. Для возврата второго до дедлайна нужен назначенный мастер со своим Devnet-кошельком. Подключите его и подпишите «Вернуть клиенту». Если кошелёк мастера недоступен в согласованной сессии, после `arbitration_end` возврат может сделать клиент. Для короткой защиты используйте уже сохранённую finalized транзакцию возврата. [Выплата](https://explorer.solana.com/tx/47HtBckkmQhVqZB6JpdnZg7mj71X6xWGzZP3iihTTycFpMxwYPgbNgyi82ijBaPDoGFYN9ntpca3kRJDksCDra1b?cluster=devnet) · [Возврат](https://explorer.solana.com/tx/jtVXuMGwbXfhcHtWW8HXVQgMHxvnQimUmjQUhjTayg647fF8Gnorx5UGrKoM2X2sKKUcoJGtNR9DFq1kPY3zmZp?cluster=devnet)
6. После операции откройте ссылку транзакции в Explorer с `cluster=devnet`. Сверьте статус, нужную программу, подписанта и получателя. При сообщении «Исход пока неизвестен» нажмите «Проверить статус» и проверьте тот же signature/PDA перед новым действием. При HTTP 429 дождитесь автоматического повтора и используйте текущую кнопку обновления после завершения запроса.

## Воспроизведение аудита

Инструменты Solana CLI `2.1.0`, Anchor `0.31.1` и Rust/SBF нужны для контрактных тестов. Из корня соберите `anchor build` в `week-13` и в `week-14/escrow`. Для Raydium fixture нужны уже установленные зависимости Week 13 и доступ на чтение к Devnet.

```sh
cd week-14
npm run test:escrow
npm run test:raydium
node --import tsx scripts/verify-devnet.ts
```

Браузерный runner требует свободные `8899`, `19950` и `4175`. Он поднимает Localnet с временными ключами, создаёт production-сборку с баннером Localnet и сохраняет доказательства. `BROWSER_AUDIT_OUTPUT` позволяет указать отдельный каталог. Бинарник Chromium и библиотеки браузера нужны только для QA. Пример с установкой инструментария вне репозитория:

```sh
qa_dir=$(mktemp -d)
npm install --prefix "$qa_dir" --no-audit --no-fund playwright@1.65.1 axe-core@4.14.1
PLAYWRIGHT_BROWSERS_PATH="$qa_dir/browsers" "$qa_dir/node_modules/.bin/playwright" install chromium
PLAYWRIGHT_BROWSERS_PATH="$qa_dir/browsers" \
PLAYWRIGHT_MODULE="$qa_dir/node_modules/playwright/index.mjs" \
AXE_SCRIPT="$qa_dir/node_modules/axe-core/axe.min.js" \
BROWSER_AUDIT_OUTPUT="$qa_dir/evidence" sh tests/run-browser-audit.sh
```

[Итоговый аудит](FINAL_AUDIT.md) · [Crash Test](CRASH_TEST_REPORT.md)
