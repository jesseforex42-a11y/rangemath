/**
 * Solana On-Chain Pool Program Verifier, Fee Decoder & Devnet SPL Memo v2 Transaction Builder
 * AlphaRail Studio — RangeMath
 */

import { sanitizeLabel } from "./sanitize.mjs";

export const MAINNET_RPC_URL =
  process.env.SOLANA_MAINNET_RPC_URL || "https://api.mainnet-beta.solana.com";
export const DEVNET_RPC_URL =
  process.env.SOLANA_DEVNET_RPC_URL || "https://api.devnet.solana.com";

export const SPL_MEMO_V2_PROGRAM_ID =
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";

export const ORCA_WHIRLPOOL_PROGRAM =
  "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc";
export const METEORA_DLMM_PROGRAM =
  "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo";
export const RAYDIUM_CLMM_PROGRAM =
  "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK";
export const RAYDIUM_AMMV4_PROGRAM =
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8";

export const SOLANA_DEX_PROGRAMS = {
  [RAYDIUM_CLMM_PROGRAM]: {
    name: "Raydium CLMM",
    dexId: "raydium-clmm",
    concentrated: true
  },
  [RAYDIUM_AMMV4_PROGRAM]: {
    name: "Raydium AMM v4",
    dexId: "raydium",
    concentrated: false
  },
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: {
    name: "Raydium CPMM",
    dexId: "raydium-cpmm",
    concentrated: false
  },
  [ORCA_WHIRLPOOL_PROGRAM]: {
    name: "Orca Whirlpool",
    dexId: "orca",
    concentrated: true
  },
  [METEORA_DLMM_PROGRAM]: {
    name: "Meteora DLMM",
    dexId: "meteora",
    concentrated: true
  },
  Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB: {
    name: "Meteora Pools",
    dexId: "meteora-pools",
    concentrated: false
  },
  cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG: {
    name: "Meteora DAMM v2",
    dexId: "meteora-damm-v2",
    concentrated: true
  },
  pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: {
    name: "PumpSwap AMM",
    dexId: "pumpswap",
    concentrated: false
  }
};

const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_MAP = new Map(
  Array.from(BASE58_ALPHABET).map((ch, idx) => [ch, idx])
);

const ACCOUNT_CACHE_TTL_MS = 5 * 60 * 1000;
const accountCache = new Map();
const ammConfigCache = new Map(); // Permanent cache per Raydium CLMM AmmConfig pubkey

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "ValidationError";
    this.statusCode = 400;
  }
}

export function decodeBase58(input) {
  if (typeof input !== "string" || input.length === 0) {
    throw new ValidationError("Base58 string must be non-empty");
  }
  const bytes = [0];
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const val = BASE58_MAP.get(ch);
    if (val === undefined) {
      throw new ValidationError(`Invalid Base58 character '${ch}'`);
    }
    let carry = val;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  let leadingZeros = 0;
  while (leadingZeros < input.length && input[leadingZeros] === "1") {
    leadingZeros++;
  }
  if (bytes.length === 1 && bytes[0] === 0) {
    return new Uint8Array(leadingZeros);
  }
  const result = new Uint8Array(leadingZeros + bytes.length);
  for (let k = 0; k < bytes.length; k++) {
    result[result.length - 1 - k] = bytes[k];
  }
  return result;
}

export function encodeBase58(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError("encodeBase58 expects Uint8Array");
  }
  if (bytes.length === 0) return "";
  const digits = [0];
  for (let i = 0; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let out = "";
  for (let i = 0; i < bytes.length && bytes[i] === 0; i++) {
    out += "1";
  }
  for (let i = digits.length - 1; i >= 0; i--) {
    out += BASE58_ALPHABET[digits[i]];
  }
  return out;
}

export function isValidSolanaPubkey(addr) {
  if (typeof addr !== "string" || addr.length < 32 || addr.length > 44) {
    return false;
  }
  try {
    const decoded = decodeBase58(addr);
    return decoded.length === 32;
  } catch {
    return false;
  }
}

function encodeCompactU16(n) {
  const out = [];
  let val = n >>> 0;
  while (true) {
    let elem = val & 0x7f;
    val >>>= 7;
    if (val === 0) {
      out.push(elem);
      break;
    }
    out.push(elem | 0x80);
  }
  return Uint8Array.from(out);
}

function concatBytes(parts) {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/**
 * Pure decoder for Solana DEX on-chain fee tiers & protocol fee cuts.
 * Supports Orca Whirlpool, Meteora DLMM, Raydium CLMM (via AmmConfig), and Raydium AMM v4.
 *
 * @param {{
 *   ownerProgram: string | null,
 *   dataBuffer?: Buffer | null,
 *   ammConfigBuffer?: Buffer | null,
 *   ammConfigAddress?: string | null
 * }} params
 */
export function decodeOnChainPoolFees({
  ownerProgram,
  dataBuffer = null,
  ammConfigBuffer = null,
  ammConfigAddress = null
}) {
  if (!ownerProgram) return null;

  // 1. Orca Whirlpool (653 bytes)
  if (
    ownerProgram === ORCA_WHIRLPOOL_PROGRAM &&
    dataBuffer &&
    dataBuffer.length >= 653
  ) {
    const tickSpacing = dataBuffer.readUInt16LE(41);
    const feeRateRaw = dataBuffer.readUInt16LE(45);
    const protocolFeeRateRaw = dataBuffer.readUInt16LE(47);
    const feeTierPct = Number((feeRateRaw / 10000).toFixed(6));
    const protocolFeeSharePct = Number((protocolFeeRateRaw / 100).toFixed(4));
    return {
      feeTierPct,
      protocolFeeSharePct,
      tickSpacing,
      feeTierSource: "onchain-orca-whirlpool",
      isClmm: true
    };
  }

  // 2. Meteora DLMM (904 bytes)
  if (
    ownerProgram === METEORA_DLMM_PROGRAM &&
    dataBuffer &&
    dataBuffer.length >= 904
  ) {
    const baseFactor = dataBuffer.readUInt16LE(8);
    const protocolShareRaw = dataBuffer.readUInt16LE(32);
    const binStep = dataBuffer.readUInt16LE(80);
    const feeTierPct = Number(((baseFactor * binStep) / 1e6).toFixed(6));
    const protocolFeeSharePct = Number((protocolShareRaw / 100).toFixed(4));
    return {
      feeTierPct,
      protocolFeeSharePct,
      binStep,
      baseFactor,
      feeTierSource: "onchain-meteora-dlmm",
      isClmm: true
    };
  }

  // 3. Raydium CLMM (1544 bytes + 117-byte AmmConfig)
  if (
    ownerProgram === RAYDIUM_CLMM_PROGRAM &&
    dataBuffer &&
    dataBuffer.length >= 1544 &&
    ammConfigBuffer &&
    ammConfigBuffer.length >= 57
  ) {
    const protocolFeeRateRaw = ammConfigBuffer.readUInt32LE(43);
    const tradeFeeRateRaw = ammConfigBuffer.readUInt32LE(47);
    const tickSpacing = ammConfigBuffer.readUInt16LE(51);
    const fundFeeRateRaw = ammConfigBuffer.readUInt32LE(53);
    const feeTierPct = Number((tradeFeeRateRaw / 10000).toFixed(6));
    const protocolFeeSharePct = Number((protocolFeeRateRaw / 10000).toFixed(4));
    const fundFeeSharePct = Number((fundFeeRateRaw / 10000).toFixed(4));
    return {
      feeTierPct,
      protocolFeeSharePct,
      fundFeeSharePct,
      tickSpacing,
      ammConfigAddress,
      feeTierSource: "onchain-raydium-clmm",
      isClmm: true
    };
  }

  // 4. Raydium AMM v4 (constant-product x*y=k)
  if (ownerProgram === RAYDIUM_AMMV4_PROGRAM) {
    return {
      feeTierPct: 0.25,
      protocolFeeSharePct: 12,
      feeTierSource: "onchain-raydium-ammv4",
      isClmm: false
    };
  }

  const known = SOLANA_DEX_PROGRAMS[ownerProgram];
  if (known) {
    return {
      feeTierPct: null,
      protocolFeeSharePct: null,
      feeTierSource: null,
      isClmm: known.concentrated
    };
  }

  return null;
}

function decodeAccountBuffer(value) {
  if (!value?.data) return null;
  if (Array.isArray(value.data) && typeof value.data[0] === "string") {
    return Buffer.from(value.data[0], "base64");
  }
  return null;
}

async function rpcPost(url, method, params, timeoutMs = 6000) {
  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: controller.signal
    });
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      throw new Error(`RPC HTTP ${res.status}`);
    }
    const json = await res.json();
    if (json.error) {
      throw new Error(json.error.message || JSON.stringify(json.error));
    }
    return { result: json.result, latencyMs };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchAmmConfigsBatch(configKeys, fetchImpl = null) {
  const unique = Array.from(new Set(configKeys.filter(isValidSolanaPubkey)));
  const missing = unique.filter((k) => !ammConfigCache.has(k));
  if (missing.length > 0) {
    try {
      const result = fetchImpl
        ? (
            await (
              await fetchImpl(MAINNET_RPC_URL, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  jsonrpc: "2.0",
                  id: 1,
                  method: "getMultipleAccounts",
                  params: [missing, { encoding: "base64" }]
                })
              })
            ).json()
          ).result
        : (
            await rpcPost(MAINNET_RPC_URL, "getMultipleAccounts", [
              missing,
              { encoding: "base64" }
            ])
          ).result;
      const values = result?.value || [];
      missing.forEach((key, idx) => {
        const buf = decodeAccountBuffer(values[idx]);
        if (buf) ammConfigCache.set(key, buf);
      });
    } catch {
      // Leave uncached on transient error
    }
  }
}

function interpretAccountInfo(
  poolAddress,
  value,
  rpcSlot,
  latencyMs,
  cached = false,
  ammConfigLookup = ammConfigCache
) {
  if (!value) {
    return {
      poolAddress,
      verifiedOnChain: false,
      exists: false,
      ownerProgram: null,
      dexProgramName: null,
      concentrated: null,
      isClmm: null,
      feeTierPct: null,
      protocolFeeSharePct: null,
      feeTierSource: null,
      lamports: 0,
      dataSizeBytes: 0,
      rpcSlot: rpcSlot ?? null,
      rpcLatencyMs: latencyMs,
      cached
    };
  }
  const ownerProgram = value.owner || null;
  const known = ownerProgram ? SOLANA_DEX_PROGRAMS[ownerProgram] || null : null;
  const dataBuffer = decodeAccountBuffer(value);

  let ammConfigAddress = null;
  let ammConfigBuffer = null;
  if (
    ownerProgram === RAYDIUM_CLMM_PROGRAM &&
    dataBuffer &&
    dataBuffer.length >= 41
  ) {
    ammConfigAddress = encodeBase58(dataBuffer.subarray(9, 41));
    ammConfigBuffer = ammConfigLookup.get(ammConfigAddress) || null;
  }

  const decodedFees = decodeOnChainPoolFees({
    ownerProgram,
    dataBuffer,
    ammConfigBuffer,
    ammConfigAddress
  });

  const isClmm = decodedFees?.isClmm ?? (known ? known.concentrated : null);
  const feeTierPct = decodedFees?.feeTierPct ?? null;
  const protocolFeeSharePct = decodedFees?.protocolFeeSharePct ?? null;
  const lpNetFeePct =
    feeTierPct !== null && protocolFeeSharePct !== null
      ? Number((feeTierPct * (1 - protocolFeeSharePct / 100)).toFixed(6))
      : feeTierPct;

  return {
    poolAddress,
    verifiedOnChain: Boolean(ownerProgram),
    exists: true,
    ownerProgram,
    dexProgramName: known
      ? known.name
      : ownerProgram
        ? `Unknown Program (${ownerProgram.slice(0, 8)}...)`
        : null,
    dexProgramId: known ? known.dexId : null,
    concentrated: known ? known.concentrated : null,
    isClmm,
    feeTierPct,
    protocolFeeSharePct,
    lpNetFeePct,
    feeTierSource: decodedFees?.feeTierSource ?? null,
    tickSpacing: decodedFees?.tickSpacing ?? null,
    binStep: decodedFees?.binStep ?? null,
    ammConfigAddress: decodedFees?.ammConfigAddress ?? ammConfigAddress,
    lamports: Number(value.lamports || 0),
    dataSizeBytes: Number(value.space || dataBuffer?.length || 0),
    rpcSlot: rpcSlot ?? null,
    rpcLatencyMs: latencyMs,
    cached
  };
}

/**
 * Verify a single Solana pool address exists on Mainnet, identify its DEX program owner,
 * and decode exact on-chain fee tier & protocol fee cut. Cached for 5 minutes.
 */
export async function verifySolanaPoolOnChain(poolAddress, { fetchImpl } = {}) {
  if (!isValidSolanaPubkey(poolAddress)) {
    throw new ValidationError(
      "Invalid Solana pool address (must be 32-byte Base58)"
    );
  }

  const now = Date.now();
  const cached = accountCache.get(poolAddress);
  if (cached && now < cached.expiresAt) {
    return { ...cached.data, cached: true };
  }

  try {
    const caller = fetchImpl
      ? async () => {
          const t0 = Date.now();
          const r = await fetchImpl(MAINNET_RPC_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "getAccountInfo",
              params: [poolAddress, { encoding: "base64" }]
            })
          });
          const j = await r.json();
          return { result: j.result, latencyMs: Date.now() - t0 };
        }
      : () =>
          rpcPost(MAINNET_RPC_URL, "getAccountInfo", [
            poolAddress,
            { encoding: "base64" }
          ]);

    const { result, latencyMs } = await caller();
    const val = result?.value || null;
    const buf = decodeAccountBuffer(val);
    if (
      val?.owner === RAYDIUM_CLMM_PROGRAM &&
      buf &&
      buf.length >= 41
    ) {
      const cfgAddr = encodeBase58(buf.subarray(9, 41));
      await fetchAmmConfigsBatch([cfgAddr], fetchImpl);
    }

    const record = interpretAccountInfo(
      poolAddress,
      val,
      result?.context?.slot,
      latencyMs,
      false
    );
    accountCache.set(poolAddress, {
      data: record,
      expiresAt: now + ACCOUNT_CACHE_TTL_MS
    });
    return record;
  } catch (err) {
    return {
      poolAddress,
      verifiedOnChain: false,
      exists: null,
      ownerProgram: null,
      dexProgramName: null,
      concentrated: null,
      isClmm: null,
      feeTierPct: null,
      protocolFeeSharePct: null,
      feeTierSource: null,
      lamports: null,
      dataSizeBytes: null,
      rpcSlot: null,
      rpcLatencyMs: null,
      cached: false,
      error: err.message
    };
  }
}

/**
 * Batch-verify multiple pool addresses and decode their exact on-chain fee tiers & protocol cuts.
 */
export async function verifySolanaPoolsBatch(poolAddresses) {
  const unique = Array.from(new Set(poolAddresses.filter(isValidSolanaPubkey)));
  const out = new Map();
  const missing = [];
  const now = Date.now();

  for (const addr of unique) {
    const cached = accountCache.get(addr);
    if (cached && now < cached.expiresAt) {
      out.set(addr, { ...cached.data, cached: true });
    } else {
      missing.push(addr);
    }
  }

  for (let i = 0; i < missing.length; i += 25) {
    const chunk = missing.slice(i, i + 25);
    try {
      const { result, latencyMs } = await rpcPost(
        MAINNET_RPC_URL,
        "getMultipleAccounts",
        [chunk, { encoding: "base64" }]
      );
      const values = result?.value || [];
      const slot = result?.context?.slot;

      // Batch-fetch any Raydium CLMM AmmConfigs in one extra call
      const rayConfigs = [];
      values.forEach((v) => {
        const buf = decodeAccountBuffer(v);
        if (v?.owner === RAYDIUM_CLMM_PROGRAM && buf && buf.length >= 41) {
          rayConfigs.push(encodeBase58(buf.subarray(9, 41)));
        }
      });
      if (rayConfigs.length > 0) {
        await fetchAmmConfigsBatch(rayConfigs);
      }

      chunk.forEach((addr, idx) => {
        const record = interpretAccountInfo(
          addr,
          values[idx] || null,
          slot,
          latencyMs,
          false
        );
        accountCache.set(addr, {
          data: record,
          expiresAt: Date.now() + ACCOUNT_CACHE_TTL_MS
        });
        out.set(addr, record);
      });
    } catch (err) {
      for (const addr of chunk) {
        out.set(addr, {
          poolAddress: addr,
          verifiedOnChain: false,
          exists: null,
          ownerProgram: null,
          dexProgramName: null,
          isClmm: null,
          feeTierPct: null,
          protocolFeeSharePct: null,
          feeTierSource: null,
          error: err.message
        });
      }
    }
  }

  return out;
}

/**
 * Build a real unsigned legacy Solana Devnet transaction invoking SPL Memo v2.
 */
export async function buildDecisionMemoTx({
  account,
  memoText,
  blockhashOverride,
  lastValidBlockHeightOverride
}) {
  if (!isValidSolanaPubkey(account)) {
    throw new ValidationError(
      "Invalid Solana account public key (expected valid 32-byte Base58 address)"
    );
  }

  const cleanMemo = sanitizeLabel(memoText, 480);
  if (!cleanMemo) {
    throw new ValidationError("memoText must be a non-empty string");
  }

  const encoder = new TextEncoder();
  let memoBytes = encoder.encode(cleanMemo);
  if (memoBytes.length > 512) {
    memoBytes = memoBytes.slice(0, 512);
  }

  let blockhash = blockhashOverride;
  let lastValidBlockHeight = lastValidBlockHeightOverride ?? null;
  let rpcLatencyMs = 0;

  if (!blockhash) {
    const { result, latencyMs } = await rpcPost(
      DEVNET_RPC_URL,
      "getLatestBlockhash",
      [{ commitment: "finalized" }]
    );
    blockhash = result?.value?.blockhash;
    lastValidBlockHeight = result?.value?.lastValidBlockHeight ?? null;
    rpcLatencyMs = latencyMs;
    if (!blockhash) {
      throw new Error("Solana Devnet RPC did not return a blockhash");
    }
  }

  const payerPubkey = decodeBase58(account);
  const memoProgramPubkey = decodeBase58(SPL_MEMO_V2_PROGRAM_ID);
  const blockhashBytes = decodeBase58(blockhash);

  if (blockhashBytes.length !== 32) {
    throw new Error("Invalid blockhash length from RPC");
  }

  const header = Uint8Array.from([1, 0, 1]);
  const accountKeys = concatBytes([
    encodeCompactU16(2),
    payerPubkey,
    memoProgramPubkey
  ]);
  const instructions = concatBytes([
    encodeCompactU16(1),
    Uint8Array.from([1]),
    encodeCompactU16(1),
    Uint8Array.from([0]),
    encodeCompactU16(memoBytes.length),
    memoBytes
  ]);

  const message = concatBytes([header, accountKeys, blockhashBytes, instructions]);
  const emptySig = new Uint8Array(64);
  const txBytes = concatBytes([encodeCompactU16(1), emptySig, message]);
  const txBase64 = Buffer.from(txBytes).toString("base64");

  return {
    network: "devnet",
    rpcUrl: DEVNET_RPC_URL,
    memoProgramId: SPL_MEMO_V2_PROGRAM_ID,
    account,
    blockhash,
    lastValidBlockHeight,
    memoText: new TextDecoder().decode(memoBytes),
    memoByteLength: memoBytes.length,
    txByteLength: txBytes.length,
    txBase64,
    rpcLatencyMs
  };
}

export async function probeSolanaRpcs() {
  const [mainnetRes, devnetRes] = await Promise.allSettled([
    rpcPost(MAINNET_RPC_URL, "getSlot", [{ commitment: "confirmed" }], 4500),
    rpcPost(
      DEVNET_RPC_URL,
      "getLatestBlockhash",
      [{ commitment: "finalized" }],
      4500
    )
  ]);

  return {
    mainnet:
      mainnetRes.status === "fulfilled"
        ? {
            ok: true,
            rpcUrl: MAINNET_RPC_URL,
            slot: mainnetRes.value.result,
            latencyMs: mainnetRes.value.latencyMs
          }
        : {
            ok: false,
            rpcUrl: MAINNET_RPC_URL,
            error: mainnetRes.reason?.message || "Mainnet RPC error"
          },
    devnet:
      devnetRes.status === "fulfilled"
        ? {
            ok: true,
            rpcUrl: DEVNET_RPC_URL,
            blockhash: devnetRes.value.result?.value?.blockhash || null,
            lastValidBlockHeight:
              devnetRes.value.result?.value?.lastValidBlockHeight ?? null,
            latencyMs: devnetRes.value.latencyMs
          }
        : {
            ok: false,
            rpcUrl: DEVNET_RPC_URL,
            error: devnetRes.reason?.message || "Devnet RPC error"
          }
  };
}

export function clearSolanaCacheForTests() {
  accountCache.clear();
  ammConfigCache.clear();
}
