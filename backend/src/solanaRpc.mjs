/**
 * Solana On-Chain Pool Program Verifier & Devnet SPL Memo v2 Transaction Builder
 * AlphaRail Studio — RangeMath
 */

import { sanitizeLabel } from "./sanitize.mjs";

export const MAINNET_RPC_URL =
  process.env.SOLANA_MAINNET_RPC_URL || "https://api.mainnet-beta.solana.com";
export const DEVNET_RPC_URL =
  process.env.SOLANA_DEVNET_RPC_URL || "https://api.devnet.solana.com";

export const SPL_MEMO_V2_PROGRAM_ID =
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";

export const SOLANA_DEX_PROGRAMS = {
  CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK: {
    name: "Raydium CLMM",
    dexId: "raydium-clmm",
    concentrated: true
  },
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8": {
    name: "Raydium AMM v4",
    dexId: "raydium",
    concentrated: false
  },
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: {
    name: "Raydium CPMM",
    dexId: "raydium-cpmm",
    concentrated: false
  },
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: {
    name: "Orca Whirlpool",
    dexId: "orca",
    concentrated: true
  },
  LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo: {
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

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "ValidationError";
    this.statusCode = 400;
  }
}

/**
 * Decode a Base58 string to Uint8Array. Throws ValidationError on invalid chars.
 * @param {string} input
 * @returns {Uint8Array}
 */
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
  const result = new Uint8Array(leadingZeros + bytes.length - (bytes.length === 1 && bytes[0] === 0 ? 1 : 0));
  // Handle pure "1"s or non-zero tail carefully
  if (bytes.length === 1 && bytes[0] === 0) {
    return new Uint8Array(leadingZeros);
  }
  for (let k = 0; k < bytes.length; k++) {
    result[result.length - 1 - k] = bytes[k];
  }
  return result;
}

/**
 * Encode Uint8Array into Base58 string.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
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

/**
 * Check if a string is a valid 32-byte Solana Base58 public key.
 * @param {unknown} addr
 * @returns {boolean}
 */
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

function interpretAccountInfo(poolAddress, value, rpcSlot, latencyMs, cached = false) {
  if (!value) {
    return {
      poolAddress,
      verifiedOnChain: false,
      exists: false,
      ownerProgram: null,
      dexProgramName: null,
      concentrated: null,
      lamports: 0,
      dataSizeBytes: 0,
      rpcSlot: rpcSlot ?? null,
      rpcLatencyMs: latencyMs,
      cached
    };
  }
  const ownerProgram = value.owner || null;
  const known = ownerProgram ? SOLANA_DEX_PROGRAMS[ownerProgram] || null : null;
  return {
    poolAddress,
    verifiedOnChain: Boolean(ownerProgram),
    exists: true,
    ownerProgram,
    dexProgramName: known ? known.name : ownerProgram ? `Unknown Program (${ownerProgram.slice(0, 8)}...)` : null,
    dexProgramId: known ? known.dexId : null,
    concentrated: known ? known.concentrated : null,
    lamports: Number(value.lamports || 0),
    dataSizeBytes: Number(value.space || 0),
    rpcSlot: rpcSlot ?? null,
    rpcLatencyMs: latencyMs,
    cached
  };
}

/**
 * Verify a single Solana pool address exists on Mainnet and identify its DEX program owner.
 * Cached for 5 minutes.
 */
export async function verifySolanaPoolOnChain(poolAddress, { fetchImpl } = {}) {
  if (!isValidSolanaPubkey(poolAddress)) {
    throw new ValidationError("Invalid Solana pool address (must be 32-byte Base58)");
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
              params: [poolAddress, { encoding: "base64", dataSlice: { offset: 0, length: 0 } }]
            })
          });
          const j = await r.json();
          return { result: j.result, latencyMs: Date.now() - t0 };
        }
      : () =>
          rpcPost(MAINNET_RPC_URL, "getAccountInfo", [
            poolAddress,
            { encoding: "base64", dataSlice: { offset: 0, length: 0 } }
          ]);

    const { result, latencyMs } = await caller();
    const record = interpretAccountInfo(
      poolAddress,
      result?.value || null,
      result?.context?.slot,
      latencyMs,
      false
    );
    accountCache.set(poolAddress, { data: record, expiresAt: now + ACCOUNT_CACHE_TTL_MS });
    return record;
  } catch (err) {
    return {
      poolAddress,
      verifiedOnChain: false,
      exists: null,
      ownerProgram: null,
      dexProgramName: null,
      concentrated: null,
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
 * Batch-verify multiple pool addresses in 1-2 Solana Mainnet RPC calls using getMultipleAccounts.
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

  for (let i = 0; i < missing.length; i += 50) {
    const chunk = missing.slice(i, i + 50);
    try {
      const { result, latencyMs } = await rpcPost(MAINNET_RPC_URL, "getMultipleAccounts", [
        chunk,
        { encoding: "base64", dataSlice: { offset: 0, length: 0 } }
      ]);
      const values = result?.value || [];
      const slot = result?.context?.slot;
      chunk.forEach((addr, idx) => {
        const record = interpretAccountInfo(addr, values[idx] || null, slot, latencyMs, false);
        accountCache.set(addr, { data: record, expiresAt: Date.now() + ACCOUNT_CACHE_TTL_MS });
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
          error: err.message
        });
      }
    }
  }

  return out;
}

/**
 * Build a real unsigned legacy Solana Devnet transaction invoking SPL Memo v2.
 * Pure JS (zero external dependencies). Strictly validates Base58 pubkey.
 *
 * @param {{
 *   account: string,
 *   memoText: string,
 *   blockhashOverride?: string,
 *   lastValidBlockHeightOverride?: number
 * }} params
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

  // Legacy Message:
  // Header: [numRequiredSignatures=1, numReadonlySignedAccounts=0, numReadonlyUnsignedAccounts=1]
  const header = Uint8Array.from([1, 0, 1]);
  const accountKeys = concatBytes([
    encodeCompactU16(2),
    payerPubkey,
    memoProgramPubkey
  ]);
  const instructions = concatBytes([
    encodeCompactU16(1), // 1 instruction
    Uint8Array.from([1]), // programIdIndex = 1 (MemoSq4...)
    encodeCompactU16(1), // 1 account index
    Uint8Array.from([0]), // account 0 = signer/payer
    encodeCompactU16(memoBytes.length),
    memoBytes
  ]);

  const message = concatBytes([header, accountKeys, blockhashBytes, instructions]);

  // Legacy Transaction wire format: compact_u16(1) + 64-byte zero signature + message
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

/**
 * Live RPC probes for Mainnet + Devnet health telemetry (/api/judge-trace).
 */
export async function probeSolanaRpcs() {
  const [mainnetRes, devnetRes] = await Promise.allSettled([
    rpcPost(MAINNET_RPC_URL, "getSlot", [{ commitment: "confirmed" }], 4500),
    rpcPost(DEVNET_RPC_URL, "getLatestBlockhash", [{ commitment: "finalized" }], 4500)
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
}
