"use client";
import dynamic from 'next/dynamic';

const Client = dynamic(() => import('./client'), { ssr: false, loading: () => <main className="page">Loading example…</main> });

export default function Page() {
  return <Client />;
}
