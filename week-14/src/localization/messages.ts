export const pages = ['home', 'studio', 'explore', 'orders', 'vault'] as const;
export type Page = typeof pages[number];
export const languages = { ru: 'Русский', en: 'English', kk: 'Қазақша' } as const;
export type Locale = keyof typeof languages;

interface Messages {
  nav: string;
  language: string;
  skip: string;
  demo: string;
  pages: Record<Page, { label: string; title: string; description: string }>;
}

export const messages: Record<Locale, Messages> = {
  ru: {
    nav: 'Разделы', language: 'Язык', skip: 'К содержимому', demo: 'Демонстрационные концепты',
    pages: {
      home: { label: 'Главная', title: 'Дайте одежде вторую жизнь', description: 'Найдите идею для переделки одежды и подготовьте задание для мастера.' },
      studio: { label: 'AI Studio', title: 'Студия дизайна', description: 'Готовые идеи для переделки джинсовых курток, пиджаков, рубашек и сумок. Концепты подготовлены заранее.' },
      explore: { label: 'Обзор', title: 'Маркетплейс и мастера', description: 'Здесь появятся изделия и каталог мастеров по апсайклингу.' },
      orders: { label: 'Мои заказы', title: 'Мои заказы', description: 'Черновики заказов будут храниться в этом браузере.' },
      vault: { label: 'Eco Vault', title: 'Eco Vault', description: 'Подключение кошелька, операции с долями и панель администратора появятся на следующем этапе.' },
    },
  },
  en: {
    nav: 'Sections', language: 'Language', skip: 'Skip to content', demo: 'Demo concepts',
    pages: {
      home: { label: 'Home', title: 'Give your clothes a second life', description: 'Find an idea for reworking a garment and prepare a brief for a maker.' },
      studio: { label: 'AI Studio', title: 'Design studio', description: 'Explore prepared upcycling concepts for denim jackets, blazers, shirts and bags.' },
      explore: { label: 'Explore', title: 'Marketplace and makers', description: 'Upcycled pieces and a maker directory will appear here.' },
      orders: { label: 'My Orders', title: 'My Orders', description: 'Order drafts will be stored in this browser.' },
      vault: { label: 'Eco Vault', title: 'Eco Vault', description: 'Wallet connection, share operations and the admin panel are planned for the next stage.' },
    },
  },
  kk: {
    nav: 'Бөлімдер', language: 'Тіл', skip: 'Мазмұнға өту', demo: 'Демонстрациялық тұжырымдамалар',
    pages: {
      home: { label: 'Басты бет', title: 'Киіміңізге екінші өмір сыйлаңыз', description: 'Киімді жаңарту идеясын тауып, шеберге тапсырма дайындаңыз.' },
      studio: { label: 'AI Studio', title: 'Дизайн студиясы', description: 'Джинсы күрткелерді, пиджактарды, жейделерді және сөмкелерді жаңартуға арналған дайын идеялар.' },
      explore: { label: 'Шолу', title: 'Маркетплейс және шеберлер', description: 'Мұнда жаңартылған бұйымдар мен шеберлер каталогы пайда болады.' },
      orders: { label: 'Тапсырыстарым', title: 'Тапсырыстарым', description: 'Тапсырыс нобайлары осы браузерде сақталады.' },
      vault: { label: 'Eco Vault', title: 'Eco Vault', description: 'Әмиянды қосу, үлес операциялары мен әкімші панелі келесі кезеңде қолжетімді болады.' },
    },
  },
};

export function isLocale(value: string | null): value is Locale {
  return value !== null && Object.hasOwn(languages, value);
}

export function pageFromHash(hash: string): Page {
  return pages.find((page) => hash === `#/${page}`) ?? 'home';
}
