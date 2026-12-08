/**
 * Hardened CoinGecko On-Chain API Client (Dual-Mode: Pro API Key OR Public GeckoTerminal)
 * AlphaRail Studio — RangeMath
 *
 * Features:
 * - 60s Stale-While-Revalidate (SWR) in-memory cache
 * - Automatic 429 / upstream outage stale fallback
 * - Real captured fallback-snapshot.json when cold & rate-limited (explicitly flagged dataSource: "cached-fallback")
 * - Exact DEX fee-tier parsing + BiDi spoofing sanitization
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sanitizeLabel, toFiniteNumber } from "./sanitize.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SNAPSHOT_PATH = path.resolve(__dirname, "../data/fallback-snapshot.json");

export const FRESH_TTL_MS = 60_000;
export const SWR_WINDOW_MS = 10 * 60_000;
export const UPSTREAM_TIMEOUT_MS = 8_000;

export const FEATURED_SOLANA_TOKENS = [
  {
    symbol: "SOL",
    name: "Wrapped SOL",
    mint: "So11111111111111111111111111111111111111112",
    tier: "major",
    defaultPool: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE"
  },
  {
    symbol: "JUP",
    name: "Jupiter",
    mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    tier: "ecosystem",
    defaultPool: "C1MgLojNLWBKADvu9BHdtgzz1oZX4dZ5zGdGcgvvW8Wz"
  },
  {
    symbol: "BONK",
    name: "Bonk",
    mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
    tier: "volatile-meme",
    defaultPool: "5zpyutJu9ee6jFymDGoK7F6S5Kczqtc9FomP3ueKuyA9"
  },
  {
    symbol: "WIF",
    name: "dogwifhat",
    mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
    tier: "volatile-meme",
    defaultPool: "EP2ib6dYdEeqD8MfE2ezHCxX3kP3K2eLKkirfPm5eyMx"
  },
  {
    symbol: "RAY",
    name: "Raydium",
    mint: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R",
    tier: "ecosystem",
    defaultPool: "2AXXcN6oN9bBT5owwmTH53C7QHUXvhLeu718Kqt8rvY2"
  },
  {
    symbol: "JTO",
    name: "Jito",
    mint: "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL",
    tier: "ecosystem",
    defaultPool: "G2FiE1yn9N9ZJx5e1E2LxxMnHvb1H3hCuHLPfKJ98smA"
  }
];

const DEX_DEFAULT_FEES = {
  "raydium-clmm": { feeTierPct: 0.25, label: "Raydium CLMM" },
  raydium: { feeTierPct: 0.25, label: "Raydium AMM" },
  "raydium-cpmm": { feeTierPct: 0.25, label: "Raydium CPMM" },
  orca: { feeTierPct: 0.3, label: "Orca Whirlpool" },
  meteora: { feeTierPct: 0.2, label: "Meteora DLMM" },
  "meteora-damm-v2": { feeTierPct: 0.25, label: "Meteora DAMM v2" },
  "meteora-pools": { feeTierPct: 0.25, label: "Meteora Pools" },
  pumpswap: { feeTierPct: 0.25, label: "PumpSwap" }
};

/**
 * Parse exact fee tier percentage from pool name or fall back to DEX default.
 * @param {string} poolName
 * @param {string} dexId
 * @returns {{ feeTierPct: number, feeTierSource: "parsed-from-pool" | "dex-default", dexLabel: string }}
 */
export function parsePoolFeeTier(poolName, dexId) {
  const safeName = sanitizeLabel(poolName || "", 120);
  const safeDexId = String(dexId || "").toLowerCase();
  const dexMeta = DEX_DEFAULT_FEES[safeDexId] || {
    feeTierPct: 0.25,
    label: safeDexId || "Solana DEX"
  };

  // Match patterns like "SOL / USDC 0.04%", "(0.05%)", "0.30%", "1%"
  const m = safeName.match(/(?:^|[\s([_-])(\d+(?:\.\d+)?)\s*%/);
  if (m) {
    const parsed = Number(m[1]);
    if (Number.isFinite(parsed) && parsed > 0 && parsed <= 10) {
      return {
        feeTierPct: parsed,
        feeTierSource: "parsed-from-pool",
        dexLabel: dexMeta.label
      };
    }
  }

  return {
    feeTierPct: dexMeta.feeTierPct,
    feeTierSource: "dex-default",
    dexLabel: dexMeta.label
  };
}

function loadSnapshotFile() {
  try {
    if (!fs.existsSync(SNAPSHOT_PATH)) return null;
    const raw = fs.readFileSync(SNAPSHOT_PATH, "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export class CoinGeckoClient {
  constructor({
    apiKey = process.env.COINGECKO_API_KEY || "",
    fetchImpl = globalThis.fetch,
    freshTtlMs = FRESH_TTL_MS,
    swrWindowMs = SWR_WINDOW_MS
  } = {}) {
    this.apiKey = apiKey ? String(apiKey).trim() : "";
    this.fetchImpl = fetchImpl;
    this.freshTtlMs = freshTtlMs;
    this.swrWindowMs = swrWindowMs;
    this.baseUrl = this.apiKey
      ? "https://pro-api.coingecko.com/api/v3/onchain"
      : "https://api.geckoterminal.com/api/v2";
    this.cache = new Map();
    this.inFlight = new Map();
    this.snapshot = loadSnapshotFile();
    this.stats = {
      mode: this.apiKey ? "coingecko-pro" : "coingecko-onchain-public",
      upstreamRequests: 0,
      upstreamSuccesses: 0,
      upstream429s: 0,
      upstreamErrors: 0,
      cacheHitsFresh: 0,
      cacheHitsSwr: 0,
      cacheHitsStaleFallback: 0,
      snapshotFallbacks: 0,
      totalUpstreamLatencyMs: 0,
      lastUpstreamStatus: null,
      lastUpstreamAt: null
    };
  }

  reloadSnapshot() {
    this.snapshot = loadSnapshotFile();
  }

  getTelemetry() {
    return {
      mode: this.stats.mode,
      attribution: "Market & pool data powered by CoinGecko On-Chain API",
      freshTtlSec: Math.round(this.freshTtlMs / 1000),
      swrWindowSec: Math.round(this.swrWindowMs / 1000),
      cacheEntries: this.cache.size,
      snapshotLoaded: Boolean(this.snapshot),
      snapshotCapturedAt: this.snapshot?.capturedAt || null,
      upstreamRequests: this.stats.upstreamRequests,
      upstreamSuccesses: this.stats.upstreamSuccesses,
      upstream429s: this.stats.upstream429s,
      upstreamErrors: this.stats.upstreamErrors,
      cacheHitsFresh: this.stats.cacheHitsFresh,
      cacheHitsSwr: this.stats.cacheHitsSwr,
      cacheHitsStaleFallback: this.stats.cacheHitsStaleFallback,
      snapshotFallbacks: this.stats.snapshotFallbacks,
      avgUpstreamLatencyMs:
        this.stats.upstreamRequests > 0
          ? Math.round(this.stats.totalUpstreamLatencyMs / this.stats.upstreamRequests)
          : null,
      lastUpstreamStatus: this.stats.lastUpstreamStatus,
      lastUpstreamAt: this.stats.lastUpstreamAt
    };
  }

  async _fetchUpstream(endpointPath) {
    const url = `${this.baseUrl}${endpointPath}`;
    const headers = { Accept: "application/json" };
    if (this.apiKey) {
      headers["x-cg-pro-api-key"] = this.apiKey;
    }

    const start = Date.now();
    this.stats.upstreamRequests += 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

    try {
      const res = await this.fetchImpl(url, { headers, signal: controller.signal });
      const latencyMs = Date.now() - start;
      this.stats.totalUpstreamLatencyMs += latencyMs;
      this.stats.lastUpstreamStatus = res.status;
      this.stats.lastUpstreamAt = new Date().toISOString();

      if (res.status === 429) {
        this.stats.upstream429s += 1;
        const err = new Error("Upstream rate limited (HTTP 429)");
        err.statusCode = 429;
        throw err;
      }
      if (!res.ok) {
        this.stats.upstreamErrors += 1;
        const err = new Error(`Upstream HTTP ${res.status}`);
        err.statusCode = res.status;
        throw err;
      }
      const json = await res.json();
      this.stats.upstreamSuccesses += 1;
      return json;
    } catch (err) {
      if (err.statusCode !== 429) {
        this.stats.upstreamErrors += 1;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  _revalidate(cacheKey, endpointPath) {
    if (this.inFlight.has(cacheKey)) {
      return this.inFlight.get(cacheKey);
    }
    const p = this._fetchUpstream(endpointPath)
      .then((payload) => {
        const now = Date.now();
        this.cache.set(cacheKey, {
          payload,
          fetchedAt: now,
          expiresAt: now + this.freshTtlMs
        });
        return payload;
      })
      .finally(() => {
        this.inFlight.delete(cacheKey);
      });
    this.inFlight.set(cacheKey, p);
    return p;
  }

  /**
   * SWR fetch with 60s fresh cache, background revalidation, 429 stale fallback, and seeded snapshot fallback.
   */
  async fetchWithSwr(endpointPath, snapshotSelector) {
    const cacheKey = endpointPath;
    const now = Date.now();
    const entry = this.cache.get(cacheKey);

    if (entry && now < entry.expiresAt) {
      this.stats.cacheHitsFresh += 1;
      return {
        payload: entry.payload,
        dataSource: "live-cache",
        cacheAgeSec: Math.round((now - entry.fetchedAt) / 1000)
      };
    }

    if (entry && now - entry.fetchedAt < this.swrWindowMs) {
      this.stats.cacheHitsSwr += 1;
      // Trigger non-blocking SWR background refresh; swallow errors since stale data is still valid
      this._revalidate(cacheKey, endpointPath).catch(() => {});
      return {
        payload: entry.payload,
        dataSource: "swr-stale-revalidating",
        cacheAgeSec: Math.round((now - entry.fetchedAt) / 1000)
      };
    }

    try {
      const payload = await this._revalidate(cacheKey, endpointPath);
      return { payload, dataSource: "live", cacheAgeSec: 0 };
    } catch (err) {
      if (entry) {
        this.stats.cacheHitsStaleFallback += 1;
        return {
          payload: entry.payload,
          dataSource: "stale-fallback",
          cacheAgeSec: Math.round((now - entry.fetchedAt) / 1000),
          upstreamError: err.message
        };
      }
      const snap = snapshotSelector ? snapshotSelector(this.snapshot) : null;
      if (snap) {
        this.stats.snapshotFallbacks += 1;
        return {
          payload: snap,
          dataSource: "cached-fallback",
          snapshotCapturedAt: this.snapshot?.capturedAt || null,
          upstreamError: err.message
        };
      }
      throw err;
    }
  }

  _normalizePoolList(rawJson, requestedMint = null) {
    const data = Array.isArray(rawJson?.data) ? rawJson.data : [];
    const included = Array.isArray(rawJson?.included) ? rawJson.included : [];

    const tokenMap = new Map();
    const dexMap = new Map();
    for (const item of included) {
      if (item.type === "token") tokenMap.set(item.id, item.attributes || {});
      if (item.type === "dex") dexMap.set(item.id, item.attributes || {});
    }

    const normalized = data.map((pool) => {
      const attr = pool.attributes || {};
      const rel = pool.relationships || {};
      const dexId = rel.dex?.data?.id || "";
      const baseId = rel.base_token?.data?.id || "";
      const quoteId = rel.quote_token?.data?.id || "";
      const baseMeta = tokenMap.get(baseId) || {};
      const quoteMeta = tokenMap.get(quoteId) || {};
      const dexAttr = dexMap.get(dexId) || {};

      const rawName = attr.name || `${baseMeta.symbol || "BASE"} / ${quoteMeta.symbol || "QUOTE"}`;
      const name = sanitizeLabel(rawName, 100);
      const { feeTierPct, feeTierSource, dexLabel } = parsePoolFeeTier(rawName, dexId);

      const tvlUsd = toFiniteNumber(attr.reserve_in_usd, 0, { min: 0 });
      const volume24hUsd = toFiniteNumber(attr.volume_usd?.h24, 0, { min: 0 });
      const volume6hUsd = toFiniteNumber(attr.volume_usd?.h6, 0, { min: 0 });
      const volume1hUsd = toFiniteNumber(attr.volume_usd?.h1, 0, { min: 0 });
      const tx24h =
        toFiniteNumber(attr.transactions?.h24?.buys, 0, { min: 0 }) +
        toFiniteNumber(attr.transactions?.h24?.sells, 0, { min: 0 });

      const volToTvlRatio24h = tvlUsd > 0 ? volume24hUsd / tvlUsd : 0;
      const estimatedFeeApr24hPct = tvlUsd > 0 ? (volume24hUsd * (feeTierPct / 100) * 365 / tvlUsd) * 100 : 0;

      const baseAddress = baseMeta.address || baseId.replace(/^solana_/, "");
      const quoteAddress = quoteMeta.address || quoteId.replace(/^solana_/, "");
      const isRequestedBase = requestedMint ? baseAddress === requestedMint : true;

      // Anomaly detection: flag suspicious pools with giant inflated reserves + low tx count
      const suspiciousReserveFlag =
        (tvlUsd > 50_000_000 && tx24h < 500) || (tvlUsd > 50_000_000 && volToTvlRatio24h < 0.01);

      return {
        poolAddress: sanitizeLabel(attr.address || pool.id?.replace(/^solana_/, ""), 64),
        name,
        dexId: sanitizeLabel(dexId, 48),
        dexName: sanitizeLabel(dexAttr.name || dexLabel, 64),
        feeTierPct,
        feeTierSource,
        poolCreatedAt: attr.pool_created_at || null,
        baseToken: {
          address: sanitizeLabel(baseAddress, 64),
          symbol: sanitizeLabel(baseMeta.symbol || name.split("/")[0], 24),
          name: sanitizeLabel(baseMeta.name || "", 64),
          priceUsd: toFiniteNumber(attr.base_token_price_usd, 0, { min: 0 })
        },
        quoteToken: {
          address: sanitizeLabel(quoteAddress, 64),
          symbol: sanitizeLabel(quoteMeta.symbol || name.split("/")[1], 24),
          name: sanitizeLabel(quoteMeta.name || "", 64),
          priceUsd: toFiniteNumber(attr.quote_token_price_usd, 0, { min: 0 })
        },
        isRequestedBase,
        tvlUsd: Math.round(tvlUsd * 100) / 100,
        volume24hUsd: Math.round(volume24hUsd * 100) / 100,
        volume6hUsd: Math.round(volume6hUsd * 100) / 100,
        volume1hUsd: Math.round(volume1hUsd * 100) / 100,
        tx24h,
        priceChange24hPct: toFiniteNumber(attr.price_change_percentage?.h24, 0),
        volToTvlRatio24h: Number(volToTvlRatio24h.toFixed(4)),
        estimatedFeeApr24hPct: Number(estimatedFeeApr24hPct.toFixed(2)),
        suspiciousReserveFlag
      };
    });

    // Rank genuine high-volume active pools where requested token is base (and non-suspicious) first
    normalized.sort((a, b) => {
      if (a.suspiciousReserveFlag !== b.suspiciousReserveFlag) {
        return a.suspiciousReserveFlag ? 1 : -1;
      }
      if (requestedMint && a.isRequestedBase !== b.isRequestedBase) {
        return a.isRequestedBase ? -1 : 1;
      }
      return b.volume24hUsd - a.volume24hUsd;
    });

    return normalized;
  }

  async getTokenPools(mint) {
    const cleanMint = sanitizeLabel(mint, 64);
    const endpoint = `/networks/solana/tokens/${encodeURIComponent(cleanMint)}/pools?include=base_token,quote_token,dex&page=1`;
    const res = await this.fetchWithSwr(endpoint, (snap) => snap?.tokens?.[cleanMint] || null);
    return {
      mint: cleanMint,
      dataSource: res.dataSource,
      snapshotCapturedAt: res.snapshotCapturedAt || null,
      cacheAgeSec: res.cacheAgeSec ?? null,
      upstreamError: res.upstreamError || null,
      pools: this._normalizePoolList(res.payload, cleanMint)
    };
  }

  async getPoolDetails(poolAddress) {
    const cleanPool = sanitizeLabel(poolAddress, 64);
    const endpoint = `/networks/solana/pools/${encodeURIComponent(cleanPool)}?include=base_token,quote_token,dex`;
    const res = await this.fetchWithSwr(endpoint, (snap) => {
      if (!snap?.tokens) return null;
      for (const tokenResp of Object.values(snap.tokens)) {
        const hit = (tokenResp.data || []).find(
          (p) => p.attributes?.address === cleanPool
        );
        if (hit) {
          return { data: [hit], included: tokenResp.included || [] };
        }
      }
      return null;
    });
    const list = this._normalizePoolList(
      Array.isArray(res.payload?.data)
        ? res.payload
        : res.payload?.data
          ? { data: [res.payload.data], included: res.payload.included || [] }
          : { data: [] },
      null
    );
    return {
      pool: list[0] || null,
      dataSource: res.dataSource,
      snapshotCapturedAt: res.snapshotCapturedAt || null,
      cacheAgeSec: res.cacheAgeSec ?? null,
      upstreamError: res.upstreamError || null
    };
  }

  async getPoolOhlcv168h(poolAddress, { token = "base" } = {}) {
    const cleanPool = sanitizeLabel(poolAddress, 64);
    const tokenSide = token === "quote" ? "quote" : "base";
    const endpoint = `/networks/solana/pools/${encodeURIComponent(cleanPool)}/ohlcv/hour?aggregate=1&limit=168&token=${tokenSide}`;
    const res = await this.fetchWithSwr(
      endpoint,
      (snap) => snap?.ohlcvByPool?.[cleanPool] || null
    );
    const rawList = res.payload?.data?.attributes?.ohlcv_list || [];
    // Sort ascending chronologically [ts, open, high, low, close, volume]
    const candles = rawList
      .map((row) => [
        Number(row[0]),
        Number(row[1]),
        Number(row[2]),
        Number(row[3]),
        Number(row[4]),
        Number(row[5] || 0)
      ])
      .filter((row) => Number.isFinite(row[0]) && Number.isFinite(row[4]) && row[4] > 0)
      .sort((a, b) => a[0] - b[0]);

    const meta = res.payload?.meta || {};
    return {
      poolAddress: cleanPool,
      dataSource: res.dataSource,
      snapshotCapturedAt: res.snapshotCapturedAt || null,
      cacheAgeSec: res.cacheAgeSec ?? null,
      upstreamError: res.upstreamError || null,
      base: meta.base
        ? {
            address: sanitizeLabel(meta.base.address, 64),
            symbol: sanitizeLabel(meta.base.symbol, 24),
            name: sanitizeLabel(meta.base.name, 64)
          }
        : null,
      quote: meta.quote
        ? {
            address: sanitizeLabel(meta.quote.address, 64),
            symbol: sanitizeLabel(meta.quote.symbol, 24),
            name: sanitizeLabel(meta.quote.name, 64)
          }
        : null,
      candles
    };
  }

  async getPoolTrades(poolAddress) {
    const cleanPool = sanitizeLabel(poolAddress, 64);
    const endpoint = `/networks/solana/pools/${encodeURIComponent(cleanPool)}/trades`;
    const res = await this.fetchWithSwr(
      endpoint,
      (snap) => snap?.tradesByPool?.[cleanPool] || { data: [] }
    );
    const rows = Array.isArray(res.payload?.data) ? res.payload.data : [];
    const trades = rows.slice(0, 50).map((t) => {
      const a = t.attributes || {};
      return {
        txHash: sanitizeLabel(a.tx_hash, 96),
        timestamp: a.block_timestamp || null,
        kind: sanitizeLabel(a.kind, 16),
        volumeUsd: Math.round(toFiniteNumber(a.volume_in_usd, 0, { min: 0 }) * 100) / 100,
        priceFromUsd: toFiniteNumber(a.price_from_in_usd, 0, { min: 0 }),
        priceToUsd: toFiniteNumber(a.price_to_in_usd, 0, { min: 0 }),
        isAnomalous: Boolean(a.is_anomalous)
      };
    });

    const totalRecentVolumeUsd = trades.reduce((acc, t) => acc + t.volumeUsd, 0);
    const avgTradeSizeUsd = trades.length > 0 ? totalRecentVolumeUsd / trades.length : 0;

    return {
      poolAddress: cleanPool,
      dataSource: res.dataSource,
      tradeCount: trades.length,
      avgTradeSizeUsd: Math.round(avgTradeSizeUsd * 100) / 100,
      trades
    };
  }

  async searchPools(query) {
    const cleanQuery = sanitizeLabel(query, 80);
    if (!cleanQuery) {
      return { query: "", dataSource: "none", pools: [] };
    }
    const endpoint = `/search/pools?query=${encodeURIComponent(cleanQuery)}&network=solana&include=base_token,quote_token,dex`;
    const res = await this.fetchWithSwr(endpoint, (snap) => {
      if (!snap?.tokens) return null;
      const qLower = cleanQuery.toLowerCase();
      const matched = [];
      const included = [];
      for (const tokenResp of Object.values(snap.tokens)) {
        for (const p of tokenResp.data || []) {
          const nm = (p.attributes?.name || "").toLowerCase();
          const addr = (p.attributes?.address || "").toLowerCase();
          if (nm.includes(qLower) || addr.includes(qLower)) {
            matched.push(p);
          }
        }
        if (Array.isArray(tokenResp.included)) included.push(...tokenResp.included);
      }
      return matched.length ? { data: matched, included } : null;
    });
    return {
      query: cleanQuery,
      dataSource: res.dataSource,
      snapshotCapturedAt: res.snapshotCapturedAt || null,
      cacheAgeSec: res.cacheAgeSec ?? null,
      pools: this._normalizePoolList(res.payload)
    };
  }

  async getTrendingPools() {
    const endpoint = "/networks/solana/trending_pools?include=base_token,quote_token,dex";
    const res = await this.fetchWithSwr(endpoint, (snap) => snap?.trendingPools || null);
    return {
      dataSource: res.dataSource,
      snapshotCapturedAt: res.snapshotCapturedAt || null,
      cacheAgeSec: res.cacheAgeSec ?? null,
      pools: this._normalizePoolList(res.payload)
    };
  }
}
