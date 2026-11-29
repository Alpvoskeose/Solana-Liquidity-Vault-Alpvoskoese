import { lazy, Suspense, useEffect, useState } from 'react';
import { messages, type Locale, type Page } from '../localization/messages';
import { Explore, Home, Orders } from './ProductPages';
import { Studio } from './Studio';
import { Card } from '../ui/Card';

const VaultPage = lazy(() => import('./VaultPage'));

export function Section({ page, locale, query }: { page: Page; locale: Locale; query: string }) {
  const [visitedVault, setVisitedVault] = useState(page === 'vault');
  const [visitedStudio, setVisitedStudio] = useState(page === 'studio');
  useEffect(() => {
    if (page === 'vault') setVisitedVault(true);
    if (page === 'studio') setVisitedStudio(true);
  }, [page]);
  const copy = messages[locale];
  const section = copy.pages[page];
  const body = (
    <main id="main" tabIndex={-1} className={page === 'vault' ? 'vault' : ''}>
      <Card>
        {page === 'studio' && <p className="mode">{copy.demo}</p>}
        <h1>{section.title}</h1>
        <p className="intro">{section.description}</p>
        {page === 'home' && <a className="button" href="#/studio">{copy.pages.studio.label}</a>}
      </Card>
    </main>
  );
  return <>
    {page === 'home' && <Home locale={locale} />}
    {page === 'explore' && <Explore locale={locale} query={query} />}
    {page === 'orders' && <Orders locale={locale} query={query} />}
    {(visitedStudio || page === 'studio') && <Studio active={page === 'studio'} locale={locale} query={query} />}
    {(visitedVault || page === 'vault') && <Suspense fallback={page === 'vault' ? body : null}>
      <VaultPage locale={locale} active={page === 'vault'} />
    </Suspense>}
  </>;
}
