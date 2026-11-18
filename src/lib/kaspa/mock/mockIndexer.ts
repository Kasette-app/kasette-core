import type { KaspaIndexer } from "../providers";
import { mockDaaScore } from "./clock";
import { readLedger } from "./ledger";
import { sleep } from "./storage";

export const mockIndexer: KaspaIndexer = {
  kind: "mock",

  async getPayments(owner) {
    await sleep(200);
    return readLedger().payments.filter((p) => p.from === owner);
  },

  async getDaaScore() {
    return mockDaaScore();
  },
};
