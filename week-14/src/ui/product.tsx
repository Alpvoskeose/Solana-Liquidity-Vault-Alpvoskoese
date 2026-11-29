import { useEffect, useState } from 'react';
import { productText } from '../localization/product';
import type { Locale } from '../localization/messages';

export function usePhotoUrl(photo?: Blob | null) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!photo) { setUrl(''); return; }
    const next = URL.createObjectURL(photo);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [photo]);
  return url;
}

export function BriefActions({ brief, locale }: { brief: string; locale: Locale }) {
  const [status, setStatus] = useState<'copied' | 'copyError'>();
  const t = (key: Parameters<typeof productText>[1]) => productText(locale, key);
  return <div className="product-actions">
    <button className="product-secondary" type="button" onClick={async () => {
      try { await navigator.clipboard.writeText(brief); setStatus('copied'); }
      catch { setStatus('copyError'); }
    }}>{t('copy')}</button>
    <button className="product-secondary" type="button" onClick={() => {
      const url = URL.createObjectURL(new Blob([brief], { type: 'text/plain;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'appcycling-brief.txt';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }}>{t('download')}</button>
    {status && <small role="status">{t(status)}</small>}
  </div>;
}
