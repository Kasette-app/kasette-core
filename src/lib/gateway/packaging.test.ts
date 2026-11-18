import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

/** The gateway's own modules that server.mjs loads ("./town.mjs" → "town.mjs"). */
const imported = [...read("gateway/server.mjs").matchAll(/from "\.\/([\w-]+\.mjs)"/g)].map((m) => m[1]!);

describe("the node's packaging", () => {
  it("finds the modules the server imports", () => {
    expect(imported).toEqual(expect.arrayContaining(["relay.mjs", "town.mjs", "ws.mjs"]));
  });

  // A module left out of either list is a node that crashes at start, only seen once deployed.
  it("copies every one of them into the node's Docker image", () => {
    const dockerfile = read("node/Dockerfile");
    for (const f of ["server.mjs", ...imported]) expect(dockerfile, f).toContain(`gateway/${f}`);
  });

  it("puts every one of them in the package friends download", () => {
    const pack = read("scripts/pack-node.mjs");
    for (const f of ["server.mjs", ...imported]) expect(pack, f).toContain(`"${f}"`);
  });

  it("backs up what K7 Town keeps", () => {
    expect(read("node/backup.ps1")).toContain('"town.json"');
  });
});
