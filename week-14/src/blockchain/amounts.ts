const U64_MAX = (1n << 64n) - 1n;

export function parseAmount(text: string, decimals = 6): bigint {
  const input = text.trim();
  if (!/^\d{1,20}(?:[.,]\d+)?$/.test(input)) throw new Error('amount');
  const [whole = '', fraction = ''] = input.split(/[.,]/);
  if (fraction.length > decimals) throw new Error('amount');
  const raw = BigInt(whole + fraction.padEnd(decimals, '0'));
  if (raw <= 0n || raw > U64_MAX) throw new Error('amount');
  return raw;
}

export function displayAmount(raw: bigint, decimals = 6): string {
  if (raw < 0n) return '-' + displayAmount(-raw, decimals);
  if (decimals === 0) return raw.toString();
  const digits = raw.toString().padStart(decimals + 1, '0');
  const fraction = digits.slice(-decimals).replace(/0+$/, '');
  return digits.slice(0, -decimals) + (fraction ? `.${fraction}` : '');
}
