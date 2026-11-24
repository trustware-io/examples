"use client";
import { Trustware } from '@trustware/sdk';
import { EarnApp, type Provider } from './earn-app';
import { receiptWaiter } from './earn';

const apiKey = process.env.NEXT_PUBLIC_TRUSTWARE_API_KEY ?? '';

export default function Client() {
  // Without a key, nothing calls Trustware.
  if (!apiKey.trim()) {
    return <main className="page"><section className="panel"><p role="status">Set NEXT_PUBLIC_TRUSTWARE_API_KEY in .env.local to a browser-safe Trustware key, then restart.</p></section></main>;
  }
  const provider = (window as Window & { ethereum?: Provider }).ethereum ?? null;
  return (
    <EarnApp
      sdk={Trustware}
      provider={provider}
      start={async (wallet) => {
        // Validates the key with Trustware. Swap mode: each deposit names its own vault, so there is no fixed destination.
        await Trustware.init({ apiKey, mode: 'swap', autoDetectProvider: false });
        Trustware.useWallet(wallet);
      }}
      confirmTx={provider ? receiptWaiter(provider) : async () => { throw Error('No wallet to confirm with.'); }}
    />
  );
}
