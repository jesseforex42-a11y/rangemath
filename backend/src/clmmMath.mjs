/**
 * RangeMath Exact Concentrated Liquidity (CLMM) Quant Engine
 * AlphaRail Studio — Zero-bloat closed-form Uniswap v3 / Raydium CLMM / Orca Whirlpool / Meteora DLMM math.
 *
 * Core Track 3 Invariant:
 * "The numbers must be right and the risk visible. You don't need to show profits."
 */

export const MAX_CONCENTRATION_CAP = 20;
export const DEFAULT_CLMM_PEER_CONCENTRATION = 4.0;
const HOURS_PER_YEAR = 24 * 365;
const EPSILON = 1e-11;

export function cleanRound(n, decimals = 6) {
  if (!Number.isFinite(n)) return 0;
  const factor = 10 ** decimals;
  const v = Math.round(n * factor) / factor;
  return Object.is(v, -0) ? 0 : v;
}

/**
 * Compute exact initial token split (x0, y0), liquidity L, and capital concentration multiplier M
 * for a concentrated liquidity position or full-range position at entry price p0.
 */
export function computeInitialPosition({ depositUsd, p0, pMin, pMax, fullRange = false }) {
  if (!Number.isFinite(depositUsd) || depositUsd <= 0) {
    throw new RangeError("depositUsd must be a finite positive number");
  }
  if (!Number.isFinite(p0) || p0 <= 0) {
    throw new RangeError("p0 (entry price) must be a finite positive number");
  }

  const lFull = depositUsd / (2 * Math.sqrt(p0));

  if (fullRange) {
    const x0 = depositUsd / (2 * p0);
    const y0 = depositUsd / 2;
    return {
      fullRange: true,
      depositUsd,
      p0,
      pMin: 0,
      pMax: Infinity,
      L: lFull,
      lFull,
      x0,
      y0,
      baseSharePct: 50,
      quoteSharePct: 50,
      concentrationMultiplier: 1,
      concentrationCap: 1
    };
  }

  if (!Number.isFinite(pMin) || !Number.isFinite(pMax) || pMin <= 0 || pMax <= pMin) {
    throw new RangeError("pMin and pMax must be finite positive numbers with pMin < pMax");
  }

  const sqrtP0 = Math.sqrt(p0);
  const sqrtPa = Math.sqrt(pMin);
  const sqrtPb = Math.sqrt(pMax);

  let L;
  let x0;
  let y0;

  if (p0 <= pMin) {
    x0 = depositUsd / p0;
    y0 = 0;
    L = x0 / (1 / sqrtPa - 1 / sqrtPb);
  } else if (p0 >= pMax) {
    x0 = 0;
    y0 = depositUsd;
    L = y0 / (sqrtPb - sqrtPa);
  } else {
    const denom = 2 * sqrtP0 - p0 / sqrtPb - sqrtPa;
    L = depositUsd / denom;
    x0 = L * (1 / sqrtP0 - 1 / sqrtPb);
    y0 = L * (sqrtP0 - sqrtPa);
  }

  const concentrationMultiplier = lFull > 0 ? L / lFull : 1;
  const concentrationCap = Math.min(concentrationMultiplier, MAX_CONCENTRATION_CAP);

  return {
    fullRange: false,
    depositUsd,
    p0,
    pMin,
    pMax,
    L,
    lFull,
    x0,
    y0,
    baseSharePct: cleanRound(((x0 * p0) / depositUsd) * 100, 4),
    quoteSharePct: cleanRound((y0 / depositUsd) * 100, 4),
    concentrationMultiplier,
    concentrationCap
  };
}

/**
 * Evaluate exact CLMM inventory, HODL value, and Impermanent Loss at any price Pt.
 */
export function evaluatePositionAtPrice({ L, x0, y0, pMin, pMax, fullRange = false, price }) {
  if (!Number.isFinite(price) || price <= 0) {
    throw new RangeError("price must be a finite positive number");
  }

  const sqrtPt = Math.sqrt(price);
  let xt;
  let yt;
  let zone;

  if (fullRange) {
    xt = L / sqrtPt;
    yt = L * sqrtPt;
    zone = "IN_RANGE";
  } else if (price <= pMin) {
    xt = L * (1 / Math.sqrt(pMin) - 1 / Math.sqrt(pMax));
    yt = 0;
    zone = "BELOW_RANGE_100_BASE";
  } else if (price >= pMax) {
    xt = 0;
    yt = L * (Math.sqrt(pMax) - Math.sqrt(pMin));
    zone = "ABOVE_RANGE_100_QUOTE";
  } else {
    xt = L * (1 / sqrtPt - 1 / Math.sqrt(pMax));
    yt = L * (sqrtPt - Math.sqrt(pMin));
    zone = "IN_RANGE";
  }

  const lpInventoryValue = xt * price + yt;
  const hodlValue = x0 * price + y0;
  const rawIl = lpInventoryValue - hodlValue;
  const impermanentLossUsd = Math.abs(rawIl) < EPSILON ? 0 : rawIl > 0 && rawIl < 1e-8 ? 0 : rawIl;
  const impermanentLossPct = hodlValue > 0 ? (impermanentLossUsd / hodlValue) * 100 : 0;

  return {
    price,
    zone,
    xt,
    yt,
    lpInventoryValue,
    hodlValue,
    impermanentLossUsd,
    impermanentLossPct
  };
}

export function normalizeCandles(candles) {
  if (!Array.isArray(candles) || candles.length === 0) {
    throw new RangeError("candles must be a non-empty array");
  }

  const byTs = new Map();
  for (const c of candles) {
    let ts, open, high, low, close, volumeUsd;
    if (Array.isArray(c)) {
      [ts, open, high, low, close, volumeUsd] = c;
    } else if (c && typeof c === "object") {
      ts = c.ts ?? c.timestamp;
      open = c.open;
      high = c.high;
      low = c.low;
      close = c.close;
      volumeUsd = c.volumeUsd ?? c.volume ?? 0;
    } else {
      continue;
    }

    ts = Number(ts);
    open = Number(open);
    high = Number(high);
    low = Number(low);
    close = Number(close);
    volumeUsd = Math.max(0, Number(volumeUsd) || 0);

    if (!Number.isFinite(ts) || !Number.isFinite(close) || close <= 0) continue;
    if (!Number.isFinite(open) || open <= 0) open = close;
    if (!Number.isFinite(high) || high <= 0) high = Math.max(open, close);
    if (!Number.isFinite(low) || low <= 0) low = Math.min(open, close);
    if (high < low) [high, low] = [low, high];

    byTs.set(ts, { ts, open, high, low, close, volumeUsd });
  }

  const sorted = Array.from(byTs.values()).sort((a, b) => a.ts - b.ts);
  if (sorted.length === 0) {
    throw new RangeError("candles contained no valid positive price entries");
  }
  return sorted;
}

export function computeCandleInRangeFraction(candle, pMin, pMax, fullRange = false) {
  if (fullRange) return 1;
  const { low, high, close } = candle;
  if (high < pMin || low > pMax) return 0;
  if (low >= pMin && high <= pMax) return 1;
  if (high <= low) {
    return close >= pMin && close <= pMax ? 1 : 0;
  }
  const overlapLow = Math.max(low, pMin);
  const overlapHigh = Math.min(high, pMax);
  return Math.max(0, Math.min(1, (overlapHigh - overlapLow) / (high - low)));
}

export function computeRealizedVolAnnualizedPct(sortedCandles) {
  if (sortedCandles.length < 2) return 0;
  const returns = [];
  for (let i = 1; i < sortedCandles.length; i++) {
    const prev = sortedCandles[i - 1].close;
    const curr = sortedCandles[i].close;
    if (prev > 0 && curr > 0) {
      returns.push(Math.log(curr / prev));
    }
  }
  if (returns.length < 2) return 0;
  const mean = returns.reduce((acc, r) => acc + r, 0) / returns.length;
  const variance =
    returns.reduce((acc, r) => acc + (r - mean) ** 2, 0) / (returns.length - 1);
  const hourlyStd = Math.sqrt(Math.max(0, variance));
  return hourlyStd * Math.sqrt(HOURS_PER_YEAR) * 100;
}

/**
 * Run exact candle-by-candle real-history CLMM backtest with protocol fee cuts
 * and CLMM peer active-liquidity dilution.
 */
export function backtestPosition({
  candles,
  depositUsd = 10000,
  pMin,
  pMax,
  rangePct,
  fullRange = false,
  feeTierPct = 0.25,
  protocolFeeSharePct = 0,
  isClmm = true,
  poolActiveConcentration,
  poolTvlUsd = 1000000,
  rebalanceCostUsd = 0,
  includeSeries = true
}) {
  const sorted = normalizeCandles(candles);
  const p0 = sorted[0].open;
  const safeTvl = Number.isFinite(poolTvlUsd) && poolTvlUsd > 0 ? poolTvlUsd : 1000000;
  const safeFeePct = Number.isFinite(feeTierPct) && feeTierPct >= 0 ? feeTierPct : 0.25;
  const safeProtocolCutPct =
    Number.isFinite(protocolFeeSharePct) && protocolFeeSharePct >= 0 && protocolFeeSharePct < 100
      ? protocolFeeSharePct
      : 0;
  const lpNetFeePct = safeFeePct * (1 - safeProtocolCutPct / 100);

  const resolvedIsClmm = isClmm !== false;
  const defaultPeerConc = resolvedIsClmm ? DEFAULT_CLMM_PEER_CONCENTRATION : 1.0;
  const safePoolActiveConc = Number.isFinite(poolActiveConcentration)
    ? Math.min(15.0, Math.max(1.0, poolActiveConcentration))
    : defaultPeerConc;

  const safeRebalanceCost =
    Number.isFinite(rebalanceCostUsd) && rebalanceCostUsd >= 0 ? rebalanceCostUsd : 0;

  let resolvedMin = pMin;
  let resolvedMax = pMax;
  if (!fullRange && (resolvedMin === undefined || resolvedMax === undefined)) {
    const pct = Number.isFinite(rangePct) && rangePct > 0 && rangePct < 99 ? rangePct : 15;
    resolvedMin = p0 * (1 - pct / 100);
    resolvedMax = p0 * (1 + pct / 100);
  }

  const pos = computeInitialPosition({
    depositUsd,
    p0,
    pMin: resolvedMin,
    pMax: resolvedMax,
    fullRange
  });

  const denomEffectiveLiquidity =
    safeTvl * safePoolActiveConc + depositUsd * pos.concentrationCap;
  const effectivePoolShare = Math.min(
    0.95,
    (depositUsd * pos.concentrationCap) / denomEffectiveLiquidity
  );

  let cumulativeFeesUsd = 0;
  let inRangeFractionSum = 0;
  let outOfRangeHours = 0;
  let peakEquityUsd = depositUsd;
  let maxDrawdownPct = 0;
  let totalVolumeUsd = 0;

  const series = includeSeries ? [] : null;
  let lastState = null;

  for (const candle of sorted) {
    const inRangeFraction = computeCandleInRangeFraction(
      candle,
      pos.pMin,
      pos.pMax,
      pos.fullRange
    );
    const inRange = inRangeFraction > 0;
    if (!inRange) outOfRangeHours += 1;
    inRangeFractionSum += inRangeFraction;
    totalVolumeUsd += candle.volumeUsd;

    const hourlyFeesUsd =
      candle.volumeUsd * (lpNetFeePct / 100) * effectivePoolShare * inRangeFraction;
    cumulativeFeesUsd += hourlyFeesUsd;

    const evalAtClose = evaluatePositionAtPrice({
      L: pos.L,
      x0: pos.x0,
      y0: pos.y0,
      pMin: pos.pMin,
      pMax: pos.pMax,
      fullRange: pos.fullRange,
      price: candle.close
    });

    const lpTotalUsd = evalAtClose.lpInventoryValue + cumulativeFeesUsd - safeRebalanceCost;
    const netVsHodlUsd = lpTotalUsd - evalAtClose.hodlValue;

    if (lpTotalUsd > peakEquityUsd) peakEquityUsd = lpTotalUsd;
    const drawdownPct =
      peakEquityUsd > 0 ? Math.max(0, ((peakEquityUsd - lpTotalUsd) / peakEquityUsd) * 100) : 0;
    if (drawdownPct > maxDrawdownPct) maxDrawdownPct = drawdownPct;

    lastState = {
      ts: candle.ts,
      price: candle.close,
      inRange,
      inRangeFraction,
      lpInventoryUsd: evalAtClose.lpInventoryValue,
      hodlUsd: evalAtClose.hodlValue,
      cumulativeFeesUsd,
      lpTotalUsd,
      ilUsd: evalAtClose.impermanentLossUsd,
      netVsHodlUsd,
      drawdownPct,
      zone: evalAtClose.zone,
      xt: evalAtClose.xt,
      yt: evalAtClose.yt
    };

    if (includeSeries) {
      series.push({
        ts: candle.ts,
        price: cleanRound(candle.close, 8),
        inRange,
        inRangeFraction: cleanRound(inRangeFraction, 4),
        lpInventoryUsd: cleanRound(evalAtClose.lpInventoryValue, 4),
        hodlUsd: cleanRound(evalAtClose.hodlValue, 4),
        hourlyFeesUsd: cleanRound(hourlyFeesUsd, 4),
        cumulativeFeesUsd: cleanRound(cumulativeFeesUsd, 4),
        lpTotalUsd: cleanRound(lpTotalUsd, 4),
        ilUsd: cleanRound(evalAtClose.impermanentLossUsd, 4),
        netVsHodlUsd: cleanRound(netVsHodlUsd, 4),
        drawdownPct: cleanRound(drawdownPct, 4)
      });
    }
  }

  const hours = sorted.length;
  const days = hours / 24;
  const periodYears = hours / HOURS_PER_YEAR;

  const finalIlUsd = lastState.ilUsd;
  const netVsHodlUsd = lastState.netVsHodlUsd;
  const netVsHodlPct = lastState.hodlUsd > 0 ? (netVsHodlUsd / lastState.hodlUsd) * 100 : 0;
  const totalReturnUsd = lastState.lpTotalUsd - depositUsd;
  const totalReturnPct = (totalReturnUsd / depositUsd) * 100;
  const timeInRangeRatio = inRangeFractionSum / hours;
  const timeInRangePct = timeInRangeRatio * 100;

  const realizedVolAnnualizedPct = computeRealizedVolAnnualizedPct(sorted);
  const estimatedAprGross = periodYears > 0 ? (cumulativeFeesUsd / depositUsd / periodYears) * 100 : 0;
  const estimatedAprNetVsHodl = periodYears > 0 ? (netVsHodlUsd / depositUsd / periodYears) * 100 : 0;

  const ilPlusRebalance = Math.abs(finalIlUsd) + safeRebalanceCost;
  let breakevenDailyVolumeToTvlRatio = 0;
  if (ilPlusRebalance > 0) {
    const denom =
      safeTvl * days * (lpNetFeePct / 100) * effectivePoolShare * timeInRangeRatio;
    breakevenDailyVolumeToTvlRatio = denom > 0 ? ilPlusRebalance / denom : null;
  }

  let riskVerdict;
  if (safeTvl < 25000 || effectivePoolShare >= 0.35) {
    riskVerdict = "THIN_POOL_HIGH_RISK";
  } else if (timeInRangePct < 15) {
    riskVerdict = "OUT_OF_RANGE_STOPPED";
  } else if (netVsHodlUsd < 0) {
    riskVerdict = "IL_DOMINATED_NEGATIVE";
  } else {
    riskVerdict = "PROFITABLE_VS_HODL";
  }

  return {
    config: {
      depositUsd: cleanRound(depositUsd, 2),
      p0: cleanRound(p0, 8),
      pEnd: cleanRound(lastState.price, 8),
      pMin: pos.fullRange ? 0 : cleanRound(pos.pMin, 8),
      pMax: pos.fullRange ? null : cleanRound(pos.pMax, 8),
      fullRange: pos.fullRange,
      feeTierPct: cleanRound(safeFeePct, 6),
      protocolFeeSharePct: cleanRound(safeProtocolCutPct, 4),
      lpNetFeePct: cleanRound(lpNetFeePct, 6),
      isClmm: resolvedIsClmm,
      poolActiveConcentration: cleanRound(safePoolActiveConc, 2),
      poolTvlUsd: cleanRound(safeTvl, 2),
      rebalanceCostUsd: cleanRound(safeRebalanceCost, 2),
      hoursAnalyzed: hours,
      x0: cleanRound(pos.x0, 8),
      y0: cleanRound(pos.y0, 4),
      xEnd: cleanRound(lastState.xt, 8),
      yEnd: cleanRound(lastState.yt, 4),
      finalZone: lastState.zone,
      concentrationMultiplier: cleanRound(pos.concentrationMultiplier, 4),
      concentrationCapApplied: cleanRound(pos.concentrationCap, 4),
      effectivePoolShare: cleanRound(effectivePoolShare, 8),
      effectivePoolSharePct: cleanRound(effectivePoolShare * 100, 4)
    },
    summary: {
      totalFeesUsd: cleanRound(cumulativeFeesUsd, 4),
      finalIlUsd: cleanRound(finalIlUsd, 4),
      finalIlPct: cleanRound(
        lastState.hodlUsd > 0 ? (finalIlUsd / lastState.hodlUsd) * 100 : 0,
        4
      ),
      finalInventoryUsd: cleanRound(lastState.lpInventoryUsd, 4),
      finalHodlUsd: cleanRound(lastState.hodlUsd, 4),
      finalLpTotalUsd: cleanRound(lastState.lpTotalUsd, 4),
      netVsHodlUsd: cleanRound(netVsHodlUsd, 4),
      netVsHodlPct: cleanRound(netVsHodlPct, 4),
      totalReturnUsd: cleanRound(totalReturnUsd, 4),
      totalReturnPct: cleanRound(totalReturnPct, 4),
      timeInRangePct: cleanRound(timeInRangePct, 2),
      outOfRangeHours,
      maxDrawdownPct: cleanRound(maxDrawdownPct, 4),
      realizedVolAnnualizedPct: cleanRound(realizedVolAnnualizedPct, 2),
      observedWindowVolumeUsd: cleanRound(totalVolumeUsd, 2),
      observedDailyVolumeToTvlRatio: cleanRound(totalVolumeUsd / days / safeTvl, 4),
      breakevenDailyVolumeToTvlRatio:
        breakevenDailyVolumeToTvlRatio === null
          ? null
          : cleanRound(breakevenDailyVolumeToTvlRatio, 4),
      estimatedAprGross: cleanRound(estimatedAprGross, 2),
      estimatedAprNetVsHodl: cleanRound(estimatedAprNetVsHodl, 2),
      riskVerdict
    },
    assumptions: {
      feeModel:
        "hourlyFees = candleVolumeUsd * (lpNetFeePct/100) * effectivePoolShare * inRangeFraction",
      lpNetFeeFormula: "lpNetFeePct = feeTierPct * (1 - protocolFeeSharePct/100)",
      effectivePoolShareFormula:
        "min(0.95, (depositUsd * min(M, 20)) / (poolTvlUsd * poolActiveConcentration + depositUsd * min(M, 20)))",
      concentrationCapMax: MAX_CONCENTRATION_CAP,
      rawConcentrationMultiplier: cleanRound(pos.concentrationMultiplier, 4),
      appliedConcentrationMultiplier: cleanRound(pos.concentrationCap, 4),
      feeTierPct: cleanRound(safeFeePct, 6),
      protocolFeeSharePct: cleanRound(safeProtocolCutPct, 4),
      lpNetFeePct: cleanRound(lpNetFeePct, 6),
      isClmm: resolvedIsClmm,
      poolActiveConcentration: cleanRound(safePoolActiveConc, 2),
      poolTvlUsdAssumedConstant: cleanRound(safeTvl, 2),
      rebalanceCostUsd: cleanRound(safeRebalanceCost, 2),
      quotesInUsd: true,
      noFeeCompounding: true,
      note:
        "Applies on-chain decoded pool fee tier and protocol fee cut, plus peer CLMM active-liquidity concentration dilution (default 4.0x for CLMM pools, 1.0x for full-range AMMs). IL is evaluated strictly at hourly candle close."
    },
    series: includeSeries ? series : undefined
  };
}

/**
 * Run all 4 standard range presets side-by-side on the exact same historical candles.
 */
export function compareRangePresets({
  candles,
  depositUsd = 10000,
  feeTierPct = 0.25,
  protocolFeeSharePct = 0,
  isClmm = true,
  poolActiveConcentration,
  poolTvlUsd = 1000000,
  rebalanceCostUsd = 0
}) {
  const presets = [
    { id: "tight-5", label: "Tight ±5%", rangePct: 5, fullRange: false },
    { id: "balanced-15", label: "Balanced ±15%", rangePct: 15, fullRange: false },
    { id: "wide-35", label: "Wide ±35%", rangePct: 35, fullRange: false },
    { id: "full-range", label: "Full Range (x·y=k)", rangePct: null, fullRange: true }
  ];

  return presets.map((preset) => {
    const res = backtestPosition({
      candles,
      depositUsd,
      rangePct: preset.rangePct ?? undefined,
      fullRange: preset.fullRange,
      feeTierPct,
      protocolFeeSharePct,
      isClmm,
      poolActiveConcentration,
      poolTvlUsd,
      rebalanceCostUsd,
      includeSeries: false
    });
    return {
      id: preset.id,
      label: preset.label,
      rangePct: preset.rangePct,
      fullRange: preset.fullRange,
      config: res.config,
      summary: res.summary
    };
  });
}
