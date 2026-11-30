function linkKey(id: string) {
  const cluster = import.meta.env?.VITE_APPCYCLING_CLUSTER === 'localnet' ? 'localnet' : 'devnet';
  return `appcycling.escrow.client.${cluster}.${id}`;
}

// A local link identifies the payer of a draft. Financial state is always read from the PDA.
export function linkedClient(id: string) {
  try { return localStorage.getItem(linkKey(id)); } catch { return null; }
}

export function linkClient(id: string, client: string) {
  const key = linkKey(id);
  const existing = localStorage.getItem(key);
  if (existing && existing !== client) throw new Error('escrowWallet');
  localStorage.setItem(key, client);
}
