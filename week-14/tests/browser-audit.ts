import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Connection, Keypair, PublicKey, sendAndConfirmTransaction, SystemProgram, Transaction } from '@solana/web3.js';
import { createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction } from '@solana/spl-token';
import { addresses as a, programId, vaultInstruction } from '../src/blockchain/instructions';
import { escrowProgram, orderAddress, readOrder } from '../src/blockchain/escrow';
import { deriveDemoUser } from '../src/blockchain/vault';
import { readVault } from '../src/blockchain/vault-client';
import { devnetVault, isLocalGenesis, localnet } from '../src/config/vault';
import { vaultText } from '../src/localization/vault';
import { productText } from '../src/localization/product';
import { escrowText } from '../src/localization/escrow';
import { messages, type Locale } from '../src/localization/messages';
import demo from '../escrow/demo-addresses.json';

const base = 'http://127.0.0.1:4175/';
const rpc = new Connection(localnet.rpc, 'confirmed');
assert(isLocalGenesis(await rpc.getGenesisHash()));
const fixturePayer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.BROWSER_AUDIT_WALLET!, 'utf8'))));
const payer = Keypair.generate();
const secondary = Keypair.generate();
const owner = payer.publicKey;
const maker = new PublicKey(demo.makers.indigo);
const user = deriveDemoUser(owner);
const escrowRent = await rpc.getMinimumBalanceForRentExemption(154);
await sendAndConfirmTransaction(rpc, new Transaction().add(
  SystemProgram.transfer({ fromPubkey: fixturePayer.publicKey, toPubkey: owner, lamports: 100_000_000 }),
  SystemProgram.transfer({ fromPubkey: fixturePayer.publicKey, toPubkey: secondary.publicKey, lamports: 10_000_000 }),
  SystemProgram.transfer({ fromPubkey: fixturePayer.publicKey, toPubkey: maker, lamports: 2_000_000 }),
  createAssociatedTokenAccountIdempotentInstruction(owner, a.fee_wallet, new PublicKey(devnetVault.admin), a.token_mint),
  createAssociatedTokenAccountIdempotentInstruction(owner, user.primaryAta, owner, a.token_mint),
  createMintToInstruction(a.token_mint, user.primaryAta, fixturePayer.publicKey, 4_000_000),
  vaultInstruction('initialize_vault', {}, { ...a, admin: owner, raydium_pool: a.pool_state }),
), [fixturePayer, payer]);

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE!);
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
const page = await context.newPage();
page.setDefaultTimeout(12_000);
const errors: string[] = [];
const rpcCalls: string[] = [];
const firstLoadImages: string[] = [];
let rejectSignature = false;
let loseAcknowledgement = false;
let throttleOnce = false;
let offline = false;
let orderDelay = false;
let failOrderReadOnce = false;
let prompts = 0;
const broadcastMethods = ['sendTransaction', 'requestAirdrop'];
const interrupted: string[] = [];
const steps: string[] = [];
const walletAccounts = [payer, secondary].map(({ publicKey }) => ({ address: publicKey.toBase58(), publicKey: [...publicKey.toBytes()] }));
page.on('pageerror', (error: Error) => errors.push(error.message));
page.on('console', (message: { type(): string; text(): string }) => {
  if (message.type() === 'error') errors.push(message.text());
});
await context.exposeFunction('auditSign', (bytes: number[], address: string) => {
  prompts++;
  if (rejectSignature) return null;
  const signer = [payer, secondary].find((key) => key.publicKey.toBase58() === address);
  assert(signer);
  const tx = Transaction.from(Buffer.from(bytes));
  assert(tx.feePayer?.equals(signer.publicKey));
  assert(tx.instructions.some((ix) => ix.programId.equals(programId) || ix.programId.equals(escrowProgram)));
  tx.partialSign(signer);
  return [...tx.serialize()];
});
function installWallet(accounts: typeof walletAccounts) {
  const chain = 'solana:localnet';
  const candidates = accounts.map((account) => ({ ...account, publicKey: Uint8Array.from(account.publicKey),
    chains: [chain], features: ['solana:signTransaction'] }));
  let chosen = 0;
  let active: typeof candidates = [];
  const listeners = new Set<(change: { accounts: typeof candidates }) => void>();
  const emit = () => listeners.forEach((callback) => callback({ accounts: active }));
  Object.assign(window, { auditSwitch(index: number) {
    chosen = index;
    if (active.length) { active = [candidates[chosen]!]; emit(); }
  } });
  const fixture = {
    name: 'Phantom', version: '1.0.0', icon: 'data:image/svg+xml;base64,PHN2Zy8+', chains: [chain],
    get accounts() { return active; },
    features: {
      'standard:connect': { version: '1.0.0', async connect() { active = [candidates[chosen]!]; emit(); return { accounts: active }; } },
      'standard:disconnect': { version: '1.0.0', async disconnect() { active = []; emit(); } },
      'standard:events': { version: '1.0.0', on(_event: string, listener: (change: { accounts: typeof candidates }) => void) {
        listeners.add(listener); return () => listeners.delete(listener);
      } },
      'solana:signTransaction': { version: '1.0.0', supportedTransactionVersions: ['legacy'], async signTransaction(
        ...requests: { transaction: Uint8Array; account: { address: string } }[]
      ) {
        const sign = (window as unknown as { auditSign: (bytes: number[], account: string) => Promise<number[] | null> }).auditSign;
        return Promise.all(requests.map(async ({ transaction, account }) => {
          const signed = await sign([...transaction], account.address);
          if (!signed) throw Object.assign(new Error('User rejected'), { code: 4001 });
          return { signedTransaction: Uint8Array.from(signed) };
        }));
      } },
    },
  };
  const register = (api: { register(wallet: unknown): void }) => api.register(fixture);
  window.addEventListener('wallet-standard:app-ready', (event) => register((event as CustomEvent).detail));
  window.dispatchEvent(new CustomEvent('wallet-standard:register-wallet', { detail: register }));
}
// tsx preserves function names using __name. The script runs in the browser's own realm.
await context.addInitScript({ content: `function __name(value) { return value; }
  (${installWallet.toString()})(${JSON.stringify(walletAccounts)});` });

// The browser may read or broadcast only against this validator. Fault injection affects transport only.
await context.route('**/*', async (route: any) => {
  const url = route.request().url();
  if (url.startsWith(base)) return route.continue();
  if (!url.startsWith(`${localnet.rpc}/`)) return route.abort();
  const payload = route.request().postDataJSON();
  if (!payload) return route.continue();
  const method = payload.method as string;
  rpcCalls.push(method);
  if (offline) return route.abort('internetdisconnected');
  if (throttleOnce) { throttleOnce = false; return route.fulfill({ status: 429, body: 'test rate limit' }); }
  if (failOrderReadOnce && method === 'getProgramAccounts') {
    failOrderReadOnce = false;
    return route.abort('connectionreset');
  }
  if (orderDelay && method === 'getProgramAccounts') await new Promise((done) => setTimeout(done, 600));
  if (loseAcknowledgement && method === 'sendTransaction') {
    loseAcknowledgement = false;
    const response = await route.fetch();
    const result = await response.json();
    assert(result.result, JSON.stringify(result.error));
    interrupted.push(result.result);
    return route.abort('connectionreset');
  }
  return route.continue();
});

const main = () => page.locator('main:not([hidden])');
const button = (name: string) => main().getByRole('button', { name, exact: true });
const visible = (text: string) => main().getByText(text, { exact: false }).first().waitFor({ state: 'visible' });
const language = async (locale: Locale) => {
  await page.locator('header select').selectOption(locale);
  await page.waitForFunction((lang: string) => document.documentElement.lang === lang, locale);
};
const route = async (path: string) => {
  await page.evaluate((value: string) => { location.hash = `#/${value}`; }, path);
  await main().getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
};
const evidence = resolve(process.env.BROWSER_AUDIT_OUTPUT ?? 'audit-evidence');
mkdirSync(resolve(evidence, 'screenshots'), { recursive: true });

try {
  await page.goto(base);
  await main().locator('.editorial-hero img').waitFor();
  assert(!rpcCalls.length, 'Home must not load Web3 via RPC');
  firstLoadImages.push(...await page.evaluate(() => performance.getEntriesByType('resource').map(({ name }) => name).filter((name) => name.endsWith('.webp'))));
  await language('en');
  await page.keyboard.press('Tab');
  assert(await page.locator('.skip').evaluate((node: HTMLElement) => node === document.activeElement));
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'main');
  await main().locator('.editorial-hero a[href="#/studio"]').click();
  const upload = main().locator('input[type=file]');
  await upload.setInputFiles({ name: 'bad.txt', mimeType: 'text/plain', buffer: Buffer.from('bad') });
  await visible('Choose a JPEG');
  await upload.setInputFiles(resolve('public/editorial/jacket.webp'));
  await main().locator('.dropzone img').waitFor();
  await button('Patchwork').click();
  const estimate = await main().locator('.estimate strong').textContent();
  await main().locator('.work-options input:not(:disabled)').first().click();
  assert.notEqual(await main().locator('.estimate strong').textContent(), estimate);
  await visible('Redesign brief');
  await main().locator('a[href="#/explore?tab=masters&garment=jacket"]').click();
  await visible('Indigo Room');
  await main().locator('a[href*="master=indigo"]').click();
  await button('Save draft').click();
  await main().locator('.draft-overview img[src^="blob:"]').waitFor();
  const id = new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('id')!;
  assert(id);
  await page.reload();
  await main().locator('.draft-overview img[src^="blob:"]').waitFor();
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  await main().locator('a[href*="studio?edit="]').click();
  await visible('jacket.webp');
  await main().locator('.work-options input:not(:disabled)').first().click();
  await button('Save draft').click();
  await page.waitForURL(`**/#/orders?id=${id}`);
  await main().locator('.draft-overview img[src^="blob:"]').waitFor();
  await main().locator('.draft-overview button[aria-expanded="true"]').click();
  await main().locator('.draft-overview img:not([src^="blob:"])').waitFor();
  await main().locator('.draft-overview button[aria-expanded="false"]').click();
  await main().locator('.draft-overview img[src^="blob:"]').waitFor();
  steps.push('home, invalid upload, real IndexedDB photo and draft, custom price and brief, makers, edit, reload, lazy draft photo');

  await button('Connect Phantom').click();
  await visible('No orders found for this wallet.');
  orderDelay = true;
  const beforeReads = rpcCalls.filter((call) => call === 'getProgramAccounts').length;
  const refresh = main().locator('.escrow-panel').getByRole('button', { name: 'Refresh data' });
  await refresh.evaluate((el: HTMLButtonElement) => { el.click(); el.click(); });
  await page.waitForFunction(() => !!document.querySelector('.escrow-panel button.product-secondary:disabled'));
  await page.waitForFunction(() => !document.querySelector('.escrow-panel button.product-secondary:disabled'));
  orderDelay = false;
  assert.equal(rpcCalls.filter((call) => call === 'getProgramAccounts').length - beforeReads, 3);
  throttleOnce = true;
  await refresh.click();
  await page.waitForFunction(() => !document.querySelector('.escrow-panel button.product-secondary:disabled'));
  assert.equal(throttleOnce, false);
  await visible('No orders found for this wallet.');
  offline = true;
  await refresh.click();
  await main().locator('.escrow-panel [role=alert]').waitFor();
  offline = false;
  await refresh.click();
  await main().locator('.escrow-panel [role=alert]').waitFor({ state: 'hidden' });
  steps.push('duplicate refresh coalesced, HTTP 429 retry, RPC offline and recovery');

  const fund = () => button('Fund test payment').click();
  await main().getByLabel('Test amount, SOL', { exact: true }).fill('0');
  await fund();
  await visible('Enter a positive SOL amount');
  await main().getByLabel('Test amount, SOL', { exact: true }).fill('0.001');
  await fund();
  const preview = main().locator('.escrow-form + .escrow-preview, section.escrow-preview[aria-label]');
  await preview.getByText('Redesign brief', { exact: true }).click();
  const en = await preview.locator('pre').textContent();
  await language('kk');
  const kk = await preview.locator('pre').textContent();
  assert.notEqual(en, kk);
  assert(kk?.includes(productText('kk', 'brief')));
  await preview.screenshot({ path: resolve(evidence, 'screenshots', 'checkout-kk-390.jpg'), type: 'jpeg', quality: 65 });
  await language('en');
  rejectSignature = true;
  await button('Continue to signature').click();
  await visible(vaultText('en', 'rejected'));
  assert.equal(await readOrder(rpc, orderAddress(owner, id)), null);
  assert.equal(rpcCalls.filter((call) => broadcastMethods.includes(call)).length, 0);
  rejectSignature = false;
  await fund();
  loseAcknowledgement = true;
  const beforePrompts = prompts;
  await button('Continue to signature').evaluate((el: HTMLButtonElement) => { el.click(); el.click(); });
  await visible('Outcome unknown.');
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent === 'Check status' && !b.disabled));
  await main().locator('.escrow-preview[role=status]').screenshot({ path: resolve(evidence, 'screenshots', 'unknown-en-390.jpg'), type: 'jpeg', quality: 65 });
  assert.equal(prompts - beforePrompts, 1);
  assert.equal(interrupted.length, 1);
  await rpc.confirmTransaction(interrupted[0]!, 'finalized');
  failOrderReadOnce = true;
  await button('Check status').click();
  await visible(vaultText('en', 'finalizedRefresh'));
  await button('Check status').click();
  await visible('Transaction finalized.');
  const address = orderAddress(owner, id);
  assert.equal((await readOrder(rpc, address))?.status, 'funded');
  assert.equal(await rpc.getBalance(address, 'finalized'), escrowRent + 1_000_000);
  assert.equal(rpcCalls.filter((call) => call === 'sendTransaction').length, 1);
  await page.reload();
  await button('Connect Phantom').click();
  await visible('Funded in escrow');
  const beforeMaker = await rpc.getBalance(maker, 'finalized');
  await button('Release to maker').click();
  await button('Continue to signature').click();
  await visible('Released to maker');
  assert.equal((await readOrder(rpc, address))?.status, 'released');
  assert.equal(await rpc.getBalance(address, 'finalized'), escrowRent);
  assert.equal(await rpc.getBalance(maker, 'finalized') - beforeMaker, 1_000_000);
  assert.equal(rpcCalls.filter((call) => call === 'sendTransaction').length, 2);
  steps.push('invalid SOL, localized checkout brief, rejected signature, lost acknowledgement, one broadcast, failed account refresh and recheck, release and exact lamports');

  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase('appcycling-local');
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  }));
  await page.reload();
  await button('Connect Phantom').click();
  await visible('The photo and brief are unavailable on this device.');
  await visible('Released to maker');
  await route('vault');
  await visible('No shares held');
  const vaultForm = main().locator('.vault-form');
  await vaultForm.locator('input').fill('1');
  await vaultForm.getByRole('button', { name: vaultText('en', 'review'), exact: true }).click();
  await button('Continue to signature').click();
  await visible('Status active');
  assert.equal((await readVault(rpc, owner)).vault.shares, 990_000n);
  await vaultForm.locator('select').selectOption('withdraw');
  await vaultForm.locator('input').fill('0.99');
  await vaultForm.getByRole('button', { name: vaultText('en', 'review'), exact: true }).click();
  await button('Continue to signature').click();
  await visible('No shares held');
  assert.equal((await readVault(rpc, owner)).vault.primary, 0n);
  await button('Admin').click();
  await main().getByRole('heading', { name: 'Admin', exact: true }).waitFor();
  await page.evaluate(() => (window as unknown as { auditSwitch: (i: number) => void }).auditSwitch(1));
  await visible(secondary.publicKey.toBase58());
  await button('Admin').waitFor({ state: 'hidden' });
  await route('orders');
  await visible('No orders found for this wallet.');
  await button('Disconnect wallet').click();
  await button('Connect Phantom').waitFor();
  await page.evaluate(() => (window as unknown as { auditSwitch: (i: number) => void }).auditSwitch(0));
  await button('Connect Phantom').click();
  await visible('Released to maker');
  steps.push('on-chain-only recovery, Vault deposits and full redemption, Eco-Patron, Admin auth, change and disconnect wallet');

  await route('explore');
  await main().locator('input[type=search]').fill('zzz-nonexistent-qa');
  await visible(productText('en', 'emptyExplore'));
  await main().locator('input[type=search]').clear();
  await main().locator('.catalog-grid article').first().waitFor();
  steps.push('marketplace filter and empty result');

  const widths = [360, 390, 768, 1024, 1440, 1920];
  const locales: Locale[] = ['ru', 'en', 'kk'];
  const layouts: unknown[] = [];
  const contrast: Record<string, unknown> = {};
  const views = ['home', 'studio', 'explore', 'orders', 'vault', 'admin'] as const;
  for (const locale of locales) {
    await language(locale);
    for (const view of views) {
      await route(view === 'admin' ? 'vault' : view);
      await page.locator(`header nav a[href="#/${view === 'admin' ? 'vault' : view}"][aria-current]`).waitFor();
      if (view === 'admin' || view === 'vault') {
        await button(vaultText(locale, view === 'admin' ? 'admin' : 'overview')).click();
        await main().getByRole('heading', { name: vaultText(locale, view === 'admin' ? 'admin' : 'vaultBalances'), exact: true }).first().waitFor();
      }
      if (view === 'orders') {
        await visible(escrowText(locale, 'released'));
        await main().locator('.escrow-record summary').click();
      }
      for (const width of widths) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(() => document.fonts.ready.then(() => window.scrollTo(0, 0)));
        if (view === 'home') assert.equal(await page.locator('header nav [aria-current]').textContent(), messages[locale].pages.home.label);
        const layout = await page.evaluate(() => {
          const nav = document.querySelector('header nav')!;
          const mark = document.querySelector('.wordmark')!.getBoundingClientRect();
          const menu = nav.getBoundingClientRect();
          const lang = document.querySelector('header select')!.getBoundingClientRect();
          const links = [...nav.querySelectorAll('a')].map((a) => ({ label: a.textContent, width: a.clientWidth, scroll: a.scrollWidth }));
          return { width: innerWidth, scrollWidth: document.documentElement.scrollWidth, mobile: getComputedStyle(nav).position === 'fixed',
            overlaps: innerWidth >= 768 && (mark.right > menu.left || menu.right > lang.left), clippedLinks: links.filter((a) => a.scroll > a.width + 1),
            pageTitle: document.querySelector('main:not([hidden]) h1')?.textContent };
        });
        layouts.push({ view, locale, ...layout });
        if (locale === 'ru' || (locale === 'kk' && view === 'home' && width === 360)) {
          await main().locator('img').evaluateAll((images: HTMLImageElement[]) => images.forEach((image) => { image.loading = 'eager'; }));
          await page.evaluate(() => Promise.all([...document.querySelectorAll('main:not([hidden]) img')].map((node) => (node as HTMLImageElement).decode())));
          const name = locale === 'ru' ? `${view}-${width}` : `${view}-${locale}-${width}`;
          await page.screenshot({ path: resolve(evidence, 'screenshots', `${name}.jpg`), fullPage: true, type: 'jpeg', quality: 65, animations: 'disabled' });
        }
        if (width === 390 && process.env.AXE_SCRIPT) {
          await page.addScriptTag({ path: process.env.AXE_SCRIPT });
          contrast[`${view}/${locale}`] = await page.evaluate(async () => {
            const axe = (window as any).axe;
            const { violations, incomplete } = await axe.run({ runOnly: ['color-contrast'] });
            return { violations: violations.flatMap((v: any) => v.nodes.map((n: any) => ({ target: n.target, detail: n.failureSummary }))),
              manual: incomplete.flatMap((v: any) => v.nodes.map((n: any) => {
                const node = document.querySelector(n.target[0])!;
                const style = getComputedStyle(node);
                return { target: n.target, text: style.color, background: style.backgroundColor };
              })) };
          });
        }
      }
    }
  }
  await page.reload();
  await page.waitForFunction(() => document.documentElement.lang === 'kk');
  const unexpectedErrors = errors.filter((error) => !/429|ERR_INTERNET_DISCONNECTED|ERR_CONNECTION_RESET/.test(error));
  const report = { browser: browser.version(), network: 'Localnet', wallet: 'test Wallet Standard (ephemeral signer outside the browser)', steps,
    consoleErrors: errors, unexpectedErrors, firstLoadImages: firstLoadImages.map((name) => new URL(name).pathname), layouts, contrast,
    funds: { order: address.toBase58(), interruptedSignature: interrupted[0], escrowRent, releasedLamports: 1_000_000,
      vaultPrimaryAfterRedemption: `${(await readVault(rpc)).vault.primary}`, sendCount: rpcCalls.filter((call) => call === 'sendTransaction').length } };
  writeFileSync(resolve(evidence, 'browser.json'), JSON.stringify(report, null, 2) + '\n');
  const visualFailures = layouts.filter((row: any) => row.scrollWidth > row.width + 1 || row.overlaps || row.clippedLinks.length);
  console.log(JSON.stringify({ steps, visualFailures, errors, contrastViolations: Object.values(contrast).flatMap((row: any) => row.violations) }, null, 2));
  assert.deepEqual(visualFailures, []);
  assert.deepEqual(unexpectedErrors, []);
  assert.deepEqual(Object.values(contrast).flatMap((row: any) => row.violations), []);
} catch (error) {
  console.error({ url: page.url(), steps, errors });
  await page.screenshot({ path: '/tmp/appcycling-browser-failure.jpg', fullPage: true }).catch(() => {});
  throw error;
} finally {
  await browser.close();
}
