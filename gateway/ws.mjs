/**
 * A small WebSocket server side (RFC 6455), so the gateway keeps no
 * dependency: text messages only, one frame each, at most MAX_FRAME bytes.
 * That is all Kasette City needs (town.mjs): short JSON messages both ways.
 */
import { createHash } from "node:crypto";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
/** Longest message taken from a client. */
export const MAX_FRAME = 8 * 1024;
/** A client silent this long is gone (browsers answer pings by themselves). */
const SILENT_MS = 75_000;
const PING_MS = 30_000;
/** A client that reads this slowly is dropped rather than buffered for. */
const MAX_BUFFERED = 512 * 1024;

export const acceptKey = (key) => createHash("sha1").update(key + GUID).digest("base64");

/** One unmasked frame, as a server sends it. */
export function encodeFrame(data, opcode = 1) {
  const body = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
  const n = body.length;
  let head;
  if (n < 126) head = Buffer.from([0x80 | opcode, n]);
  else if (n < 65536) head = Buffer.from([0x80 | opcode, 126, n >> 8, n & 255]);
  else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(n), 2);
  }
  return Buffer.concat([head, body]);
}

/**
 * The complete frames at the start of `buf`, and what is left for the next
 * read. Throws on what a browser never sends here: an unmasked, fragmented
 * or oversized frame.
 */
export function decodeFrames(buf) {
  const frames = [];
  let o = 0;
  while (buf.length - o >= 2) {
    const fin = buf[o] & 0x80;
    const opcode = buf[o] & 0x0f;
    const masked = buf[o + 1] & 0x80;
    let len = buf[o + 1] & 0x7f;
    let p = o + 2;
    if (len === 127) throw new Error("frame too big");
    if (len === 126) {
      if (buf.length - p < 2) break;
      len = buf.readUInt16BE(p);
      p += 2;
    }
    if (!masked) throw new Error("unmasked frame");
    if (!fin || opcode === 0) throw new Error("fragmented frame");
    if (len > MAX_FRAME) throw new Error("frame too big");
    if (buf.length - p < 4 + len) break;
    const mask = buf.subarray(p, p + 4);
    p += 4;
    const data = Buffer.alloc(len);
    for (let i = 0; i < len; i++) data[i] = buf[p + i] ^ mask[i & 3];
    frames.push({ opcode, data });
    o = p + len;
  }
  return { frames, rest: buf.subarray(o) };
}

/**
 * Answers an HTTP upgrade and returns the connection, or null when the
 * request is not a WebSocket one. Set `onmessage(text)` and `onclose()`.
 */
export function acceptSocket(req, socket, head) {
  const key = req.headers["sec-websocket-key"];
  if (String(req.headers.upgrade ?? "").toLowerCase() !== "websocket" || typeof key !== "string") {
    socket.destroy();
    return null;
  }
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`);
  socket.setNoDelay(true);
  socket.setTimeout(0);

  let open = true;
  let buf = head?.length ? Buffer.from(head) : Buffer.alloc(0);
  let seen = Date.now();
  const conn = {
    onmessage: null,
    onclose: null,
    send(text) {
      if (!open || !socket.writable) return;
      if (socket.writableLength > MAX_BUFFERED) return conn.close(1008);
      socket.write(encodeFrame(text));
    },
    close(code = 1000) {
      if (!open) return;
      open = false;
      clearInterval(beat);
      try {
        if (socket.writable) socket.write(encodeFrame(Buffer.from([code >> 8, code & 255]), 8));
      } catch {
        /* already gone */
      }
      socket.end();
      // A peer that never closes its side is cut after a moment.
      setTimeout(() => socket.destroy(), 2000).unref();
      conn.onclose?.();
    },
  };
  const beat = setInterval(() => {
    if (Date.now() - seen > SILENT_MS) return conn.close(1001);
    if (socket.writable) socket.write(encodeFrame("", 9));
  }, PING_MS);
  beat.unref();

  const read = (chunk) => {
    if (!open) return;
    seen = Date.now();
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    let out;
    try {
      out = decodeFrames(buf);
    } catch {
      return conn.close(1002);
    }
    buf = out.rest;
    for (const f of out.frames) {
      if (!open) return;
      if (f.opcode === 8) return conn.close(1000);
      if (f.opcode === 9) socket.write(encodeFrame(f.data, 10));
      else if (f.opcode === 1) conn.onmessage?.(f.data.toString("utf8"));
      else if (f.opcode !== 10) return conn.close(1003);
    }
  };
  socket.on("data", read);
  socket.on("error", () => conn.close(1006));
  socket.on("close", () => conn.close(1006));
  if (buf.length) read(Buffer.alloc(0));
  return conn;
}
