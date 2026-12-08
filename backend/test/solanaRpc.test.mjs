import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeBase58,
  encodeBase58,
  isValidSolanaPubkey,
  buildDecisionMemoTx,
  verifySolanaPoolOnChain,
  probeSolanaRpcs,
  SPL_MEMO_V2_PROGRAM_ID,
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
  assert.equal(probes.mainnet.ok, true);
  assert.ok(probes.mainnet.slot > 0);
  assert.equal(probes.devnet.ok, true);
  assert.ok(isValidSolanaPubkey(probes.devnet.blockhash));
});
