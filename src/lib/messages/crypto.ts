/**
 * End-to-end encryption of private messages (roadmap, phase 14), with the
 * browser's own WebCrypto: X25519 key agreement, HKDF-SHA256, AES-256-GCM.
 *
 * Each user has one message key pair, created in their browser; only the
 * public half is published. Sender and recipient derive the same secret from
 * their own private key and the other's public key, so both can read the
 * conversation, and nobody else (Kasette included).
 */

const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b instanceof Uint8Array ? b : new Uint8Array(b))));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export type MessageKeys = { pub: string; priv: string };

export async function createMessageKeys(): Promise<MessageKeys> {
  const kp = (await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as CryptoKeyPair;
  return {
    pub: b64(await crypto.subtle.exportKey("raw", kp.publicKey)),
    priv: b64(await crypto.subtle.exportKey("pkcs8", kp.privateKey)),
  };
}

/** Shared AES key between `priv` and the other side's `pub`, bound to Kasette. */
async function sharedKey(priv: string, pub: string): Promise<CryptoKey> {
  const myKey = await crypto.subtle.importKey("pkcs8", unb64(priv), { name: "X25519" }, false, ["deriveBits"]);
  const theirKey = await crypto.subtle.importKey("raw", unb64(pub), { name: "X25519" }, false, []);
  const secret = await crypto.subtle.deriveBits({ name: "X25519", public: theirKey }, myKey, 256);
  const hkdf = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: enc.encode("kasette:msg:1") },
    hkdf,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export type Sealed = { n: string; c: string };

export async function seal(priv: string, theirPub: string, text: string): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const c = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await sharedKey(priv, theirPub), enc.encode(text));
  return { n: b64(iv), c: b64(c) };
}

/** The plaintext, or null when it is not for these keys or was tampered with. */
export async function open(priv: string, theirPub: string, sealed: Sealed): Promise<string | null> {
  try {
    const p = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(sealed.n) }, await sharedKey(priv, theirPub), unb64(sealed.c));
    return dec.decode(p);
  } catch {
    return null;
  }
}
