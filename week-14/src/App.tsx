import { useEffect, useState, useSyncExternalStore } from 'react';
import { isLocale, languages, messages, pageFromHash, pages } from './localization/messages';
import { Section } from './pages/Sections';

const localeKey = 'appcycling.locale';
function subscribe(notify: () => void) {
  window.addEventListener('hashchange', notify);
  return () => window.removeEventListener('hashchange', notify);
}

export function App() {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash);
  const page = pageFromHash(hash);
  const query = hash.split('?')[1] ?? '';
  const [locale, setLocale] = useState(() => {
    try {
      const value = localStorage.getItem(localeKey);
      if (isLocale(value)) return value;
    } catch { /* Storage can be disabled by the browser. */ }
    return 'ru' as const;
  });
  useEffect(() => {
    document.documentElement.lang = locale;
    try { localStorage.setItem(localeKey, locale); } catch { /* Keep the current session usable. */ }
  }, [locale]);
  useEffect(() => { window.scrollTo(0, 0); }, [page]);
  const copy = messages[locale];

  return (
    <div className="shell">
      <a className="skip" href="#main" onClick={(event) => {
        event.preventDefault();
        document.getElementById('main')?.focus();
      }}>{copy.skip}</a>
      <header>
        <a href="#/home" className="wordmark">appcycling<span>.</span></a>
        <select aria-label={copy.language} value={locale} onChange={({ target }) => {
          if (isLocale(target.value)) setLocale(target.value);
        }}>
          {Object.entries(languages).map(([id, label]) => <option key={id} value={id} lang={id}>{label}</option>)}
        </select>
        <nav aria-label={copy.nav}>
          {pages.map((id) => (
            <a key={id} href={`#/${id}`} aria-current={page === id ? 'page' : undefined}>
              {copy.pages[id].label}
            </a>
          ))}
        </nav>
      </header>
      <Section page={page} locale={locale} query={query} />
    </div>
  );
}
