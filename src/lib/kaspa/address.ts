/**
 * Kaspa addresses, whichever network the build targets.
 *
 * `kaspatest:` on testnet-10, `kaspa:` on mainnet — same key, different prefix.
 * Everything that validates an address goes through here so that switching
 * NEXT_PUBLIC_KASPA_NETWORK does not leave a quiet `kaspatest:` check behind.
 */
import { NETWORK } from "@/config/constants";

export const ADDRESS_PREFIX = NETWORK === "mainnet" ? "kaspa" : "kaspatest";

/** A full P2PK address: prefix, then 61–63 characters. */
export const ADDRESS_RE = new RegExp(`^${ADDRESS_PREFIX}:[a-z0-9]{61,63}$`);

export const isAddress = (value: string | null | undefined): boolean => Boolean(value && ADDRESS_RE.test(value.trim()));

/** The same key on the other network, for cross-checks and messages. */
export const otherPrefix = NETWORK === "mainnet" ? "kaspatest" : "kaspa";
