import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearApiCache, fullTransactions } from "./chain";

const tx = (id: string) => ({ transaction_id: id });

describe("fullTransactions", () => {
  beforeEach(() => {
    clearApiCache();
    vi.unstubAllGlobals();
  });

  it("reads every page, not only the first 500", async () => {
    const pages = [
      Array.from({ length: 500 }, (_, i) => tx(`a${i}`)),
      Array.from({ length: 12 }, (_, i) => tx(`b${i}`)),
    ];
    const fetchMock = vi.fn(async (url: string) => {
      const offset = Number(new URL(url).searchParams.get("offset"));
      return { ok: true, json: async () => (offset === 0 ? pages[0] : pages[1]) } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    const all = await fullTransactions("kaspatest:abc");

    expect(all).toHaveLength(512);
    expect(all[0]).toEqual({ transaction_id: "a0" });
    expect(all.at(-1)).toEqual({ transaction_id: "b11" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("stops on a short first page", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => [tx("only")] }) as Response);
    vi.stubGlobal("fetch", fetchMock);

    const all = await fullTransactions("kaspatest:abc");

    expect(all).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
