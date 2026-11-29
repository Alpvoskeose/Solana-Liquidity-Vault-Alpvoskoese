import { lazy, Suspense, useEffect, useState } from 'react';
import { messages, type Locale, type Page } from '../localization/messages';
import { Card } from '../ui/Card';

const VaultPage = lazy(() => import('./VaultPage'));

export function Section({ page, locale }: { page: Page; locale: Locale }) {
  const [visitedVault, setVisitedVault] = useState(page === 'vault');
  useEffect(() => {
    if (page === 'vault') setVisitedVault(true);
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
    {page !== 'vault' && body}
    {(visitedVault || page === 'vault') && <Suspense fallback={page === 'vault' ? body : null}>
      <VaultPage locale={locale} active={page === 'vault'} />
    </Suspense>}
  </>;
}
