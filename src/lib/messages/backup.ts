/**
 * Backup of the keys that live in this browser (roadmap, phase 14): the
 * message keys and the built-in wallet's key. Without them, clearing the
 * browser loses old messages and what is left on the built-in wallet.
 *
 * The artist's track keys are included too: without them, their own
 * uploaded files are unreadable.
 *
 * The backup is a file, encrypted with a password the user chooses
 * (PBKDF2-SHA256, 600 000 rounds, then AES-256-GCM). It never leaves the
 * user's hands: Kasette does not store it anywhere.
 */
import type { MessageKeys } from "./crypto";

export type BackupContent = {
  owner: string;
  messageKeys?: MessageKeys;
  sessionKey?: string;
  /** Keys of the artist's encrypted tracks: release id → track id → key (older files). */
  trackKeys?: Record<string, Record<string, string>>;
  /**
   * The same keys, tied to the chain instead of this browser: the registration
   * transaction and the key of each track index. A browser that lost its
   * releases can still hand these keys back.
   */
  releases?: { txId: string; title: string; keys: Record<number, string> }[];
  /** K7's progress (points, artists met, seasons): the companion follows the account to a new device. */
  k7?: { xp: number; artists: string[]; seasons: string[] };
};
type BackupFile = { kasette: "backup"; v: 1; owner: string; salt: string; iv: string; c: string };

const ROUNDS = 600_000;
const enc = new TextEncoder();
const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b instanceof Uint8Array ? b : new Uint8Array(b))));
const unb64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function keyFrom(password: string, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: ROUNDS }, base, { name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
}

export async function sealBackup(content: BackupContent, password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const c = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyFrom(password, salt), enc.encode(JSON.stringify(content)));
  const file: BackupFile = { kasette: "backup", v: 1, owner: content.owner, salt: b64(salt), iv: b64(iv), c: b64(c) };
  return JSON.stringify(file, null, 2);
}

export class BackupError extends Error {}

export async function openBackup(text: string, password: string): Promise<BackupContent> {
  let file: BackupFile;
  try {
    file = JSON.parse(text) as BackupFile;
  } catch {
    throw new BackupError("Ce fichier n'est pas une sauvegarde Kasette.");
  }
  if (file.kasette !== "backup" || file.v !== 1) throw new BackupError("Ce fichier n'est pas une sauvegarde Kasette.");
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(file.iv) }, await keyFrom(password, unb64(file.salt)), unb64(file.c));
    return JSON.parse(new TextDecoder().decode(plain)) as BackupContent;
  } catch {
    throw new BackupError("Mot de passe incorrect.");
  }
}
