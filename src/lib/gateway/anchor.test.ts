import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error: plain JavaScript module of the gateway, no type declarations.
import { MIN_BALANCE, anchorText, anchorTransaction, isAnchorBody, largestUtxo, parseAnchor } from "../../../gateway/anchor.mjs";

const sdkDir = join(__dirname, "../../../public/vendor/kaspa");

describe("relay anchors on chain (gateway)", () => {
  const entry = { root: "ab".repeat(32), count: 3, at: 1794355000000 };

  it("names the batch in the payload and reads it back", () => {
    const hex = Buffer.from(anchorText(entry), "utf8").toString("hex");
    expect(parseAnchor(hex)).toEqual(entry);
    expect(parseAnchor(Buffer.from("kasette:comment:1:x").toString("hex"))).toBeNull();
  });

  it("spends the largest output back to the node, minus the fee, with the batch as payload", async () => {
    const kaspa = await import(pathToFileURL(join(sdkDir, "kaspa.js")).href);
    await kaspa.default({ module_or_path: readFileSync(join(sdkDir, "kaspa_bg.wasm")) });
    const key = new kaspa.PrivateKey("b7e151628aed2a6abf7158809cf4f3c762e7160f38b4da56a784d9045190cfef");
    const utxos = [100_000_000, 300_000_000].map((amount, i) => ({
      outpoint: { transactionId: String(i + 1).repeat(64), index: 0 },
      utxoEntry: { amount: String(amount), blockDaaScore: "1" },
    }));
    const utxo = largestUtxo(utxos);
    expect(utxo.utxoEntry.amount).toBe("300000000");
    const built = anchorTransaction(kaspa, { key, network: "mainnet", utxo, text: anchorText(entry) });
    const tx = built.body.transaction;
    expect(tx.inputs).toHaveLength(1);
    expect(tx.inputs[0].previousOutpoint.transactionId).toBe("2".repeat(64));
    expect(tx.inputs[0].signatureScript).toMatch(/^[0-9a-f]+$/);
    expect(tx.outputs).toHaveLength(1);
    expect(BigInt(tx.outputs[0].amount) + built.fee).toBe(300_000_000n);
    expect(built.fee).toBeGreaterThanOrEqual(200_000n);
    expect(built.fee).toBeLessThan(1_000_000n);
    expect(parseAnchor(tx.payload)).toEqual(entry);
    // The id the API must answer with (a server that drops the payload answers another one).
    expect(built.id).toMatch(/^[0-9a-f]{64}$/);
    // Peers relay only anchors.
    expect(isAnchorBody(built.body)).toBe(true);
    expect(isAnchorBody({ transaction: { ...tx, payload: Buffer.from("kasette:comment:1:x").toString("hex") } })).toBe(false);
    // Too small to pay for itself: nothing is built.
    const dust = { ...utxo, utxoEntry: { amount: String(MIN_BALANCE - 1n), blockDaaScore: "1" } };
    expect(anchorTransaction(kaspa, { key, network: "mainnet", utxo: dust, text: anchorText(entry) })).toBeNull();
  });
});
