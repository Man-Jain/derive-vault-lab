import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Derive Vault Lab — Covered Call & Structured Product Viability Backtester",
  description:
    "Real-data backtesting workbench for Web3 covered calls, sUSDe collateral-stacked puts, and Dual Investment vaults using Derive v3 and DefiLlama Yields.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-[#090b10] text-slate-100 antialiased">
        {children}
      </body>
    </html>
  );
}
