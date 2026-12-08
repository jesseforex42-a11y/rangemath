import test from "node:test";
import assert from "node:assert/strict";
import { createRangeMathServer } from "../src/server.mjs";
import { CoinGeckoClient } from "../src/coingecko.mjs";

const SOL_MINT = "So11111111111111111111111111111111111111112";
const ORCA_POOL = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";

function makeMockCoinGecko() {
  const nowSec = Math.floor(Date.now() / 1000);
  const candles = Array.from({ length: 48 }, (_, idx) => [
    nowSec - idx * 3600,
    60 + Math.sin(idx / 5) * 2,
    62.5,
    57.5,
    60 + Math.sin((idx + 1) / 5) * 2,
    1_500_000
  ]);

  return new CoinGeckoClient({
    fetchImpl: async (url) => {
      if (url.includes("/ohlcv/hour")) {
        return new Response(
          JSON.stringify({
            data: { attributes: { ohlcv_list: candles } },
            meta: {
              base: { address: SOL_MINT, symbol: "SOL", name: "Wrapped SOL" },
              quote: {
                address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
                symbol: "USDC",
                name: "USD Coin"
              }
            }
          }),
          { status: 200 }
        );
      }
      if (url.includes("/trades")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                attributes: {
                  tx_hash: "tx1",
                  block_timestamp: "2026-12-08T08:00:00Z",
                  kind: "buy",
                  volume_in_usd: "1200.50",
                  price_from_in_usd: "60.1",
                  price_to_in_usd: "1.0",
                  is_anomalous: false
                }
              }
            ]
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              id: `solana_${ORCA_POOL}`,
              attributes: {
                address: ORCA_POOL,
                name: "SOL / USDC",
                pool_created_at: "2023-05-01T00:00:00Z",
                base_token_price_usd: "60.0",
                quote_token_price_usd: "1.0",
                reserve_in_usd: "14308408",
                volume_usd: { h24: "81586693", h6: "20000000", h1: "3500000" },
                transactions: { h24: { buys: 5000, sells: 5200 } },
                price_change_percentage: { h24: "1.5" }
              },
              relationships: {
                base_token: { data: { id: `solana_${SOL_MINT}` } },
                quote_token: { data: { id: "solana_EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" } },
                dex: { data: { id: "orca" } }
              }
            }
          ],
          included: [
            { id: `solana_${SOL_MINT}`, type: "token", attributes: { address: SOL_MINT, symbol: "SOL", name: "Wrapped SOL" } },
            { id: "solana_EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", type: "token", attributes: { address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", name: "USD Coin" } },
            { id: "orca", type: "dex", attributes: { name: "Orca" } }
          ]
        }),
        { status: 200 }
      );
    }
  });
}

async function startEphemeralServer() {
  const server = createRangeMathServer({
    coingecko: makeMockCoinGecko(),
    rpcProber: async () => ({
      mainnet: { ok: true, slot: 310000001, latencyMs: 40 },
      devnet: { ok: true, blockhash: SOL_MINT, lastValidBlockHeight: 999, latencyMs: 42 }
    }),
    poolVerifier: async (addr) => ({
      poolAddress: addr,
      verifiedOnChain: true,
      ownerProgram: "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc",
      dexProgramName: "Orca Whirlpool",
      concentrated: true,
      isClmm: true,
      feeTierPct: 0.04,
      protocolFeeSharePct: 13,
      lpNetFeePct: 0.0348,
      feeTierSource: "onchain-orca-whirlpool"
    }),
    poolsBatchVerifier: async (addrs) =>
      new Map(
        addrs.map((a) => [
          a,
          {
            poolAddress: a,
            verifiedOnChain: true,
            dexProgramName: "Orca Whirlpool",
            isClmm: true,
            feeTierPct: 0.04,
            protocolFeeSharePct: 13,
            lpNetFeePct: 0.0348,
            feeTierSource: "onchain-orca-whirlpool"
          }
        ])
      ),
    memoTxBuilder: async ({ account, memoText }) => ({
      network: "devnet",
      memoProgramId: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
      account,
      memoText,
      txBase64: "AQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=="
    })
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

test("23. GET /health returns AlphaRail Studio status and CORS headers", async () => {
  const { server, baseUrl } = await startEphemeralServer();
  try {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    const json = await res.json();
    assert.equal(json.status, "ok");
    assert.equal(json.studio, "AlphaRail Studio");
    assert.ok(json.attribution.includes("CoinGecko On-Chain API"));
  } finally {
    server.close();
  }
});

test("24. GET /api/token/:mint/pools validates mint and returns cross-DEX pools", async () => {
  const { server, baseUrl } = await startEphemeralServer();
  try {
    const bad = await fetch(`${baseUrl}/api/token/bad-mint/pools`);
    assert.equal(bad.status, 400);

    const ok = await fetch(`${baseUrl}/api/token/${SOL_MINT}/pools`);
    assert.equal(ok.status, 200);
    const json = await ok.json();
    assert.equal(json.poolCount, 1);
    assert.equal(json.pools[0].onChainVerification.dexProgramName, "Orca Whirlpool");
    assert.equal(json.pools[0].feeTierPct, 0.04);
    assert.equal(json.pools[0].protocolFeeSharePct, 13);
    assert.equal(json.pools[0].feeTierSource, "onchain-orca-whirlpool");
  } finally {
    server.close();
  }
});

test("25. GET /api/pool/:pool/backtest returns 4 range presets + CSV audit rows", async () => {
  const { server, baseUrl } = await startEphemeralServer();
  try {
    const res = await fetch(
      `${baseUrl}/api/pool/${ORCA_POOL}/backtest?deposit=10000&rangePct=15`
    );
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.feeTierPct, 0.04);
    assert.equal(json.protocolFeeSharePct, 13);
    assert.equal(json.feeTierSource, "onchain-orca-whirlpool");
    assert.equal(json.poolActiveConcentration, 4);
    assert.equal(json.backtest.series.length, 48);
    assert.equal(json.rangePresets.length, 4);
    assert.equal(json.csvAuditRows.length, 48);
    assert.ok("riskVerdict" in json.backtest.summary);
  } finally {
    server.close();
  }
});

test("26. POST /api/solana/attest-plan validates pubkey and returns Devnet Memo v2 tx", async () => {
  const { server, baseUrl } = await startEphemeralServer();
  try {
    const bad = await fetch(`${baseUrl}/api/solana/attest-plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account: "invalid" })
    });
    assert.equal(bad.status, 400);

    const ok = await fetch(`${baseUrl}/api/solana/attest-plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        account: SOL_MINT,
        pair: "SOL/USDC",
        dex: "Orca",
        pMin: 50,
        pMax: 70,
        totalFeesUsd: 42.5,
        finalIlUsd: -11.2,
        netVsHodlUsd: 31.3
      })
    });
    assert.equal(ok.status, 200);
    const json = await ok.json();
    assert.equal(json.network, "devnet");
    assert.ok(json.memoText.startsWith("RangeMath|SOL/USDC|Orca|RNG:50.0000-70.0000"));
  } finally {
    server.close();
  }
});
