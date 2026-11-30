import type { Locale } from './messages';

const words = {
  escrow: ['Защищённая оплата заказа', 'Order escrow', 'Тапсырыстың қорғалған төлемі'],
  escrowNote: ['Это тестовый платёж в SOL. Оценка работ в тенге указана отдельно и не конвертируется в SOL.', 'This is a test payment in SOL. The KZT work estimate is separate and is not converted to SOL.', 'Бұл SOL түріндегі сынақ төлемі. Жұмыс құны теңгемен бөлек көрсетіледі және SOL-ға айырбасталмайды.'],
  escrowRules: ['До дедлайна клиент может выплатить мастеру, а мастер — вернуть оплату. Затем решает арбитр. По окончании арбитража клиент может вернуть оплату.', 'Before the deadline, the client can release payment and the maker can refund. The arbiter decides during the dispute window. After it ends, the client can reclaim payment.', 'Мерзімге дейін клиент төлей алады, ал шебер төлемді қайтара алады. Даулы кезеңде төреші шешеді. Кезең аяқталған соң клиент төлемді қайтара алады.'],
  destination: ['Счёт назначения', 'Destination account', 'Қабылдаушы шот'],
  chooseDraft: ['Выберите черновик', 'Choose a draft', 'Нобайды таңдаңыз'],
  workEstimate: ['Оценка работ', 'Work estimate', 'Жұмыс бағасы'],
  testAmount: ['Тестовая сумма, SOL', 'Test amount, SOL', 'Сынақ сомасы, SOL'],
  deadlineDays: ['Дней до дедлайна', 'Days until deadline', 'Мерзімге дейінгі күндер'],
  arbitrationDays: ['Дней на арбитраж', 'Days for arbitration', 'Төрелік күндері'],
  deadline: ['Дедлайн', 'Deadline', 'Соңғы мерзім'],
  arbitrationEnd: ['Конец арбитража', 'Dispute window ends', 'Төрелік кезеңнің соңы'],
  storageRent: ['Депозит за хранение, SOL', 'On-chain storage deposit, SOL', 'Желіде сақтау депозиті, SOL'],
  rentNote: ['Депозит за хранение остаётся в записи после выплаты или возврата. Сетевая комиссия оплачивается отдельно.', 'The storage deposit remains in the record after settlement. The network fee is separate.', 'Сақтау депозиті төлемнен кейін жазбада қалады. Желі комиссиясы бөлек төленеді.'],
  client: ['Клиент', 'Client', 'Клиент'],
  maker: ['Мастер', 'Maker', 'Шебер'],
  arbiter: ['Арбитр', 'Arbiter', 'Төреші'],
  funded: ['Средства в эскроу', 'Funded in escrow', 'Қаражат эскроуда'],
  arbitration: ['Арбитражный период', 'Dispute window', 'Төрелік кезең'],
  returnWindow: ['Клиент может вернуть оплату', 'Client can reclaim payment', 'Клиент төлемді қайтара алады'],
  released: ['Выплачено мастеру', 'Released to maker', 'Шеберге төленді'],
  refunded: ['Возвращено клиенту', 'Refunded to client', 'Клиентке қайтарылды'],
  fundOrder: ['Внести тестовую оплату', 'Fund test payment', 'Сынақ төлемін салу'],
  releaseOrder: ['Выплатить мастеру', 'Release to maker', 'Шеберге төлеу'],
  refundOrder: ['Вернуть клиенту', 'Refund client', 'Клиентке қайтару'],
  ordersOnChain: ['Заказы в сети', 'On-chain orders', 'Желідегі тапсырыстар'],
  none: ['Для этого кошелька заказы не найдены.', 'No orders found for this wallet.', 'Бұл әмиян үшін тапсырыс табылмады.'],
  noMetadata: ['Фото и ТЗ на этом устройстве недоступны.', 'The photo and brief are unavailable on this device.', 'Фото мен тапсырма бұл құрылғыда жоқ.'],
  noActions: ['Для этого кошелька сейчас нет доступных действий.', 'This wallet has no available actions right now.', 'Қазір бұл әмиянға қолжетімді әрекет жоқ.'],
  record: ['Запись заказа в Explorer', 'Order record in Explorer', 'Explorer-дегі тапсырыс жазбасы'],
  escrowConfig: ['Не удалось прочитать программу или запись заказа в выбранной сети.', 'Could not read the escrow program or order record on this network.', 'Бұл желідегі эскроу бағдарламасы немесе тапсырыс оқылмады.'],
  escrowId: ['Некорректный идентификатор черновика.', 'Invalid draft identifier.', 'Нобай идентификаторы жарамсыз.'],
  escrowAmount: ['Введите положительную сумму SOL с точностью до 9 знаков.', 'Enter a positive SOL amount with up to 9 decimal places.', '9 ондық таңбаға дейінгі оң SOL сомасын енгізіңіз.'],
  escrowSchedule: ['Проверьте сроки. Дедлайн должен быть в будущем, не дальше 30 дней, арбитраж — до 7 дней.', 'Check the schedule. The deadline must be in the future, at most 30 days away, with up to 7 days of arbitration.', 'Мерзімдерді тексеріңіз. Соңғы мерзім болашақта және 30 күннен, төрелік 7 күннен аспауы тиіс.'],
  escrowParticipants: ['Клиент, мастер и арбитр должны использовать разные кошельки.', 'Client, maker and arbiter must use different wallets.', 'Клиент, шебер және төреші әртүрлі әмиян қолдануы керек.'],
  escrowUnauthorized: ['Для этого кошелька или текущего периода действие недоступно.', 'This action is unavailable for this wallet or time window.', 'Бұл әрекет осы әмиянға немесе ағымдағы кезеңге қолжетімсіз.'],
  escrowSettled: ['Этот заказ уже оплачен или завершён в сети.', 'This order is already funded or settled on-chain.', 'Бұл тапсырыс желіде қаржыландырылған немесе аяқталған.'],
  escrowWallet: ['Этот черновик связан с другим кошельком. Подключите указанного клиента.', 'This draft is linked to another wallet. Connect the indicated client.', 'Бұл нобай басқа әмиянға байланыстырылған. Көрсетілген клиентті қосыңыз.'],
  escrowReconciled: ['Состояние заказа подтверждено в сети. Сохранённая подпись не обязательно относится к этому изменению.', 'Order state was verified on-chain. The saved signature may not be the transaction that changed it.', 'Тапсырыс күйі желіде расталды. Сақталған қолтаңба осы өзгеріске жатпауы мүмкін.'],
  linked: ['Черновик связан с эскроу.', 'Draft linked to escrow.', 'Нобай эскроуға байланыстырылған.'],
} as const;

export type EscrowKey = keyof typeof words;
const index = { ru: 0, en: 1, kk: 2 } as const;
export const escrowText = (locale: Locale, key: EscrowKey) => words[key][index[locale]];
export const isEscrowKey = (key: string): key is EscrowKey => Object.hasOwn(words, key);
