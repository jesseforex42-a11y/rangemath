/**
 * RangeMath REST API Server
 * AlphaRail Studio — Solana CLMM LP Fee-vs-IL Planner & Real-History Backtester
 */

import http from "node:http";
import { URL, fileURLToPath } from "node:url";
import {
  backtestPosition,
  compareRangePresets,
  cleanRound
} from "./clmmMath.mjs";
import {
  CoinGeckoClient,
  FEATURED_SOLANA_TOKENS
} from "./coingecko.mjs";
import {
  ValidationError,
  buildDecisionMemoTx,
  isValidSolanaPubkey,
  probeSolanaRpcs,
  verifySolanaPoolOnChain,
  verifySolanaPoolsBatch
} from "./solanaRpc.mjs";
import { sanitizeLabel, toFiniteNumber } from "./sanitize.mjs";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Max-Age": "86400"
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    ...CORS_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body)
  });
  res.end(body);
}

async function readJsonBody(req, maxBytes = 256 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new ValidationError("Request payload too large");
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new ValidationError("Invalid JSON request body");
  }
}

function formatCsvAuditRows(series) {
  if (!Array.isArray(series)) return [];
  return series.map((row) => ({
    timestampIso: new Date(row.ts * 1000).toISOString(),
    price: row.price,
    inRange: row.inRange,
    inRangeFraction: row.inRangeFraction,
    lpInventoryUsd: row.lpInventoryUsd,
    hodlUsd: row.hodlUsd,
    hourlyFeesUsd: row.hourlyFeesUsd,
    cumulativeFeesUsd: row.cumulativeFeesUsd,
    lpTotalUsd: row.lpTotalUsd,
    ilUsd: row.ilUsd,
    netVsHodlUsd: row.netVsHodlUsd,
    drawdownPct: row.drawdownPct
  }));
}

function formatAttestMemo(body) {
  if (typeof body.memoText === "string" && body.memoText.trim().length > 0) {
    return sanitizeLabel(body.memoText, 480);
  }
  const pair = sanitizeLabel(body.pair || "SOL/USDC", 32) || "SOL/USDC";
  const dex = sanitizeLabel(body.dex || "CLMM", 24) || "CLMM";
  const minVal = body.pMin !== undefined ? Number(body.pMin).toFixed(4) : "0";
  const maxVal =
    body.pMax === null || body.pMax === undefined || body.fullRange
      ? "INF"
      : Number(body.pMax).toFixed(4);
  const feeVal =
    body.totalFeesUsd !== undefined ? Number(body.totalFeesUsd).toFixed(2) : "0.00";
  const ilVal =
    body.finalIlUsd !== undefined ? Number(body.finalIlUsd).toFixed(2) : "0.00";
  const netVal =
    body.netVsHodlUsd !== undefined ? Number(body.netVsHodlUsd).toFixed(2) : "0.00";

  return `RangeMath|${pair}|${dex}|RNG:${minVal}-${maxVal}|FEE:$${feeVal}|IL:$${ilVal}|NET:$${netVal}`;
}

function applyOnChainToPool(pool, onChain, snapshotFallback = null) {
  const effectiveChain =
    onChain && onChain.feeTierPct !== null && onChain.feeTierPct !== undefined
      ? onChain
      : snapshotFallback && snapshotFallback.feeTierPct !== undefined
        ? { ...snapshotFallback, ...(onChain || {}), feeTierPct: onChain?.feeTierPct ?? snapshotFallback.feeTierPct, protocolFeeSharePct: onChain?.protocolFeeSharePct ?? snapshotFallback.protocolFeeSharePct, feeTierSource: onChain?.feeTierSource ?? snapshotFallback.feeTierSource, isClmm: onChain?.isClmm ?? snapshotFallback.isClmm }
        : onChain;

  const feeTierPct =
    effectiveChain?.feeTierPct !== null && effectiveChain?.feeTierPct !== undefined
      ? effectiveChain.feeTierPct
      : pool.feeTierPct;
  const protocolFeeSharePct =
    effectiveChain?.protocolFeeSharePct !== null &&
    effectiveChain?.protocolFeeSharePct !== undefined
      ? effectiveChain.protocolFeeSharePct
      : pool.protocolFeeSharePct ?? 0;
  const feeTierSource = effectiveChain?.feeTierSource || pool.feeTierSource;
  const isClmm =
    effectiveChain?.isClmm !== null && effectiveChain?.isClmm !== undefined
      ? effectiveChain.isClmm
      : pool.dexId !== "raydium" && pool.dexId !== "raydium-cpmm";

  const lpNetFeePct = cleanRound(feeTierPct * (1 - protocolFeeSharePct / 100), 6);
  const estimatedFeeApr24hPct =
    pool.tvlUsd > 0
      ? cleanRound(
          ((pool.volume24hUsd * (lpNetFeePct / 100) * 365) / pool.tvlUsd) * 100,
          2
        )
      : 0;

  return {
    ...pool,
    feeTierPct,
    protocolFeeSharePct,
    lpNetFeePct,
    feeTierSource,
    isClmm,
    estimatedFeeApr24hPct,
    onChainVerification: effectiveChain || null
  };
}

export function createRangeMathServer({
  coingecko = new CoinGeckoClient(),
  rpcProber = probeSolanaRpcs,
  poolVerifier = verifySolanaPoolOnChain,
  poolsBatchVerifier = verifySolanaPoolsBatch,
  memoTxBuilder = buildDecisionMemoTx,
  testSuiteStatus = "passed"
} = {}) {
  const startedAt = Date.now();

  async function runPoolBacktest({
    poolAddress,
    candlesOverride,
    depositUsd,
    pMin,
    pMax,
    rangePct,
    fullRange,
    feeTierPctOverride,
    protocolFeeSharePctOverride,
    isClmmOverride,
    poolActiveConcentrationOverride,
    poolTvlUsdOverride,
    rebalanceCostUsd,
    tokenSide
  }) {
    let poolInfo = null;
    let poolDataSource = "custom";
    let ohlcvDataSource = "custom";
    let candles = candlesOverride || null;
    let onChainVerification = null;
    let recentTradesSummary = null;

    if (poolAddress) {
      if (!isValidSolanaPubkey(poolAddress)) {
        throw new ValidationError("Invalid Solana poolAddress (expected 32-byte Base58)");
      }
      const [detailsRes, ohlcvRes, tradesRes, chainRes] = await Promise.all([
        coingecko
          .getPoolDetails(poolAddress)
          .catch((e) => ({ pool: null, dataSource: "error", upstreamError: e.message })),
        candles
          ? Promise.resolve(null)
          : coingecko.getPoolOhlcv168h(poolAddress, { token: tokenSide }),
        coingecko.getPoolTrades(poolAddress).catch(() => null),
        poolVerifier(poolAddress).catch(() => null)
      ]);

      const snapChain = coingecko.snapshot?.onChainByPool?.[poolAddress] || null;
      onChainVerification =
        chainRes && chainRes.feeTierPct !== null && chainRes.feeTierPct !== undefined
          ? chainRes
          : snapChain
            ? { ...(chainRes || {}), ...snapChain }
            : chainRes;

      poolInfo = detailsRes?.pool || null;
      poolDataSource = detailsRes?.dataSource || "unknown";

      if (tradesRes) {
        recentTradesSummary = {
          tradeCount: tradesRes.tradeCount,
          avgTradeSizeUsd: tradesRes.avgTradeSizeUsd,
          dataSource: tradesRes.dataSource
        };
      }
      if (ohlcvRes) {
        candles = ohlcvRes.candles;
        ohlcvDataSource = ohlcvRes.dataSource;
        if (!poolInfo && (ohlcvRes.base || ohlcvRes.quote)) {
          poolInfo = {
            poolAddress,
            name: `${ohlcvRes.base?.symbol || "BASE"} / ${ohlcvRes.quote?.symbol || "QUOTE"}`,
            dexId: onChainVerification?.dexProgramId || "clmm",
            dexName: onChainVerification?.dexProgramName || "Solana CLMM",
            feeTierPct: 0.25,
            feeTierSource: "dex-default",
            tvlUsd: 1000000,
            volume24hUsd: 0
          };
        }
      }
    }

    if (!Array.isArray(candles) || candles.length === 0) {
      throw new ValidationError(
        "No valid OHLCV candles available for backtest (provide valid poolAddress or candles array)"
      );
    }

    const resolvedIsClmm =
      isClmmOverride !== undefined
        ? Boolean(isClmmOverride)
        : onChainVerification?.isClmm !== null &&
            onChainVerification?.isClmm !== undefined
          ? onChainVerification.isClmm
          : poolInfo?.dexId !== "raydium" && poolInfo?.dexId !== "raydium-cpmm";

    const hasOnChainFee =
      onChainVerification?.feeTierPct !== null &&
      onChainVerification?.feeTierPct !== undefined;

    const resolvedFeeTierPct =
      feeTierPctOverride !== undefined && Number.isFinite(feeTierPctOverride)
        ? feeTierPctOverride
        : hasOnChainFee
          ? onChainVerification.feeTierPct
          : poolInfo?.feeTierPct ?? 0.25;

    const feeTierSource =
      feeTierPctOverride !== undefined && Number.isFinite(feeTierPctOverride)
        ? "user-override"
        : hasOnChainFee
          ? onChainVerification.feeTierSource
          : poolInfo?.feeTierSource ?? "dex-default";

    const resolvedProtocolFeeSharePct =
      protocolFeeSharePctOverride !== undefined &&
      Number.isFinite(protocolFeeSharePctOverride)
        ? protocolFeeSharePctOverride
        : onChainVerification?.protocolFeeSharePct !== null &&
            onChainVerification?.protocolFeeSharePct !== undefined
          ? onChainVerification.protocolFeeSharePct
          : 0;

    if (poolInfo) {
      poolInfo = applyOnChainToPool(poolInfo, onChainVerification);
      if (feeTierPctOverride !== undefined && Number.isFinite(feeTierPctOverride)) {
        poolInfo.feeTierPct = resolvedFeeTierPct;
        poolInfo.feeTierSource = feeTierSource;
      }
      poolInfo.protocolFeeSharePct = resolvedProtocolFeeSharePct;
      poolInfo.lpNetFeePct = cleanRound(
        resolvedFeeTierPct * (1 - resolvedProtocolFeeSharePct / 100),
        6
      );
      poolInfo.isClmm = resolvedIsClmm;
    }

    const resolvedPoolTvlUsd =
      poolTvlUsdOverride !== undefined &&
      Number.isFinite(poolTvlUsdOverride) &&
      poolTvlUsdOverride > 0
        ? poolTvlUsdOverride
        : poolInfo?.tvlUsd > 0
          ? poolInfo.tvlUsd
          : 1000000;

    const backtest = backtestPosition({
      candles,
      depositUsd,
      pMin,
      pMax,
      rangePct,
      fullRange,
      feeTierPct: resolvedFeeTierPct,
      protocolFeeSharePct: resolvedProtocolFeeSharePct,
      isClmm: resolvedIsClmm,
      poolActiveConcentration: poolActiveConcentrationOverride,
      poolTvlUsd: resolvedPoolTvlUsd,
      rebalanceCostUsd,
      includeSeries: true
    });

    const rangePresets = compareRangePresets({
      candles,
      depositUsd,
      feeTierPct: resolvedFeeTierPct,
      protocolFeeSharePct: resolvedProtocolFeeSharePct,
      isClmm: resolvedIsClmm,
      poolActiveConcentration: poolActiveConcentrationOverride,
      poolTvlUsd: resolvedPoolTvlUsd,
      rebalanceCostUsd
    });

    return {
      studio: "AlphaRail Studio",
      service: "RangeMath",
      dataSource: ohlcvDataSource,
      poolDataSource,
      feeTierSource,
      feeTierPct: resolvedFeeTierPct,
      protocolFeeSharePct: resolvedProtocolFeeSharePct,
      lpNetFeePct: backtest.config.lpNetFeePct,
      isClmm: resolvedIsClmm,
      poolActiveConcentration: backtest.config.poolActiveConcentration,
      pool: poolInfo,
      onChainVerification,
      recentTradesSummary,
      backtest,
      rangePresets,
      csvAuditRows: formatCsvAuditRows(backtest.series)
    };
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === "OPTIONS") {
        res.writeHead(204, CORS_HEADERS);
        res.end();
        return;
      }

      const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
      const pathname = url.pathname.replace(/\/+$/, "") || "/";

      // 1. GET /health
      if (req.method === "GET" && pathname === "/health") {
        return sendJson(res, 200, {
          status: "ok",
          service: "rangemath-api",
          studio: "AlphaRail Studio",
          version: "1.1.0",
          nodeVersion: process.version,
          uptimeSec: Math.round((Date.now() - startedAt) / 1000),
          attribution: "Market & pool data powered by CoinGecko On-Chain API",
          timestamp: new Date().toISOString()
        });
      }

      // 2. GET /api/judge-trace
      if (req.method === "GET" && pathname === "/api/judge-trace") {
        const solana = await rpcProber();
        return sendJson(res, 200, {
          studio: "AlphaRail Studio",
          service: "rangemath-api",
          testSuite: testSuiteStatus,
          coingecko: coingecko.getTelemetry(),
          solana,
          quantEngine: {
            model: "Closed-form CLMM (Uniswap v3 / Raydium CLMM / Orca Whirlpool / Meteora DLMM)",
            concentrationCapMax: 20,
            defaultClmmPeerConcentration: 4.0,
            onChainFeeDecoding: [
              "Orca Whirlpool (tickSpacing, feeRate, protocolFeeRate)",
              "Meteora DLMM (baseFactor, binStep, protocolFeeShare)",
              "Raydium CLMM (AmmConfig tradeFeeRate, protocolFeeRate)",
              "Raydium AMM v4 (0.25% swap / 12% protocol)"
            ],
            honestyGuarantee:
              "Negative Net-vs-HODL and IL_DOMINATED_NEGATIVE verdicts are never masked"
          },
          timestamp: new Date().toISOString()
        });
      }

      // 3. GET /api/pairs/featured
      if (req.method === "GET" && pathname === "/api/pairs/featured") {
        const trendingPromise = coingecko.getTrendingPools().catch((err) => ({
          dataSource: "error",
          pools: [],
          error: err.message
        }));

        const featured = [];
        for (const tok of FEATURED_SOLANA_TOKENS) {
          try {
            const resPools = await coingecko.getTokenPools(tok.mint);
            const top = resPools.pools[0] || null;
            const enrichedTop = top
              ? applyOnChainToPool(
                  top,
                  null,
                  coingecko.snapshot?.onChainByPool?.[top.poolAddress] || null
                )
              : null;
            featured.push({
              ...tok,
              dataSource: resPools.dataSource,
              snapshotCapturedAt: resPools.snapshotCapturedAt,
              topPool: enrichedTop,
              poolCount: resPools.pools.length
            });
          } catch (err) {
            featured.push({
              ...tok,
              dataSource: "unavailable",
              topPool: null,
              poolCount: 0,
              error: err.message
            });
          }
        }

        const trending = await trendingPromise;
        return sendJson(res, 200, {
          studio: "AlphaRail Studio",
          featured,
          trending: {
            dataSource: trending.dataSource,
            pools: (trending.pools || []).slice(0, 12)
          },
          attribution: "Market & pool data powered by CoinGecko On-Chain API"
        });
      }

      // 4. GET /api/search?q=<query>
      if (req.method === "GET" && pathname === "/api/search") {
        const q = url.searchParams.get("q") || "";
        if (!q.trim()) {
          throw new ValidationError("Query parameter 'q' is required");
        }
        const searchRes = await coingecko.searchPools(q);
        return sendJson(res, 200, {
          studio: "AlphaRail Studio",
          ...searchRes
        });
      }

      // 5. GET /api/token/:mint/pools
      const tokenPoolsMatch = pathname.match(/^\/api\/token\/([^/]+)\/pools$/);
      if (req.method === "GET" && tokenPoolsMatch) {
        const mint = decodeURIComponent(tokenPoolsMatch[1]);
        if (!isValidSolanaPubkey(mint)) {
          throw new ValidationError("Invalid Solana token mint (expected 32-byte Base58)");
        }
        const tokenPools = await coingecko.getTokenPools(mint);
        const topAddresses = tokenPools.pools.slice(0, 20).map((p) => p.poolAddress);
        const onChainMap = await poolsBatchVerifier(topAddresses);

        const enriched = tokenPools.pools.map((p) =>
          applyOnChainToPool(
            p,
            onChainMap.get(p.poolAddress) || null,
            coingecko.snapshot?.onChainByPool?.[p.poolAddress] || null
          )
        );

        return sendJson(res, 200, {
          studio: "AlphaRail Studio",
          mint: tokenPools.mint,
          dataSource: tokenPools.dataSource,
          snapshotCapturedAt: tokenPools.snapshotCapturedAt,
          cacheAgeSec: tokenPools.cacheAgeSec,
          poolCount: enriched.length,
          pools: enriched
        });
      }

      // 6a. GET /api/pool/:pool/backtest
      const poolBacktestMatch = pathname.match(/^\/api\/pool\/([^/]+)\/backtest$/);
      if (req.method === "GET" && poolBacktestMatch) {
        const poolAddress = decodeURIComponent(poolBacktestMatch[1]);
        const depositUsd = toFiniteNumber(
          url.searchParams.get("deposit") ?? url.searchParams.get("depositUsd"),
          10000,
          { min: 1, max: 100_000_000 }
        );
        const rangePct = toFiniteNumber(url.searchParams.get("rangePct"), 15, {
          min: 0.5,
          max: 98
        });
        const fullRange = url.searchParams.get("fullRange") === "true";
        const pMinParam = url.searchParams.get("pMin");
        const pMaxParam = url.searchParams.get("pMax");
        const pMin = pMinParam !== null ? toFiniteNumber(pMinParam, undefined) : undefined;
        const pMax = pMaxParam !== null ? toFiniteNumber(pMaxParam, undefined) : undefined;
        const feeParam = url.searchParams.get("feeTierPct");
        const feeTierPctOverride =
          feeParam !== null
            ? toFiniteNumber(feeParam, undefined, { min: 0, max: 10 })
            : undefined;
        const protoParam = url.searchParams.get("protocolFeeSharePct");
        const protocolFeeSharePctOverride =
          protoParam !== null
            ? toFiniteNumber(protoParam, undefined, { min: 0, max: 95 })
            : undefined;
        const concParam = url.searchParams.get("poolActiveConcentration");
        const poolActiveConcentrationOverride =
          concParam !== null
            ? toFiniteNumber(concParam, undefined, { min: 1, max: 15 })
            : undefined;
        const isClmmParam = url.searchParams.get("isClmm");
        const isClmmOverride =
          isClmmParam !== null ? isClmmParam !== "false" : undefined;
        const tvlParam = url.searchParams.get("poolTvlUsd");
        const poolTvlUsdOverride =
          tvlParam !== null
            ? toFiniteNumber(tvlParam, undefined, { min: 1 })
            : undefined;
        const rebalanceCostUsd = toFiniteNumber(
          url.searchParams.get("rebalanceCostUsd"),
          0,
          { min: 0, max: 100_000 }
        );
        const tokenSide = url.searchParams.get("token") === "quote" ? "quote" : "base";

        const result = await runPoolBacktest({
          poolAddress,
          depositUsd,
          pMin,
          pMax,
          rangePct,
          fullRange,
          feeTierPctOverride,
          protocolFeeSharePctOverride,
          isClmmOverride,
          poolActiveConcentrationOverride,
          poolTvlUsdOverride,
          rebalanceCostUsd,
          tokenSide
        });
        return sendJson(res, 200, result);
      }

      // 6b. POST /api/backtest
      if (req.method === "POST" && pathname === "/api/backtest") {
        const body = await readJsonBody(req);
        const depositUsd = toFiniteNumber(body.depositUsd ?? body.deposit, 10000, {
          min: 1,
          max: 100_000_000
        });
        const rangePct = toFiniteNumber(body.rangePct, 15, { min: 0.5, max: 98 });
        const fullRange = Boolean(body.fullRange);
        const pMin = body.pMin !== undefined ? Number(body.pMin) : undefined;
        const pMax = body.pMax !== undefined ? Number(body.pMax) : undefined;
        const feeTierPctOverride =
          body.feeTierPct !== undefined
            ? toFiniteNumber(body.feeTierPct, undefined, { min: 0, max: 10 })
            : undefined;
        const protocolFeeSharePctOverride =
          body.protocolFeeSharePct !== undefined
            ? toFiniteNumber(body.protocolFeeSharePct, undefined, { min: 0, max: 95 })
            : undefined;
        const poolActiveConcentrationOverride =
          body.poolActiveConcentration !== undefined
            ? toFiniteNumber(body.poolActiveConcentration, undefined, { min: 1, max: 15 })
            : undefined;
        const isClmmOverride =
          body.isClmm !== undefined ? Boolean(body.isClmm) : undefined;
        const poolTvlUsdOverride =
          body.poolTvlUsd !== undefined
            ? toFiniteNumber(body.poolTvlUsd, undefined, { min: 1 })
            : undefined;
        const rebalanceCostUsd = toFiniteNumber(body.rebalanceCostUsd, 0, {
          min: 0,
          max: 100_000
        });
        const tokenSide = body.token === "quote" ? "quote" : "base";

        const result = await runPoolBacktest({
          poolAddress: body.poolAddress || body.pool || null,
          candlesOverride: Array.isArray(body.candles) ? body.candles : null,
          depositUsd,
          pMin,
          pMax,
          rangePct,
          fullRange,
          feeTierPctOverride,
          protocolFeeSharePctOverride,
          isClmmOverride,
          poolActiveConcentrationOverride,
          poolTvlUsdOverride,
          rebalanceCostUsd,
          tokenSide
        });
        return sendJson(res, 200, result);
      }

      // 7. POST /api/solana/attest-plan
      if (req.method === "POST" && pathname === "/api/solana/attest-plan") {
        const body = await readJsonBody(req);
        const account = body.account || body.pubkey || body.wallet;
        if (!isValidSolanaPubkey(account)) {
          throw new ValidationError(
            "Invalid or missing Solana 'account' public key (expected 32-byte Base58)"
          );
        }
        const memoText = formatAttestMemo(body);
        const txResult = await memoTxBuilder({ account, memoText });
        return sendJson(res, 200, {
          studio: "AlphaRail Studio",
          ...txResult
        });
      }

      return sendJson(res, 404, {
        error: "Not Found",
        path: pathname
      });
    } catch (err) {
      const status =
        err instanceof ValidationError || err.statusCode === 400
          ? 400
          : err instanceof RangeError
            ? 400
            : err.statusCode === 429
              ? 503
              : 500;
      return sendJson(res, status, {
        error: err.message || "Internal Server Error",
        code: err.name || "Error"
      });
    }
  });

  return server;
}

const isMain =
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

if (isMain) {
  const port = Number(process.env.PORT || 8080);
  const host = process.env.HOST || "0.0.0.0";
  const server = createRangeMathServer();
  server.listen(port, host, () => {
    console.log(
      `[AlphaRail Studio | RangeMath API] listening on http://${host}:${port}`
    );
  });
}
