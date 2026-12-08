# RangeMath — Solana CLMM LP Fee-vs-IL Planner & 168h Real-History Backtester

> **Real CLMM LP math — before impermanent loss eats your fees.**  
> Compare competing **Raydium CLMM, Raydium AMM v4, Orca Whirlpool, and Meteora DLMM** pools using **on-chain Solana Mainnet account-byte fee & protocol-cut decoding**, then replay your exact capital and `[P_min, P_max]` range candle-by-candle across **168 real CoinGecko hourly OHLCV candles** to see honest net LP return vs. 50/50 HODL — including negative IL-dominated regimes.

**Long Tail Solana Hackathon — Track 3: Trading & Financial Markets (CoinGecko × Superteam)**

---

## Judge-Ready Live Proof Table

| Deliverable | Live Proof Link / Verification |
|---|---|
| **Live Quant Workstation (GitHub Pages)** | https://jesseforex42-a11y.github.io/rangemath/ |
| **Live Cloud Run API Health (`us-west1`)** | https://rangemath-api-814530091538.us-west1.run.app/health |
| **Live Judge Trace (CoinGecko + Mainnet + Devnet)** | https://rangemath-api-814530091538.us-west1.run.app/api/judge-trace |
| **Live Cross-DEX SOL Pools (On-Chain Fee Bytes)** | https://rangemath-api-814530091538.us-west1.run.app/api/token/So11111111111111111111111111111111111111112/pools |
| **Live 168h Orca SOL/USDC Backtest (`±15%`)** | https://rangemath-api-814530091538.us-west1.run.app/api/pool/Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE/backtest?deposit=10000&rangePct=15 |
| **1080p Narrated Live Walkthrough Video** | **YouTube HD:** https://youtu.be/ldX2n1sIQWY · [`docs/rangemath_demo_1080p.mp4`](docs/rangemath_demo_1080p.mp4) ([Direct Pages Stream](https://jesseforex42-a11y.github.io/rangemath/rangemath_demo_1080p.mp4)) |
| **Automated Test Suite (`node --test`)** | **29 / 29 PASS** (Exact CLMM IL Math, On-Chain DEX Byte Decoders, CoinGecko SWR Cache, SPL Memo v2 & Live RPC Smoke) |

---

## Product Screenshots (Real Live Captures)

### 1. Cross-DEX Pool Comparison Matrix with Live On-Chain Fee Decoding (`1440×900`)
Every pool row verifies the live Solana Mainnet account owner (`653B` Orca Whirlpool, `904B` Meteora DLMM, `1544B` Raydium CLMM, `752B` Raydium AMM v4) and decodes the exact on-chain fee tier + protocol cut (`0.04%` gross → `0.0348%` LP net after `13%` Orca cut; `0.0360%` after `10%` Meteora cut; `0.0352%` after `12%` Raydium cut) rather than guessing `0.30%` defaults.

![RangeMath Cross-DEX Pool Comparison Matrix](docs/screenshots/01_workstation_overview.png)

### 2. Honest 168h Fee-vs-IL Backtester & Interactive Range Charts (`1440×900`)
On real CoinGecko 168-hour `SOL/USDC` candles (`122.4%` annualized vol), RangeMath honestly flags **Orca `±15%`** as **`IL DOMINATED — NEGATIVE VS HODL` (`-$200.98`)** (`+$411.09` net LP fees vs. `-$612.07` concentrated IL, `77h` out-of-range below `Pmin $62.4979`) while revealing that **`Wide ±35%` turns positive (`+$56.69`)** on the exact same candles.

![RangeMath 168h CLMM Backtester and Range Chart](docs/screenshots/02_backtest_charts_presets.png)

### 3. Mobile Precision Workstation (`375×812`)
Zero horizontal overflow (`375 === 375`), clean card stacking, and tabular monospace alignment on mobile.

![RangeMath Mobile Workstation](docs/screenshots/03_mobile_workstation.png)

---

## Why RangeMath Exists (The Track 3 Math Problem)

Most DeFi LP dashboards lure liquidity providers with headline `100%–600% APR` badges calculated from naive `0.30%` fee assumptions while hiding three brutal realities:
1. **Protocol Fee Cuts & Wrong Default Tiers:** Major Solana CLMM pools run at `0.04%` (not `0.30%`), and protocols retain `10%–13%` of gross swap fees before LPs earn a cent.
2. **Peer CLMM Active-Liquidity Dilution:** In a concentrated liquidity pool, other LPs are also concentrated near spot (`~4×` active concentration), so a `±15%` LP does not capture `13.7×` full-range share.
3. **Concentrated Impermanent Loss & Out-of-Range Inventory Shift:** When price breaks below `P_min`, fee accrual drops to `$0` while the LP holds `100%` of the depreciating base asset.

**RangeMath unmasks every single assumption:**
- **Exact Closed-Form CLMM Math ([`backend/src/clmmMath.mjs`](backend/src/clmmMath.mjs)):** Computes exact initial split `(x0, y0)`, active liquidity `L`, exact inventory `(xt, yt)` at every hourly close (including 100% base / 100% quote out-of-range conversion), exact `IL <= 0` invariant matching `2*sqrt(r)/(1+r) - 1` in full-range mode, partial candle overlap `inRangeFraction`, peer dilution (`1×–10×` adjustable), rebalance/gas costs, and breakeven daily Vol/TVL.
- **4-Preset Strategy Comparison:** Evaluates `Tight ±5%`, `Balanced ±15%`, `Wide ±35%`, and `Full Range` side-by-side on the exact same 168 real CoinGecko hourly candles.
- **Excel-Ready Math Audit Trail:** One-click `Export 168h Math Audit CSV` exports all `168` hourly candle rows (`ts, price, inRange, lpInventoryUsd, hodlUsd, cumulativeFeesUsd, ilUsd, netVsHodlUsd`) so any trader, treasury, or judge can verify every cent independently.

---

## System Architecture

```mermaid
flowchart LR
    UI["RangeMath Workstation\n(GitHub Pages — Static HTML/CSS/JS)"] -->|"GET /api/token/:mint/pools\nGET /api/pool/:pool/backtest\nPOST /api/solana/attest-plan"| API["RangeMath Cloud Run API\n(Node 22, us-west1, $0 Always-Free)"]
    API -->|"60s SWR Cache +\n429 Fallback + BiDi Filter"| CG["CoinGecko On-Chain API\n(Pools, 168h OHLCV, Trades, Search)"]
    API -->|"getMultipleAccounts\nRaw Byte Fee Decoder"| SOLM["Solana Mainnet RPC\n(Orca 653B / Meteora 904B /\nRaydium CLMM 1544B + AmmConfig)"]
    API -->|"Closed-Form CLMM Math\n+ 4 Range Presets"| MATH["clmmMath.mjs"]
    API -->|"getLatestBlockhash +\nSPL Memo v2 Base64 Tx"| SOLD["Solana Devnet RPC\n(On-Chain LP Decision Log)"]
```

---

## How CoinGecko API is Used

All CoinGecko On-Chain API calls run through our hardened Node 22 Cloud Run proxy ([`backend/src/coingecko.mjs`](backend/src/coingecko.mjs)) — **zero API keys ever touch the browser**.

- **Endpoints Integrated:**
  - `GET /networks/solana/tokens/{mint}/pools?include=base_token,quote_token,dex` — fetches all competing Solana DEX pools (Orca, Meteora, Raydium) for side-by-side comparison.
  - `GET /networks/solana/pools/{pool}/ohlcv/hour?aggregate=1&limit=168` — supplies **7 full days (168 hourly candles)** of real price & volume history for candle-by-candle LP backtesting.
  - `GET /networks/solana/pools/{pool}/trades` — recent on-chain trade flow sanity check.
  - `GET /search/pools?query={q}&network=solana` & `GET /networks/solana/trending_pools` — instant lookup for any Solana token symbol or mint address.
- **Production Resilience:** Dual-mode (`COINGECKO_API_KEY` Pro or public GeckoTerminal), 60-second SWR cache, graceful HTTP `429` stale fallback + captured real 168h fallback snapshot (explicitly labeled `dataSource: "cached-fallback"` whenever used), Unicode BiDi sanitizer, and live telemetry at [`/api/judge-trace`](https://rangemath-api-814530091538.us-west1.run.app/api/judge-trace).

---

## How Solana is Used

1. **Live Solana Mainnet On-Chain Account-Byte Fee & Protocol-Cut Decoding ([`backend/src/solanaRpc.mjs`](backend/src/solanaRpc.mjs)):**
   - Queries `getMultipleAccounts` (`base64`) on `https://api.mainnet-beta.solana.com` to verify each pool's real program owner and decode raw on-chain binary state:
     - **Orca Whirlpool (`whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc`, `653B`):** `tickSpacing@41`, `feeRate@45 (u16 / 10000)`, `protocolFeeRate@47 (u16 / 100)`.
     - **Meteora DLMM (`LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo`, `904B`):** `baseFactor@8 (u16)`, `protocolShare@32 (u16 / 100)`, `binStep@80 (u16)` → `baseFee = baseFactor * binStep / 1e6`.
     - **Raydium CLMM (`CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK`, `1544B`):** reads `ammConfig` pubkey `@9..41`, fetches `AmmConfig` (`117B`), decodes `protocolFeeRate@43 (u32 / 10000)` and `tradeFeeRate@47 (u32 / 10000)`.
     - **Raydium AMM v4 (`675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8`, `752B`):** identifies classic full-range AMM (`0.25%` fee, `12%` protocol cut, `isClmm = false`).
2. **Solana Devnet On-Chain LP Decision Log (`SPL Memo v2`):**
   - `POST /api/solana/attest-plan` validates the caller's Base58 Solana public key, fetches a fresh blockhash from `https://api.devnet.solana.com`, and builds a zero-dependency Base64 legacy transaction invoking **`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`** (`RangeMath|<pair>|<dex>|RNG:<min>-<max>|FEE:<$>|IL:<$>|NET:<$>`).
   - Supports Phantom/Solflare wallet signing on Devnet AND includes a one-click wallet-free Base64 transaction generator & inspector right in the web UI.

---

## How to Run & Verify Locally

### 1. Run Backend & Full 29-Test Quant Suite (Node 22+)
```bash
cd backend
npm test
PORT=8080 npm start
```

### 2. Verify Live Cloud Run & On-Chain Decoded Endpoints
```bash
# Health + CoinGecko attribution
curl -sS https://rangemath-api-814530091538.us-west1.run.app/health

# Live Mainnet slot + Devnet blockhash + CoinGecko SWR cache telemetry
curl -sS https://rangemath-api-814530091538.us-west1.run.app/api/judge-trace

# Live SOL pools with decoded Orca/Meteora/Raydium on-chain fee bytes
curl -sS https://rangemath-api-814530091538.us-west1.run.app/api/token/So11111111111111111111111111111111111111112/pools

# Real 168h Orca SOL/USDC backtest (deposit=$10,000, range=±15%)
curl -sS "https://rangemath-api-814530091538.us-west1.run.app/api/pool/Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE/backtest?deposit=10000&rangePct=15"
```

### 3. Serve the Workstation Locally
```bash
python3 -m http.server 8792 --directory docs
# Open http://localhost:8792
```

---

## Honest Scope & Residual Limitations

- **Active-Tick Distribution Approximation:** Because historical tick-by-tick liquidity distribution across every LP wallet over the past 168 hours is not exposed by public OHLCV APIs, `RangeMath` models competing CLMM liquidity explicitly via an adjustable `Peer CLMM Dilution` factor (`default 4.0×` for CLMM/DLMM, `1.0×` for full-range AMM v4) and surfaces exact breakeven daily Vol/TVL next to every result.
- **Devnet Decision Log:** On-chain SPL Memo v2 receipts target Solana Devnet so traders and judges can verify and sign LP decision logs for `$0` real SOL.
- **Public Rate Limits:** Without a paid `COINGECKO_API_KEY`, burst clicks can trigger public GeckoTerminal HTTP `429` limits; our 60s SWR cache + captured 168h fallback snapshot keeps simulations responsive and transparently labels `dataSource`.

---

**Built by AlphaRail Studio** · Data powered by [CoinGecko API](https://www.coingecko.com) · MIT License
