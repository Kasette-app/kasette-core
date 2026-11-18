import type { KaspaAddress, KaspaNetwork, Tier } from "@/lib/kaspa/types";

/** Product name: rename the app here. */
export const APP = {
  name: "Kasette",
  tagline: "Musique indépendante, écoutée et payée à la source",
  description:
    "Kasette : écoute des artistes indépendants en entier, sans pub ni pistage. Gratuit pendant la construction de l'abonnement.",
} as const;

/**
 * The Kaspa network this build talks to. `NEXT_PUBLIC_KASPA_NETWORK=mainnet`
 * moves the whole app — addresses, API, explorer — without touching the
 * providers: `KASPA_MODE` still says whether the app is on chain at all.
 */
export const NETWORK: KaspaNetwork = process.env.NEXT_PUBLIC_KASPA_NETWORK === "mainnet" ? "mainnet" : "testnet-10";

export const MAINNET = NETWORK === "mainnet";

/** Read-only REST API of the network above, CORS open. */
export const KASPA_API_URL = MAINNET ? "https://api.kaspa.org" : "https://api-tn10.kaspa.org";
/** A transaction page is `${KASPA_EXPLORER_URL}/transactions/<txId>`. */
export const KASPA_EXPLORER_URL = MAINNET ? "https://explorer.kaspa.org" : "https://tn10.kaspa.stream";

/** Kept for the modules that still name the testnet explicitly. */
export const TESTNET_API_URL = KASPA_API_URL;
export const TESTNET_EXPLORER_URL = KASPA_EXPLORER_URL;
export const TESTNET_FAUCET_URL = "https://faucet-tn10.kaspanet.io/";

/**
 * Free access: while subscriptions are being built, every listener plays every
 * title in full in standard quality (higher qualities are "under construction"),
 * and comments and messages are relayed for free. The subscription code stays
 * in place; NEXT_PUBLIC_FREE_ACCESS=0 restores the paid rules. The key gateway
 * follows the same rule (KASETTE_FREE_ACCESS in gateway/server.mjs).
 */
export const FREE_ACCESS = process.env.NEXT_PUBLIC_FREE_ACCESS !== "0";

/** Subscriptions are on sale, on testnet and on mainnet (priced in KAS), unless access is free. */
export const SELLING_OPEN = !FREE_ACCESS;

/**
 * IPFS gateways the player streams pinned audio from, tried in order
 * (src/data/ipfs-audio.json, filled by scripts/pin-fluxdrive.mjs). Any public
 * gateway serves a pinned CID; they rate-limit, hence several.
 * NEXT_PUBLIC_IPFS_GATEWAYS: comma-separated list.
 */
export const IPFS_GATEWAYS: string[] = (process.env.NEXT_PUBLIC_IPFS_GATEWAYS || "https://w3s.link,https://4everland.io,https://ipfs.io")
  .split(",")
  .map((g) => g.trim().replace(/\/$/, ""))
  .filter(Boolean);

/** Kaspa produces 10 blocks per second since Crescendo. */
export const BLOCKS_PER_SECOND = 10;

/** Length of one subscription period. */
export const SUBSCRIPTION_DAYS = 30;
export const DAY_MS = 24 * 60 * 60 * 1000;

/** Below this many days left, the pass shows as "expiring soon". */
export const EXPIRING_SOON_DAYS = 3;

/**
 * Comments, messages and profile updates are included in the subscription:
 * the Kasette nodes relay them, signed instead of paid (lib/gateway/relay.ts),
 * up to RELAY_MONTHLY per month. No KAS needs to stay on the wallet for them.
 */
export const RELAY_MONTHLY = { STANDARD: 500, HIRES: 2000 } as const;

/**
 * Reference exchange rate (US$ per KAS), only to show an indicative price in
 * dollars: what a listener pays is the KAS price, compiled into the AccessPass
 * covenant (scripts/build-access-pass.mjs, v4). 10 Nov. 2026: about $0.0285.
 * Update it when the market moves; KAS prices only change with a new covenant.
 */
export const KAS_USD_RATE = 0.0285;


/** Dollar price → whole KAS at the reference rate. */
export const kasForUsd = (usd: number) => Math.round(usd / KAS_USD_RATE);
/** KAS price → its indicative dollar value at the reference rate. */
export const usdForKas = (kas: number) => kas * KAS_USD_RATE;

/**
 * Requests ("pokes") after which Kasette's X account invites a missing
 * artist publicly. The shared counter needs a backend or an on-chain
 * registry; the prototype only keeps the listener's own requests.
 */
export const ARTIST_INVITE_THRESHOLD = 50;

/**
 * Kasette's commission on each subscription. The rest goes to the artists
 * the subscriber actually listened to during the period (user-centric
 * model), in proportion to listening time. Major platforms keep about 30 %.
 * 5 % assumes egress-free hosting for audio (Flux, see KASETTE_ROADMAP.md
 * phase 8): to confirm with a load test before announcing it.
 */
export const KASETTE_FEE_RATE = 0.05;
/**
 * The network's share of each subscription (comité d'écoute, DAO treasury,
 * hosts, curators), always taken: 80 % to artists, 15 % network (DAO), 5 % Kasette (development).
 * The comité votes how it is split; until then it waits in the DAO treasury.
 */
export const NETWORK_SHARE_RATE = 0.15;

/** Seconds of a locked track a non-subscriber can hear. */
export const PREVIEW_SECONDS = 30;

/** Confirmations the mock wallet waits for before minting the AccessPass. */
export const CONFIRMATIONS_REQUIRED = 10;

/** Balance of a freshly created mock wallet, and what the faucet adds. */
export const MOCK_WALLET_START_KAS = 1000;
export const MOCK_FAUCET_KAS = 500;

/**
 * Address of the subscription covenant (where payments go). Until the
 * AccessPass covenant is deployed (phase 3), testnet payments go to a plain
 * Kasette address set in NEXT_PUBLIC_KASETTE_PAY_ADDRESS (a public address,
 * not a secret). The placeholder is only used by the mock.
 */
export const SUBSCRIPTION_COVENANT_ADDRESS: KaspaAddress =
  process.env.NEXT_PUBLIC_KASETTE_PAY_ADDRESS || (MAINNET ? "" : "kaspatest:qrkasette7sub5crptn7cvnant7accesspass7pl4cehldr000000000000");

export type TierConfig = {
  id: Tier;
  label: string;
  /** Audio quality as marketed (technical: shown to artists and in tooltips). */
  quality: string;
  /** The same in listeners' words, without figures. */
  plain: string;
  /** Short form for badges in lists. */
  short: string;
  /** One line a listener understands. */
  plainHint: string;
  format: string;
  /** What the tier unlocks. */
  access: string;
  /** Indicative value in US dollars of priceKas at KAS_USD_RATE: what listeners see. */
  priceUsd: number;
  /** Price actually paid, in KAS: must match the covenant (scripts/build-access-pass.mjs). */
  priceKas: number;
  /** Ordering: a pass of rank n unlocks tracks requiring rank ≤ n. */
  rank: number;
  perks: string[];
};

/*
 * Pricing, positioned at or below the market (US, individual monthly plans,
 * October 2026): Spotify Premium $12.99, Deezer $11.99, Apple Music $10.99,
 * Tidal $10.99. Apple Music and Tidal include lossless and hi-res, so a
 * lossy-only tier must be clearly cheaper and Hi-Res no dearer than them.
 */
export const TIERS: Record<Tier, TierConfig> = {
  STANDARD: {
    id: "STANDARD",
    label: "Standard",
    quality: "320 kbps",
    plain: "Qualité standard",
    short: "Standard",
    plainHint: "Un son net, comme sur les plateformes de streaming habituelles",
    format: "MP3 320 kbps",
    access: "Pour écouter tout Kasette",
    priceUsd: usdForKas(150),
    priceKas: 150,
    rank: 1,
    perks: [
      "Toute la musique et tous les podcasts, en entier",
      "Un son net, comme sur les autres plateformes",
      "Messagerie et réactions avec les artistes et les fans",
      "Sans publicité, sans pistage",
    ],
  },
  LOSSLESS: {
    id: "LOSSLESS",
    label: "Hi-Fi",
    quality: "FLAC / ALAC",
    plain: "Qualité CD",
    short: "CD",
    plainHint: "Le son exact du CD, sans rien perdre",
    format: "16-bit / 44,1 kHz",
    access: "Pour les passionnés",
    priceUsd: usdForKas(225),
    priceKas: 225,
    rank: 2,
    perks: [
      "Tout ce qu'offre Standard",
      "Le son exact du CD, sans aucune perte",
      "Les avant-premières réservées par les artistes",
      "L'écoute hors connexion",
      "Les messages des artistes en premier",
      "Un badge de soutien sur ton profil",
    ],
  },
  // Sold as "CD / Studio": the one tier above Standard. It opens everything
  // Hi-Fi does (rank 3 ≥ 2) plus the studio masters; Hi-Fi is no longer sold.
  HIRES: {
    id: "HIRES",
    label: "CD / Studio",
    quality: "FLAC 16 à 24-bit",
    plain: "Qualité CD et studio",
    short: "CD/Studio",
    plainHint: "Le son exact du CD, et jusqu'à la qualité studio",
    format: "16 à 24-bit / jusqu'à 192 kHz",
    access: "Pour les passionnés",
    priceUsd: usdForKas(300),
    priceKas: 300,
    rank: 3,
    perks: [
      "Tout ce qu'offre Standard",
      "Le son exact du CD, sans aucune perte",
      "Jusqu'à la qualité studio quand l'artiste la fournit",
      "Les avant-premières réservées par les artistes",
      "L'écoute hors connexion",
      "Un badge de soutien sur ton profil",
      "2 000 messages et commentaires par mois, inclus",
    ],
  },
};

export const TIER_ORDER: Tier[] = ["STANDARD", "LOSSLESS", "HIRES"];

/**
 * Every feature is open from CD / Studio: it adds only the sound quality over
 * Standard. An artist can therefore reserve a release to CD / Studio
 * subscribers at most. (Hi-Fi is kept for older passes, not sold any more.)
 */
export const MAX_REQUIRED_TIER: Tier = "HIRES";

/** Playlist featured on the home page, also started by "Écouter" after subscribing. */
export const FEATURED_PLAYLIST = "pl-signal-bruit";

/** K7 Town is not announced yet: the links to /salle stay hidden until the nodes serve it (gateway/town.mjs). The page itself opens. */
export const K7_TOWN_PUBLIC = true;
