import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeBase58,
  encodeBase58,
  isValidSolanaPubkey,
  buildDecisionMemoTx,
  decodeOnChainPoolFees,
  verifySolanaPoolOnChain,
  verifySolanaPoolsBatch,
  probeSolanaRpcs,
  SPL_MEMO_V2_PROGRAM_ID,
  ORCA_WHIRLPOOL_PROGRAM,
  METEORA_DLMM_PROGRAM,
  RAYDIUM_CLMM_PROGRAM,
  RAYDIUM_AMMV4_PROGRAM,
  ValidationError,
  clearSolanaCacheForTests
} from "../src/solanaRpc.mjs";

const SOL_MINT = "So11111111111111111111111111111111111111112";
const ORCA_SOL_USDC = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
const RAYDIUM_CLMM_SOL_USDC = "3ucNos4NbumPLZNWztqGHNFFgkHeRMBQAVemeeomsUxv";

test("18. Base58 encode/decode round-trip and pubkey validation", () => {
  const bytes = decodeBase58(SOL_MINT);
  assert.equal(bytes.length, 32);
  assert.equal(encodeBase58(bytes), SOL_MINT);

  assert.equal(isValidSolanaPubkey(SOL_MINT), true);
  assert.equal(isValidSolanaPubkey(SPL_MEMO_V2_PROGRAM_ID), true);
  assert.equal(isValidSolanaPubkey("not-a-pubkey"), false);
  assert.equal(isValidSolanaPubkey("0OIl" + "1".repeat(30)), false); // forbidden Base58 chars
  assert.equal(isValidSolanaPubkey("11111"), false); // too short
});

test("19. buildDecisionMemoTx rejects invalid Solana pubkey with ValidationError", async () => {
  await assert.rejects(
    () =>
      buildDecisionMemoTx({
        account: "invalid-wallet-000",
        memoText: "RangeMath|SOL/USDC|Orca|RNG:50-70|FEE:$12|IL:$-4|NET:$8",
        blockhashOverride: SOL_MINT
      }),
    ValidationError
  );
});

test("20. buildDecisionMemoTx builds valid Base64 legacy transaction invoking SPL Memo v2", async () => {
  const memo = "RangeMath|SOL/USDC|Orca|RNG:50.00-70.00|FEE:$42.10|IL:$-12.00|NET:$30.10";
  const txObj = await buildDecisionMemoTx({
    account: ORCA_SOL_USDC,
    memoText: memo,
    blockhashOverride: SOL_MINT,
    lastValidBlockHeightOverride: 123456
  });

  assert.equal(txObj.network, "devnet");
  assert.equal(txObj.memoProgramId, SPL_MEMO_V2_PROGRAM_ID);
  assert.equal(txObj.memoText, memo);

  const wire = Buffer.from(txObj.txBase64, "base64");
  // sig count = 1, followed by 64 zero bytes
  assert.equal(wire[0], 1);
  for (let i = 1; i <= 64; i++) {
    assert.equal(wire[i], 0);
  }
  // Message header [1, 0, 1]
  assert.equal(wire[65], 1);
  assert.equal(wire[66], 0);
  assert.equal(wire[67], 1);
  // 2 account keys
  assert.equal(wire[68], 2);
  const key0 = encodeBase58(wire.subarray(69, 101));
  const key1 = encodeBase58(wire.subarray(101, 133));
  assert.equal(key0, ORCA_SOL_USDC);
  assert.equal(key1, SPL_MEMO_V2_PROGRAM_ID);
  // Blockhash
  const bh = encodeBase58(wire.subarray(133, 165));
  assert.equal(bh, SOL_MINT);
  // Instruction count = 1, programIdIndex = 1, 1 account idx = 0
  assert.equal(wire[165], 1);
  assert.equal(wire[166], 1);
  assert.equal(wire[167], 1);
  assert.equal(wire[168], 0);
});

test("21. verifySolanaPoolOnChain maps DEX owner program and caches result", async () => {
  clearSolanaCacheForTests();
  let calls = 0;
  const mockFetch = async () => {
    calls += 1;
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: {
          context: { slot: 310000000 },
          value: {
            owner: "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK",
            lamports: 2467571305,
            space: 1544
          }
        }
      }),
      { status: 200 }
    );
  };

  const first = await verifySolanaPoolOnChain(RAYDIUM_CLMM_SOL_USDC, {
    fetchImpl: mockFetch
  });
  const second = await verifySolanaPoolOnChain(RAYDIUM_CLMM_SOL_USDC, {
    fetchImpl: mockFetch
  });

  assert.equal(first.verifiedOnChain, true);
  assert.equal(first.dexProgramName, "Raydium CLMM");
  assert.equal(first.concentrated, true);
  assert.equal(first.cached, false);
  assert.equal(second.cached, true);
  assert.equal(calls, 1);
});

test("22. Live Solana Mainnet getAccountInfo + Devnet getLatestBlockhash smoke test", async () => {
  clearSolanaCacheForTests();
  const [poolCheck, probes] = await Promise.all([
    verifySolanaPoolOnChain(ORCA_SOL_USDC),
    probeSolanaRpcs()
  ]);

  assert.equal(poolCheck.verifiedOnChain, true);
  assert.equal(poolCheck.dexProgramName, "Orca Whirlpool");
  assert.equal(poolCheck.feeTierPct, 0.04);
  assert.equal(poolCheck.protocolFeeSharePct, 13);
  assert.equal(poolCheck.feeTierSource, "onchain-orca-whirlpool");
  assert.equal(poolCheck.isClmm, true);
  assert.equal(probes.mainnet.ok, true);
  assert.ok(probes.mainnet.slot > 0);
  assert.equal(probes.devnet.ok, true);
  assert.ok(isValidSolanaPubkey(probes.devnet.blockhash));
});

test("22b. decodeOnChainPoolFees decodes Orca, Meteora DLMM, Raydium CLMM & AMM v4 buffers", () => {
  const orcaBuf = Buffer.alloc(653);
  orcaBuf.writeUInt16LE(4, 41);
  orcaBuf.writeUInt16LE(400, 45);
  orcaBuf.writeUInt16LE(1300, 47);
  const orca = decodeOnChainPoolFees({ ownerProgram: ORCA_WHIRLPOOL_PROGRAM, dataBuffer: orcaBuf });
  assert.equal(orca.feeTierPct, 0.04);
  assert.equal(orca.protocolFeeSharePct, 13);
  assert.equal(orca.feeTierSource, "onchain-orca-whirlpool");
  assert.equal(orca.isClmm, true);

  const metBuf = Buffer.alloc(904);
  metBuf.writeUInt16LE(10000, 8);
  metBuf.writeUInt16LE(1000, 32);
  metBuf.writeUInt16LE(4, 80);
  const met = decodeOnChainPoolFees({ ownerProgram: METEORA_DLMM_PROGRAM, dataBuffer: metBuf });
  assert.equal(met.feeTierPct, 0.04);
  assert.equal(met.protocolFeeSharePct, 10);
  assert.equal(met.feeTierSource, "onchain-meteora-dlmm");
  assert.equal(met.isClmm, true);

  const rayPool = Buffer.alloc(1544);
  const rayCfg = Buffer.alloc(117);
  rayCfg.writeUInt32LE(120000, 43);
  rayCfg.writeUInt32LE(400, 47);
  rayCfg.writeUInt16LE(1, 51);
  rayCfg.writeUInt32LE(40000, 53);
  const ray = decodeOnChainPoolFees({
    ownerProgram: RAYDIUM_CLMM_PROGRAM,
    dataBuffer: rayPool,
    ammConfigBuffer: rayCfg
  });
  assert.equal(ray.feeTierPct, 0.04);
  assert.equal(ray.protocolFeeSharePct, 12);
  assert.equal(ray.feeTierSource, "onchain-raydium-clmm");
  assert.equal(ray.isClmm, true);

  const ammv4 = decodeOnChainPoolFees({ ownerProgram: RAYDIUM_AMMV4_PROGRAM });
  assert.equal(ammv4.feeTierPct, 0.25);
  assert.equal(ammv4.protocolFeeSharePct, 12);
  assert.equal(ammv4.isClmm, false);
});

test("22c. Live Mainnet batch decoding verifies Orca 0.04%/13%, Meteora 0.04%/10%, Raydium CLMM 0.04%/12%", async () => {
  clearSolanaCacheForTests();
  const map = await verifySolanaPoolsBatch([
    ORCA_SOL_USDC,
    "5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6",
    RAYDIUM_CLMM_SOL_USDC
  ]);
  const orca = map.get(ORCA_SOL_USDC);
  const met = map.get("5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6");
  const ray = map.get(RAYDIUM_CLMM_SOL_USDC);

  assert.equal(orca.feeTierPct, 0.04);
  assert.equal(orca.protocolFeeSharePct, 13);
  assert.equal(met.feeTierPct, 0.04);
  assert.equal(met.protocolFeeSharePct, 10);
  assert.equal(ray.feeTierPct, 0.04);
  assert.equal(ray.protocolFeeSharePct, 12);
  assert.equal(ray.feeTierSource, "onchain-raydium-clmm");
});
