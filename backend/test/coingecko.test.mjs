import test from "node:test";
import assert from "node:assert/strict";
import { CoinGeckoClient, parsePoolFeeTier } from "../src/coingecko.mjs";
import { sanitizeLabel } from "../src/sanitize.mjs";

test("13. BiDi spoofing and control chars are stripped from labels", () => {
  const malicious = "SOL\u202EUSDC\u2066\u200F\u0007 / BONK";
  const cleaned = sanitizeLabel(malicious);
  assert.equal(cleaned, "SOLUSDC / BONK");
  assert.ok(!/[\u202A-\u202E\u2066-\u2069\u200E\u200F]/.test(cleaned));
});

test("14. parsePoolFeeTier distinguishes parsed-from-pool vs dex-default", () => {
  const parsed = parsePoolFeeTier("SOL / USDC 0.04%", "orca");
  assert.equal(parsed.feeTierPct, 0.04);
  assert.equal(parsed.feeTierSource, "parsed-from-pool");

  const orcaDef = parsePoolFeeTier("SOL / USDC", "orca");
  assert.equal(orcaDef.feeTierPct, 0.3);
  assert.equal(orcaDef.feeTierSource, "dex-default");

  const meteoraDef = parsePoolFeeTier("SOL / USDC", "meteora");
  assert.equal(meteoraDef.feeTierPct, 0.2);
  assert.equal(meteoraDef.feeTierSource, "dex-default");

  const rayClmmDef = parsePoolFeeTier("SOL / USDC", "raydium-clmm");
  assert.equal(rayClmmDef.feeTierPct, 0.25);
  assert.equal(rayClmmDef.feeTierSource, "dex-default");
});

test("15. CoinGecko SWR cache serves fresh hits without extra upstream calls", async () => {
  let calls = 0;
  const cg = new CoinGeckoClient({
    freshTtlMs: 60_000,
    fetchImpl: async () => {
      calls += 1;
      return new Response(
        JSON.stringify({
          data: [],
          included: []
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
  });

  const first = await cg.getTokenPools("So11111111111111111111111111111111111111112");
  const second = await cg.getTokenPools("So11111111111111111111111111111111111111112");

  assert.equal(first.dataSource, "live");
  assert.equal(second.dataSource, "live-cache");
  assert.equal(calls, 1);
});

test("16. CoinGecko 429 triggers stale-fallback when stale entry exists", async () => {
  let mode = "ok";
  const cg = new CoinGeckoClient({
    freshTtlMs: 1,
    swrWindowMs: 1, // force immediate revalidation attempt
    fetchImpl: async () => {
      if (mode === "ok") {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "solana_Pool1",
                attributes: {
                  address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
                  name: "SOL / USDC",
                  reserve_in_usd: "5000000",
                  volume_usd: { h24: "12000000" },
                  base_token_price_usd: "140"
                },
                relationships: {
                  base_token: { data: { id: "solana_So11111111111111111111111111111111111111112" } },
                  quote_token: { data: { id: "solana_EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" } },
                  dex: { data: { id: "orca" } }
                }
              }
            ],
            included: []
          }),
          { status: 200 }
        );
      }
      return new Response("Too Many Requests", { status: 429 });
    }
  });

  const live = await cg.getTokenPools("So11111111111111111111111111111111111111112");
  assert.equal(live.dataSource, "live");

  await new Promise((r) => setTimeout(r, 15));
  mode = "429";
  const fallback = await cg.getTokenPools("So11111111111111111111111111111111111111112");
  assert.equal(fallback.dataSource, "stale-fallback");
  assert.equal(fallback.pools.length, 1);
});

test("17. Cold cache + upstream 429 falls back to seeded snapshot with dataSource='cached-fallback'", async () => {
  const cg = new CoinGeckoClient({
    fetchImpl: async () => new Response("Rate limit", { status: 429 })
  });
  // Inject deterministic snapshot in case background snapshot capture is still running
  cg.snapshot = {
    capturedAt: "2026-12-08T09:00:00Z",
    tokens: {
      So11111111111111111111111111111111111111112: {
        data: [
          {
            id: "solana_Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
            attributes: {
              address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
              name: "SOL\u202E / USDC",
              reserve_in_usd: "14308408",
              volume_usd: { h24: "81586693" },
              base_token_price_usd: "59.36"
            },
            relationships: {
              base_token: { data: { id: "solana_So11111111111111111111111111111111111111112" } },
              quote_token: { data: { id: "solana_EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" } },
              dex: { data: { id: "orca" } }
            }
          }
        ],
        included: []
      }
    }
  };

  const res = await cg.getTokenPools("So11111111111111111111111111111111111111112");
  assert.equal(res.dataSource, "cached-fallback");
  assert.equal(res.pools[0].name, "SOL / USDC"); // sanitized!
});
