"use client";
import { TrustwareProvider, TrustwareWidget } from '@trustware/sdk';
import { earnWidgetSetup } from './config';

const setup = earnWidgetSetup(process.env.NEXT_PUBLIC_TRUSTWARE_API_KEY ?? '');

export default function WidgetClient() {
  return (
    <main className="page">
      <section className="shell">
        <p className="eyebrow">EOA wallet · SDK widget</p>
        <h1>Trustware Earn</h1>
        <p>Connect a wallet, then open <strong>Earn</strong> to pick a vault, deposit from any supported token, see your positions and withdraw.</p>
        {/* Without a key, the provider is never mounted and nothing calls Trustware. */}
        {setup.ready
          ? <TrustwareProvider config={setup.config} autoDetect><TrustwareWidget /></TrustwareProvider>
          : <p role="status">{setup.message}</p>}
      </section>
    </main>
  );
}
