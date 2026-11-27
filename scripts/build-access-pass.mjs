/**
 * Compiles covenants/access_pass.sil with silverc into the template the site
 * fills in (src/lib/kaspa/testnet/access-pass-template-v4.json). The treasury
 * key is a placeholder replaced in the browser by the key of
 * NEXT_PUBLIC_KASETTE_PAY_ADDRESS; the state (owner, tier, expires) is spliced
 * between prefix and suffix. Prices must match TIERS (src/config/constants.ts).
 *
 *   SILVERC=path/to/silverc node scripts/build-access-pass.mjs
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const silverc = process.env.SILVERC ?? "silverc";
// Standard, Lossless (Hi-Fi, no longer sold), Hi-Res (sold as "CD / Studio"), in KAS.
// v4 (Nov. 2026): about 4 € and 8 € at 0.0262 €/KAS. v3 was 125 / 175 / 225.
const PRICES = [150, 225, 300].map((kas) => kas * 100_000_000);
const PERIOD = 30 * 24 * 3600 * 10; // 30 days of DAA score
const TREASURY_PLACEHOLDER = "02".repeat(32);
const bytes = (hex) => [...Buffer.from(hex, "hex")];

const dir = mkdtempSync(join(tmpdir(), "access-pass-"));
const ctor = join(dir, "ctor.json");
const out = join(dir, "out.json");
writeFileSync(
  ctor,
  JSON.stringify([
    { kind: "bytes", value: bytes(TREASURY_PLACEHOLDER) },
    ...PRICES.map((value) => ({ kind: "int", value })),
    { kind: "int", value: PERIOD },
    { kind: "bytes", value: bytes("03".repeat(32)) },
    { kind: "int", value: 1 },
    { kind: "int", value: 500_000_000 },
  ]),
);
execFileSync(silverc, ["covenants/access_pass.sil", "--ctor", ctor, "-o", out], { stdio: "inherit" });

const contract = JSON.parse(readFileSync(out, "utf8")).contracts.AccessPass;
const code = Buffer.from(contract.compiled.bytecode).toString("hex");
const { offset, len } = contract.compiled.state_span;
const prefix = code.slice(0, offset * 2);
const suffix = code.slice((offset + len) * 2);
if (suffix.split(`20${TREASURY_PLACEHOLDER}`).length !== 2) throw new Error("treasury placeholder not found exactly once");

const template = {
  source: "covenants/access_pass.sil",
  prices: PRICES,
  period: PERIOD,
  prefix,
  suffix,
  treasuryPlaceholder: TREASURY_PLACEHOLDER,
  dispatch: Object.fromEntries(Object.entries(contract.entries).map(([name, e]) => [name, e.dispatch_tag])),
};
writeFileSync("src/lib/kaspa/testnet/access-pass-template-v4.json", JSON.stringify(template, null, 2) + "\n");
console.log(`template: ${(prefix.length + suffix.length) / 2 + len} bytes`);
