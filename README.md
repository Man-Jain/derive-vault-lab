# Derive Vault Viability Lab

**Live App:** [https://derive-vault-lab.vercel.app](https://derive-vault-lab.vercel.app)

Interactive real-data backtesting workbench for evaluating Web3 structured options vaults — **Covered Calls**, **sUSDe / T-Bill Collateral-Stacked Cash-Secured Puts**, **Dual Investment / Wheel**, and **Protected Collars** — powered by **Derive v3**, **DefiLlama Yields**, and **US Treasury Fiscal Data**.

## Run Locally

```bash
pnpm install
pnpm dev
```

Open `http://localhost:3000`.

## Run Tests & Production Build

```bash
pnpm test
pnpm build
```

## Data Sources (100% Public, No API Key / No KYC)

- **Derive v3 API (`https://api.derive.xyz/v3`)**: Historical executed option trades, expiry settlement prices, spot index candles, USDC Risk Universe borrow/supply APY history, and live tickers/spreads/OI.
- **DefiLlama Yields (`https://yields.llama.fi`)**: Daily historical APY & TVL for `sUSDe`, `sUSDS`, Aave V3 USDC, and 20+ liquid stablecoin pools.
- **Multi-Year Extensions**: Deribit DVOL (2Y daily implied volatility for BTC/ETH) and Yahoo Finance daily spot candles for multi-year RWA equity (`NVDA`, `US100`, `US500`, `TSLA`) stress testing.

All fetched datasets are cached locally in `.data-cache/` so parameter adjustments and 25-cell Tenor × Delta sweeps run instantaneously in the browser.
