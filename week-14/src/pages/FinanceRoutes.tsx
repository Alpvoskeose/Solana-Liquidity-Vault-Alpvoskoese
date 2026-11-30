import { WalletProviders } from '../wallet/WalletProviders';
import type { Locale, Page } from '../localization/messages';
import { Orders } from './ProductPages';
import VaultPage from './VaultPage';
import { EscrowPanel } from './EscrowPanel';

export default function FinanceRoutes({ locale, page, query }: { locale: Locale; page: Page; query: string }) {
  return <WalletProviders>
    <VaultPage locale={locale} active={page === 'vault'} />
    {page === 'orders' && <Orders locale={locale} query={query} renderEscrow={(drafts, selected) =>
      <EscrowPanel locale={locale} drafts={drafts} selected={selected} />} />}
  </WalletProviders>;
}
