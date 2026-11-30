import { useEffect, useRef, useState } from 'react';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import {
  inspectTransaction, loadPending, pendingKey, prepareTransaction, recoverSignature, type PendingTransaction, type TransactionAmounts,
} from '../blockchain/transaction';
import { programId } from '../blockchain/instructions';
import type { PublicKey } from '@solana/web3.js';
import type { Operation } from '../blockchain/vault-client';
import { verifyCluster, walletCluster } from './WalletProviders';

const busyPhases = ['preparing', 'signing', 'sending'] as const;

export function useVaultTransaction(
  refresh: (slot?: number) => Promise<void>, scopeProgram: PublicKey = programId,
  reconcile?: (pending: PendingTransaction) => Promise<boolean>,
) {
  const { connection } = useConnection();
  const { publicKey, signTransaction } = useWallet();
  const scope = publicKey ? pendingKey(walletCluster, scopeProgram, publicKey) : '';
  const current = useRef(scope);
  current.current = scope;
  const running = useRef(false);
  const [entry, setEntry] = useState<({ phase: string; signature?: string } & TransactionAmounts) | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [locked, setLocked] = useState(false);

  useEffect(() => {
    setEntry(null);
    setLocked(false);
    if (!scope) return;
    function load() {
      try {
        const pending = loadPending(localStorage, scope);
        setLocked(Boolean(pending));
        if (pending) setEntry({ phase: 'pending', signature: pending.signature });
      } catch {
        setLocked(true);
        setEntry({ phase: 'storageBlocked' });
      }
    }
    load();
    window.addEventListener('storage', load);
    return () => window.removeEventListener('storage', load);
  }, [scope]);

  useEffect(() => {
    current.current = scope;
    return () => { current.current = ''; };
  }, [scope]);

  function update(phase: string, signature?: string, amounts: TransactionAmounts = {}) {
    if (current.current === scope) setEntry({ phase, signature, ...amounts });
  }

  async function settle(pending: PendingTransaction) {
    const receipt = await inspectTransaction(connection, pending);
    if ('slot' in receipt) {
      if (current.current === scope) {
        try { await refresh(receipt.slot); }
        catch {
          update('finalizedRefresh', pending.signature, receipt);
          return true;
        }
      }
      const saved = loadPending(localStorage, scope);
      if (saved?.signature === pending.signature) localStorage.removeItem(scope);
      if (current.current === scope) setLocked(!!saved && saved.signature !== pending.signature);
      if (!saved || saved.signature === pending.signature) update(receipt.status, pending.signature, receipt);
      return true;
    }
    if (receipt.status === 'unknown' && current.current === scope) {
      await refresh().catch(() => {});
      if (reconcile && await reconcile(pending) && loadPending(localStorage, scope)?.signature === pending.signature) {
        localStorage.removeItem(scope);
        if (current.current === scope) setLocked(false);
        update('escrowReconciled', pending.signature);
        return true;
      }
    }
    update(receipt.status, pending.signature);
    return false;
  }

  async function check() {
    if (!scope || running.current) return;
    running.current = true;
    setChecking(true);
    try {
      const pending = loadPending(localStorage, scope);
      if (pending) {
        await verifyCluster(connection);
        await settle(pending);
      }
    } catch {
      let signature: string | undefined;
      try { signature = loadPending(localStorage, scope)?.signature; } catch { /* Storage is unavailable. */ }
      update(signature ? 'unknown' : 'storageBlocked', signature);
    } finally {
      running.current = false;
      setChecking(false);
    }
  }

  async function submit(operation: Operation, beforeSign: () => Promise<void>, onSigned?: () => void) {
    if (!scope || running.current) return;
    running.current = true;
    setSubmitting(true);
    let pending: PendingTransaction | undefined;
    try {
      const perform = async () => {
        if (!publicKey || !signTransaction) throw new Error('unsupported');
        if (loadPending(localStorage, scope)) throw new Error('txBusy');
        if (Date.now() - operation.createdAt > 60_000) throw new Error('quoteExpired');
        update('preparing');
        await verifyCluster(connection);
        await beforeSign();
        const { tx, lastValidBlockHeight } = await prepareTransaction(connection, publicKey, operation);
        const message = tx.serializeMessage();
        if (current.current !== scope) throw new Error('walletChanged');
        update('signing');
        const signed = await signTransaction(tx).catch((error: unknown) => {
          const cause = error as { code?: number; message?: string; error?: { code?: number } };
          if (cause?.code === 4001 || cause?.error?.code === 4001 || /reject|denied|declin|cancel/i.test(cause?.message ?? '')) {
            throw new Error('rejected');
          }
          throw new Error('invalidSignature');
        });
        if (current.current !== scope) throw new Error('walletChanged');
        const signature = recoverSignature(message, signed);
        if (loadPending(localStorage, scope)) throw new Error('txBusy');
        const intent: PendingTransaction = {
          signature, lastValidBlockHeight, action: operation.action,
          target: operation.target, expectedTerms: operation.expectedTerms,
        };
        try { onSigned?.(); localStorage.setItem(scope, JSON.stringify(intent)); } catch { throw new Error('storageBlocked'); }
        pending = intent;
        setLocked(true);
        update('sending', signature);
        const submitted = await connection.sendRawTransaction(signed.serialize(), { preflightCommitment: 'confirmed', maxRetries: 2 });
        if (submitted !== signature) throw new Error('invalidSignature');
        for (let attempt = 0; attempt < 8; attempt++) {
          if (await settle(intent)) return;
          await new Promise((resolve) => setTimeout(resolve, 1_200));
        }
      };
      if (navigator.locks) {
        await navigator.locks.request(scope, { ifAvailable: true }, async (lock) => {
          if (!lock) throw new Error('txBusy');
          await perform();
        });
      } else {
        await perform();
      }
    } catch (error) {
      if (pending) {
        update('unknown', pending.signature);
        if (current.current === scope) await refresh().catch(() => {});
      }
      else update(error instanceof Error ? error.message : 'rpcError');
    } finally {
      running.current = false;
      setSubmitting(false);
    }
  }

  return {
    entry, check, checking, submit, locked,
    busy: submitting || checking || busyPhases.some((phase) => phase === entry?.phase),
  };
}
