import { describe, expect, it } from "vitest";
import { BackupError, openBackup, sealBackup } from "./backup";

describe("key backup", () => {
  const content = { owner: "kaspatest:qme", messageKeys: { pub: "PUB", priv: "PRIV" }, sessionKey: "ab".repeat(32) };
  it("restores with the right password, and hides the keys", async () => {
    const file = await sealBackup(content, "un long mot de passe");
    expect(file).not.toContain("PRIV");
    expect(await openBackup(file, "un long mot de passe")).toEqual(content);
  });
  it("refuses a wrong password or another file", async () => {
    const file = await sealBackup(content, "bon");
    await expect(openBackup(file, "mauvais")).rejects.toThrow(BackupError);
    await expect(openBackup("{}", "bon")).rejects.toThrow("isn't a Kasette backup");
  });
  it("keeps track keys tied to their chain registration", async () => {
    const withReleases = {
      ...content,
      releases: [{ txId: "a".repeat(64), title: "Silas ENG", keys: { 0: "K0", 1: "K1" } as Record<number, string> }],
    };
    const file = await sealBackup(withReleases, "un long mot de passe");
    const opened = await openBackup(file, "un long mot de passe");
    expect(opened.releases?.[0]?.txId).toBe("a".repeat(64));
    expect(opened.releases?.[0]?.keys).toEqual({ 0: "K0", 1: "K1" });
  });
});
