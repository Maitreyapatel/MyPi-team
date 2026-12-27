// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
// This browser's pairing key and the memories it trusts, kept in IndexedDB. The private key is
// made unextractable: pages can use it to sign, but nothing can read it out.
import { exportPublicKey, keyId, newKeyPair } from '../../../../vendor/mypi-protocol/src/remote.js';

export interface Trusted {
  link: string;
  computerKey: string;
  label: string;
  at: number;
}
interface Stored {
  pair: CryptoKeyPair;
  key: string;
  id: string;
}
const DB = 'mypi-remote';
function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('keys');
      request.result.createObjectStore('links');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB is not available.'));
  });
}
async function run<T>(
  store: string,
  mode: IDBTransactionMode,
  act: (s: IDBObjectStore) => IDBRequest<T>,
) {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = act(db.transaction(store, mode).objectStore(store));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('IndexedDB failed.'));
    });
  } finally {
    db.close();
  }
}
let cached: Promise<Stored> | undefined;
/** This browser's key pair (made once), its public key and its short id. */
export function browserKey(): Promise<Stored> {
  cached ??= (async () => {
    const found = await run<Stored | undefined>('keys', 'readonly', (s) => s.get('browser'));
    if (found) return found;
    const pair = await newKeyPair(false);
    const key = await exportPublicKey(pair.publicKey);
    const stored = { pair, key, id: await keyId(key) };
    await run('keys', 'readwrite', (s) => s.put(stored, 'browser'));
    return stored;
  })();
  return cached;
}
export const trusted = (link: string) =>
  run<Trusted | undefined>('links', 'readonly', (s) => s.get(link));
export const allTrusted = () => run<Trusted[]>('links', 'readonly', (s) => s.getAll());
export const trust = (entry: Trusted) => run('links', 'readwrite', (s) => s.put(entry, entry.link));
/** Forget this browser's key and every memory it trusted (a new key is made when pairing again). */
export async function forgetBrowser() {
  cached = undefined;
  await run('keys', 'readwrite', (s) => s.clear());
  await run('links', 'readwrite', (s) => s.clear());
}
/** A name for this browser, as the computer lists it: "Chrome on Android". */
export function browserLabel(agent = navigator.userAgent) {
  const browser = /Edg\//.test(agent)
    ? 'Edge'
    : /Firefox\//.test(agent)
      ? 'Firefox'
      : /Chrome\//.test(agent)
        ? 'Chrome'
        : /Safari\//.test(agent)
          ? 'Safari'
          : 'A browser';
  const system = /Android/.test(agent)
    ? 'Android'
    : /iPhone|iPad/.test(agent)
      ? 'iOS'
      : /Mac OS X/.test(agent)
        ? 'macOS'
        : /Windows/.test(agent)
          ? 'Windows'
          : /Linux/.test(agent)
            ? 'Linux'
            : '';
  return system ? `${browser} on ${system}` : browser;
}
