import test from "node:test";
import assert from "node:assert/strict";
import {
  computeInitialPosition,
  evaluatePositionAtPrice,
  backtestPosition,
  compareRangePresets,
  computeCandleInRangeFraction
} from "../src/clmmMath.mjs";

test("1. Initial split satisfies x0 * p0 + y0 = depositUsd within $1e-6 across ranges", () => {
  const cases = [
    { depositUsd: 10000, p0: 150, pMin: 142.5, pMax: 157.5 },
    { depositUsd: 25000, p0: 1.25, pMin: 0.85, pMax: 1.9 },
    { depositUsd: 5000, p0: 0.000023, pMin: 0.000018, pMax: 0.000031 },
    { depositUsd: 10000, p0: 150, fullRange: true }
  ];

  for (const c of cases) {
    const pos = computeInitialPosition(c);
    const total = pos.x0 * pos.p0 + pos.y0;
    assert.ok(
      Math.abs(total - c.depositUsd) < 1e-6,
      `Expected ${total} to equal ${c.depositUsd}`
    );
  }
});

test("2. At entry price Pt = p0, impermanentLossUsd is strictly 0", () => {
  const pos = computeInitialPosition({
    depositUsd: 10000,
    p0: 120,
    pMin: 95,
    pMax: 155
  });
  const eval0 = evaluatePositionAtPrice({
    ...pos,
    price: 120
  });
  assert.equal(eval0.impermanentLossUsd, 0);
  assert.equal(eval0.impermanentLossPct, 0);
});

test("3. For ANY Pt != p0 inside or outside range, impermanentLossUsd <= 0 strictly", () => {
  const pos = computeInitialPosition({
    depositUsd: 10000,
    p0: 100,
    pMin: 75,
    pMax: 135
  });
  for (let p = 10; p <= 300; p += 5) {
    const ev = evaluatePositionAtPrice({ ...pos, price: p });
    assert.ok(
      ev.impermanentLossUsd <= 0,
      `IL must be <= 0 at p=${p}, got ${ev.impermanentLossUsd}`
    );
    if (p !== 100) {
      assert.ok(
        ev.impermanentLossUsd < 0,
        `IL must be strictly < 0 at p=${p} != p0`
      );
    }
  }
});

test("4. Full-range IL matches textbook 2*sqrt(r)/(1+r) - 1 within 0.01%", () => {
  const p0 = 100;
  const pos = computeInitialPosition({ depositUsd: 10000, p0, fullRange: true });
  const ratios = [0.25, 0.5, 0.8, 1.0, 1.25, 2.0, 4.0];

  for (const r of ratios) {
    const pt = p0 * r;
    const ev = evaluatePositionAtPrice({ ...pos, price: pt });
    const textbookPct = ((2 * Math.sqrt(r)) / (1 + r) - 1) * 100;
    const diff = Math.abs(ev.impermanentLossPct - textbookPct);
    assert.ok(
      diff < 0.01,
      `At r=${r}, expected ${textbookPct.toFixed(4)}%, got ${ev.impermanentLossPct.toFixed(4)}%`
    );
  }
});

test("5. Out-of-range converts 100% to base below Pa and 100% to quote above Pb", () => {
  const pos = computeInitialPosition({
    depositUsd: 10000,
    p0: 100,
    pMin: 80,
    pMax: 120
  });

  const below = evaluatePositionAtPrice({ ...pos, price: 60 });
  assert.equal(below.zone, "BELOW_RANGE_100_BASE");
  assert.equal(below.yt, 0);
  assert.ok(below.xt > 0);
  assert.ok(Math.abs(below.lpInventoryValue - below.xt * 60) < 1e-6);

  const above = evaluatePositionAtPrice({ ...pos, price: 150 });
  assert.equal(above.zone, "ABOVE_RANGE_100_QUOTE");
  assert.equal(above.xt, 0);
  assert.ok(above.yt > 0);
  assert.ok(Math.abs(above.lpInventoryValue - above.yt) < 1e-6);
});

test("6. Capital concentration multiplier ordering: Tight > Balanced > Wide > Full Range", () => {
  const p0 = 100;
  const tight = computeInitialPosition({ depositUsd: 10000, p0, pMin: 95, pMax: 105 });
  const balanced = computeInitialPosition({ depositUsd: 10000, p0, pMin: 85, pMax: 115 });
  const wide = computeInitialPosition({ depositUsd: 10000, p0, pMin: 65, pMax: 135 });
  const full = computeInitialPosition({ depositUsd: 10000, p0, fullRange: true });

  assert.equal(full.concentrationMultiplier, 1);
  assert.ok(tight.concentrationMultiplier > balanced.concentrationMultiplier);
  assert.ok(balanced.concentrationMultiplier > wide.concentrationMultiplier);
  assert.ok(wide.concentrationMultiplier > full.concentrationMultiplier);
});

test("7. Candle partial boundary overlap computes exact inRangeFraction", () => {
  const f1 = computeCandleInRangeFraction(
    { open: 95, high: 110, low: 90, close: 105 },
    100,
    120
  );
  assert.ok(Math.abs(f1 - 0.5) < 1e-9);

  const f0 = computeCandleInRangeFraction(
    { open: 80, high: 95, low: 75, close: 90 },
    100,
    120
  );
  assert.equal(f0, 0);

  const fFull = computeCandleInRangeFraction(
    { open: 105, high: 115, low: 102, close: 110 },
    100,
    120
  );
  assert.equal(fFull, 1);
});

test("8. Volatile crash scenario produces IL_DOMINATED_NEGATIVE honestly (netVsHodlUsd < 0)", () => {
  const baseTs = 1796000000;
  const candles = [];
  // Memecoin crashes from 1.00 -> 0.42 over 72h with modest volume on a $5M TVL pool
  for (let i = 0; i < 72; i++) {
    const pOpen = 1.0 - (0.58 * i) / 72;
    const pClose = 1.0 - (0.58 * (i + 1)) / 72;
    candles.push([
      baseTs + i * 3600,
      pOpen,
      Math.max(pOpen, pClose) * 1.01,
      Math.min(pOpen, pClose) * 0.99,
      pClose,
      15000 // $15k/hr on $5M TVL
    ]);
  }

  const res = backtestPosition({
    candles,
    depositUsd: 10000,
    pMin: 0.4,
    pMax: 1.5,
    feeTierPct: 0.25,
    poolTvlUsd: 5_000_000
  });

  assert.ok(res.summary.finalIlUsd < 0);
  assert.ok(res.summary.netVsHodlUsd < 0);
  assert.equal(res.summary.riskVerdict, "IL_DOMINATED_NEGATIVE");
});

test("9. Stable high-volume chop scenario produces PROFITABLE_VS_HODL (netVsHodlUsd > 0)", () => {
  const baseTs = 1796000000;
  const candles = [];
  for (let i = 0; i < 168; i++) {
    const wave = Math.sin((i / 12) * Math.PI) * 0.03;
    const pOpen = 100 * (1 + wave);
    const pClose = i === 167 ? 100 : 100 * (1 + Math.sin(((i + 1) / 12) * Math.PI) * 0.03);
    candles.push([
      baseTs + i * 3600,
      pOpen,
      Math.max(pOpen, pClose) * 1.01,
      Math.min(pOpen, pClose) * 0.99,
      pClose,
      2_500_000 // $2.5M/hr volume on $3M TVL
    ]);
  }

  const res = backtestPosition({
    candles,
    depositUsd: 10000,
    rangePct: 10,
    feeTierPct: 0.3,
    poolTvlUsd: 3_000_000
  });

  assert.ok(res.summary.totalFeesUsd > 0);
  assert.ok(res.summary.netVsHodlUsd > 0);
  assert.equal(res.summary.riskVerdict, "PROFITABLE_VS_HODL");
  assert.equal(res.summary.timeInRangePct, 100);
});

test("10. Thin pool flags THIN_POOL_HIGH_RISK and caps effectivePoolShare <= 0.95", () => {
  const baseTs = 1796000000;
  const candles = Array.from({ length: 24 }, (_, i) => [
    baseTs + i * 3600,
    100,
    102,
    98,
    100,
    5000
  ]);

  const res = backtestPosition({
    candles,
    depositUsd: 50000,
    rangePct: 5,
    feeTierPct: 0.25,
    poolTvlUsd: 8000
  });

  assert.ok(res.config.effectivePoolShare <= 0.95);
  assert.equal(res.summary.riskVerdict, "THIN_POOL_HIGH_RISK");
});

test("11. Out-of-range position flags OUT_OF_RANGE_STOPPED", () => {
  const baseTs = 1796000000;
  const candles = Array.from({ length: 48 }, (_, i) => {
    const p = i === 0 ? 100 : 150;
    return [baseTs + i * 3600, i === 0 ? 100 : 150, p + 1, p - 1, p, 500000];
  });

  const res = backtestPosition({
    candles,
    depositUsd: 10000,
    pMin: 95,
    pMax: 105,
    feeTierPct: 0.25,
    poolTvlUsd: 1_000_000
  });

  assert.ok(res.summary.timeInRangePct < 15);
  assert.equal(res.summary.riskVerdict, "OUT_OF_RANGE_STOPPED");
});

test("12. compareRangePresets returns all 4 presets & descending candle order produces identical result", () => {
  const baseTs = 1796000000;
  const asc = Array.from({ length: 48 }, (_, i) => {
    const p = 100 + Math.sin(i / 4) * 8;
    return [baseTs + i * 3600, p, p + 1.5, p - 1.5, p + 0.2, 200000];
  });
  const desc = [...asc].reverse();

  const resAsc = backtestPosition({ candles: asc, depositUsd: 10000, rangePct: 15 });
  const resDesc = backtestPosition({ candles: desc, depositUsd: 10000, rangePct: 15 });
  assert.deepEqual(resAsc.summary, resDesc.summary);

  const presets = compareRangePresets({
    candles: desc,
    depositUsd: 10000,
    feeTierPct: 0.25,
    poolTvlUsd: 1_000_000
  });
  assert.equal(presets.length, 4);
  assert.deepEqual(
    presets.map((p) => p.id),
    ["tight-5", "balanced-15", "wide-35", "full-range"]
  );
});

test("13b. Protocol fee cut and CLMM peer active-liquidity dilution reduce fee capture accurately", () => {
  const baseTs = 1796000000;
  const candles = Array.from({ length: 24 }, (_, i) => [
    baseTs + i * 3600,
    100,
    102,
    98,
    100,
    1_000_000
  ]);

  const rawAmm = backtestPosition({
    candles,
    depositUsd: 10000,
    rangePct: 15,
    feeTierPct: 0.04,
    protocolFeeSharePct: 0,
    isClmm: false,
    poolTvlUsd: 10_000_000
  });

  const clmmWithCut = backtestPosition({
    candles,
    depositUsd: 10000,
    rangePct: 15,
    feeTierPct: 0.04,
    protocolFeeSharePct: 13,
    isClmm: true,
    poolActiveConcentration: 4.0,
    poolTvlUsd: 10_000_000
  });

  assert.equal(rawAmm.config.poolActiveConcentration, 1);
  assert.equal(clmmWithCut.config.poolActiveConcentration, 4);
  assert.ok(Math.abs(clmmWithCut.config.lpNetFeePct - 0.0348) < 1e-6);
  // With 4x peer dilution and 13% protocol cut, fees must be ~4.6x lower
  assert.ok(clmmWithCut.summary.totalFeesUsd < rawAmm.summary.totalFeesUsd / 4);
});
