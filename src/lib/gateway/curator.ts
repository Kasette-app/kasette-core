"use client";

import { BUILT_IN } from "@/lib/gateway/nodes";

/**
 * Curator calls: the operator token is entered on /comite/curateur and kept
 * in sessionStorage only (never localStorage, never the site build).
 */
export const CURATOR_TOKEN = "kasette.curator.token";

export type CuratorPitch = { id: string; account: string; releaseId: string; text: string; at: number; status: string };
export type CuratorMember = string;

async function call<T>(path: string, token: string, init: RequestInit = {}): Promise<T> {
  let lastError: unknown;
  for (const node of BUILT_IN) {
    try {
      const res = await fetch(`${node.url}${path}`, {
        ...init,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(init.headers ?? {}) },
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error((body as { error?: string }).error ?? `Erreur ${res.status}`), { status: res.status });
      return body as T;
    } catch (e) {
      lastError = e;
      if ((e as { status?: number }).status === 403) throw e;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Nœud Kasette injoignable.");
}

export async function curatorPitches(token: string): Promise<CuratorPitch[]> {
  return (await call<{ pitches: CuratorPitch[] }>("/pitch", token)).pitches;
}

export async function curatorSetStatus(token: string, id: string, status: string): Promise<void> {
  await call("/pitch/status", token, { method: "POST", body: JSON.stringify({ id, status }) });
}

export async function curatorMembers(token: string): Promise<CuratorMember[]> {
  return (await call<{ members: CuratorMember[] }>("/pitch/committee", token)).members;
}

export async function curatorEditMembers(token: string, add: string[], remove: string[]): Promise<void> {
  await call("/pitch/committee", token, { method: "POST", body: JSON.stringify({ add, remove }) });
}
