import { lazy, Suspense } from 'react';
import { messages, type Locale, type Page } from '../localization/messages';
import { Card } from '../ui/Card';

const VaultProviders = lazy(async () => ({
  default: (await import('../wallet/WalletProviders')).WalletProviders,
}));

export function Section({ page, locale }: { page: Page; locale: Locale }) {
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
  return page === 'vault' ? <Suspense fallback={body}><VaultProviders>{body}</VaultProviders></Suspense> : body;
}
