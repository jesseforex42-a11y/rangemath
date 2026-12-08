# RangeMath — Solana CLMM LP Fee-vs-IL Planner & Real-History Backtester

**By AlphaRail Studio**

> *"The numbers must be right and the risk visible. You don't need to show profits."*

RangeMath is a zero-bloat Node 22 ESM quantitative engine and REST API that evaluates Solana Concentrated Liquidity Market Maker (CLMM) LP positions across **Raydium CLMM**, **Orca Whirlpool**, and **Meteora DLMM** using exact closed-form concentrated liquidity math and real 168-hour (7-day) hourly OHLCV candles from the CoinGecko On-Chain API.

## Architecture

- [`backend/src/clmmMath.mjs`](backend/src/clmmMath.mjs): Exact closed-form concentrated liquidity math ($x_0, y_0, L$, concentration multiplier $M$, Impermanent Loss $\le 0$, candle-by-candle boundary overlap, drawdown, realized volatility, breakeven daily Volume/TVL ratio, and 4 range presets `±5%`, `±15%`, `±35%`, `Full Range`).
- [`backend/src/coingecko.mjs`](backend/src/coingecko.mjs): Dual-mode CoinGecko On-Chain API client (`COINGECKO_API_KEY` Pro or public GeckoTerminal) with 60s Stale-While-Revalidate (SWR) cache, 429 stale fallback, real captured `fallback-snapshot.json` (`dataSource: "cached-fallback"`), DEX fee-tier parsing, and Unicode BiDi sanitization.
- [`backend/src/solanaRpc.mjs`](backend/src/solanaRpc.mjs): Live Solana Mainnet `getAccountInfo` / `getMultipleAccounts` DEX program verifier and Solana Devnet **SPL Memo v2** (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`) unsigned Base64 transaction builder.
- [`backend/src/server.mjs`](backend/src/server.mjs): Zero-dependency REST API with CORS, CSV audit rows, and `/api/judge-trace` telemetry.

## Endpoints

- `GET /health`
- `GET /api/judge-trace`
- `GET /api/pairs/featured`
- `GET /api/search?q=<query>`
- `GET /api/token/:mint/pools`
- `GET /api/pool/:pool/backtest?deposit=10000&rangePct=15&feeTierPct=...`
- `POST /api/backtest`
- `POST /api/solana/attest-plan`

## Run Locally & Test

```bash
cd backend
npm test
npm start
```

Market & pool data powered by CoinGecko On-Chain API.
