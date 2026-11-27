"use client";

import { candidates } from "./nodes";

/**
 * Anonymous usage counts sent to one Kasette node (gateway/usage.mjs): a page
 * visit, an account created, a listen started, seconds listened. Nothing that
 * names the visitor travels: no address, no cookie, only the page path or the
 * track id. Fire and forget: a count that fails is simply lost.
 */
type Count =
  | { kind: "visit"; page: string; ref?: string }
  | { kind: "account" }
  | { kind: "prompt" }
  | { kind: "promptOk" }
  | { kind: "walletOpen" }
  | { kind: "walletStep"; step: string }
  | { kind: "walletAccount" }
  | { kind: "walletSecured"; method: "passkey" | "nocode" | "words" }
  | { kind: "listen"; track: string }
  | { kind: "seconds"; n: number };

/**
 * Where a visit comes from, on its first page only: a site name ("x.com",
 * "discord.com"), "whatsapp" for the app, or "direct". Never the full address
 * of the page the visitor came from. A `?ref=` in the link wins.
 */
export function visitSource(): string | undefined {
  try {
    if (sessionStorage.getItem("kasette.visit.counted")) return undefined;
    sessionStorage.setItem("kasette.visit.counted", "1");
  } catch {
    // Storage blocked: count the source every time rather than never.
  }
  const param = new URLSearchParams(location.search).get("ref")?.toLowerCase().replace(/[^a-z0-9.-]/g, "").slice(0, 60);
  if (param) return param;
  const r = document.referrer;
  if (!r) return "direct";
  if (r.startsWith("android-app://")) return r.includes("whatsapp") ? "whatsapp" : r.slice(14).split("/")[0]!.toLowerCase().replace(/[^a-z0-9.-]/g, "").slice(0, 60) || "direct";
  let host: string;
  try {
    host = new URL(r).hostname.replace(/^www\./, "");
  } catch {
    return "direct";
  }
  if (host === location.hostname.replace(/^www\./, "")) return undefined;
  if (host === "t.co" || host === "twitter.com") return "x.com";
  if (host.endsWith("facebook.com")) return "facebook.com";
  if (/(^|\.)google\./.test(host)) return "google";
  if (host.includes("whatsapp")) return "whatsapp";
  return host.replace(/[^a-z0-9.-]/g, "").slice(0, 60) || "direct";
}

/** One node gets each count (the fastest that answers): the dashboard adds the nodes up. */
async function node(): Promise<string | undefined> {
  const list = await candidates().catch(() => [] as string[]);
  return list[0];
}

export function count(c: Count) {
  if (typeof window === "undefined") return;
  void node().then((url) => {
    if (!url) return;
    return fetch(`${url}/count`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(c), keepalive: true });
  }).catch(() => {});
}

/** Seconds listened, sent by the minute (and when the page closes) rather than every few seconds. */
let pendingSeconds = 0;
export function countSeconds(n: number) {
  pendingSeconds += Math.round(n);
  if (pendingSeconds >= 60) flushSeconds();
}
function flushSeconds() {
  const n = Math.min(pendingSeconds, 900);
  pendingSeconds = 0;
  if (n >= 1) count({ kind: "seconds", n });
}
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushSeconds);
}
