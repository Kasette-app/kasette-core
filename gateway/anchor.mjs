/**
 * Writing a relay batch on chain (server.mjs, anchorBatch). Each node has its
 * own small wallet (a key made on first start, kept in its data folder, never
 * sent anywhere). Every batch is one transaction from that wallet back to
 * itself, whose payload names the batch:
 *
 *   kasette:anchor:1:<root>:<count>:<at>
 *
 * Anyone can rebuild <root> from the ids the node serves (GET /relay) and
 * check it against the chain: the actions are signed by their authors, the
 * anchor dates them and proves the node did not change them afterwards.
 *
 * Cost: one minimal transaction, about 0.0018 KAS at the floor fee rate
 * (100 sompi per gram, Nov. 2026), only when something was relayed.
 */
export const ANCHOR_PREFIX = "kasette:anchor:1:";

export const anchorText = ({ root, count, at }) => `${ANCHOR_PREFIX}${root}:${count}:${at}`;

/** The anchor named by a transaction payload (hex), or null. */
export function parseAnchor(payloadHex) {
  if (!payloadHex || payloadHex.length % 2) return null;
  const text = Buffer.from(payloadHex, "hex").toString("utf8");
  const m = /^kasette:anchor:1:([0-9a-f]{64}):(\d+):(\d+)$/.exec(text);
  return m ? { root: m[1], count: Number(m[2]), at: Number(m[3]) } : null;
}

/** The fee is never below this (sompi): the floor rate times a small transaction. */
const MIN_FEE = 200_000n;
/** Below this the wallet is considered empty: change outputs this small pay a storage fee. */
export const MIN_BALANCE = 10_000_000n;

/** The largest unspent output of the wallet, from the REST API's `/utxos` answer. */
export function largestUtxo(utxos) {
  return [...(Array.isArray(utxos) ? utxos : [])].sort((a, b) => Number(BigInt(b.utxoEntry.amount) - BigInt(a.utxoEntry.amount)))[0] ?? null;
}

/**
 * The signed transaction spending `utxo` back to the node's own address with
 * `text` as payload, in the REST API's shape (POST /transactions). Null when
 * the output is too small to pay for it.
 */
export function anchorTransaction(kaspa, { key, network, utxo, text }) {
  const address = key.toAddress(network).toString();
  const spk = kaspa.payToAddressScript(address);
  const amount = BigInt(utxo.utxoEntry.amount);
  if (amount < MIN_BALANCE) return null;
  const entry = {
    address: new kaspa.Address(address),
    outpoint: { transactionId: utxo.outpoint.transactionId, index: utxo.outpoint.index },
    amount,
    scriptPublicKey: spk,
    blockDaaScore: BigInt(utxo.utxoEntry.blockDaaScore ?? 0),
    isCoinbase: false,
  };
  const payload = Buffer.from(text, "utf8").toString("hex");
  const draft = kaspa.createTransaction([entry], [{ address, amount: amount - MIN_FEE }], 0n, payload, 1);
  const computed = kaspa.calculateTransactionFee(network, draft, 1) ?? MIN_FEE;
  const fee = computed > MIN_FEE ? computed : MIN_FEE;
  const tx = kaspa.createTransaction([entry], [{ address, amount: amount - fee }], 0n, payload, 1);
  kaspa.signTransaction(tx, [key], true);
  const o = tx.serializeToObject();
  return {
    fee,
    /** The transaction's id: what the API must answer, or it changed the transaction. */
    id: tx.id,
    body: {
      transaction: {
        version: o.version,
        inputs: o.inputs.map((i) => ({
          previousOutpoint: { transactionId: i.transactionId, index: i.index },
          signatureScript: i.signatureScript,
          sequence: Number(i.sequence),
          sigOpCount: i.sigOpCount,
        })),
        outputs: [{ amount: Number(amount - fee), scriptPublicKey: { version: spk.version, scriptPublicKey: spk.script } }],
        lockTime: Number(o.lockTime),
        subnetworkId: o.subnetworkId,
        payload: o.payload,
      },
    },
  };
}

/** Whether a forwarded transaction is a Kasette anchor (the only kind a node submits for another). */
export function isAnchorBody(body) {
  const t = body?.transaction;
  if (!t || !Array.isArray(t.inputs) || !Array.isArray(t.outputs) || typeof t.payload !== "string") return false;
  return parseAnchor(t.payload) !== null && t.inputs.length <= 4 && t.outputs.length <= 4;
}

/**
 * Empties a wallet into the treasury: one input, one output, everything minus
 * the fee. The key stays on the node; only the treasury can receive, so a
 * wrong call costs the operator nothing but a fee.
 */
export function sweepTransaction(kaspa, { key, network, utxo, to, keepSompi = 0n }) {
  const address = key.toAddress(network).toString();
  const spk = kaspa.payToAddressScript(address);
  const toSpk = kaspa.payToAddressScript(to);
  const amount = BigInt(utxo.utxoEntry.amount);
  const entry = {
    address: new kaspa.Address(address),
    outpoint: { transactionId: utxo.outpoint.transactionId, index: utxo.outpoint.index },
    amount,
    scriptPublicKey: spk,
    blockDaaScore: BigInt(utxo.utxoEntry.blockDaaScore ?? 0),
    isCoinbase: false,
  };
  // A first draft at the floor fee, to learn what the real fee will be.
  let send = amount - MIN_FEE - BigInt(keepSompi);
  if (send <= 0n) return null;
  const draft = kaspa.createTransaction([entry], [{ address: to, amount: send }], 0n, "", 1);
  const computed = kaspa.calculateTransactionFee(network, draft, 1) ?? MIN_FEE;
  const fee = computed > MIN_FEE ? computed : MIN_FEE;
  send = amount - fee - BigInt(keepSompi);
  if (send <= 0n) return null;
  const tx = kaspa.createTransaction([entry], [{ address: to, amount: send }], 0n, "", 1);
  kaspa.signTransaction(tx, [key], true);
  const o = tx.serializeToObject();
  return {
    fee,
    sent: send,
    id: tx.id,
    body: {
      transaction: {
        version: o.version,
        inputs: o.inputs.map((i) => ({
          previousOutpoint: { transactionId: i.transactionId, index: i.index },
          signatureScript: i.signatureScript,
          sequence: Number(i.sequence),
          sigOpCount: i.sigOpCount,
        })),
        outputs: [{ amount: Number(send), scriptPublicKey: { version: toSpk.version, scriptPublicKey: toSpk.script } }],
        lockTime: Number(o.lockTime),
        subnetworkId: o.subnetworkId,
        payload: o.payload,
      },
    },
  };
}

export function grantTransaction(kaspa, { key, network, utxo, to, sompi }) {
  const address = key.toAddress(network).toString();
  const spk = kaspa.payToAddressScript(address);
  const toSpk = kaspa.payToAddressScript(to);
  const amount = BigInt(utxo.utxoEntry.amount);
  if (amount < sompi + MIN_FEE) return null;
  const entry = {
    address: new kaspa.Address(address),
    outpoint: { transactionId: utxo.outpoint.transactionId, index: utxo.outpoint.index },
    amount,
    scriptPublicKey: spk,
    blockDaaScore: BigInt(utxo.utxoEntry.blockDaaScore ?? 0),
    isCoinbase: false,
  };
  const draft = kaspa.createTransaction([entry], [{ address: to, amount: sompi }, { address, amount: amount - sompi - MIN_FEE }], 0n, "", 1);
  const computed = kaspa.calculateTransactionFee(network, draft, 1) ?? MIN_FEE;
  const fee = computed > MIN_FEE ? computed : MIN_FEE;
  if (amount < sompi + fee) return null;
  const tx = kaspa.createTransaction([entry], [{ address: to, amount: sompi }, { address, amount: amount - sompi - fee }], 0n, "", 1);
  kaspa.signTransaction(tx, [key], true);
  const o = tx.serializeToObject();
  return {
    fee,
    /** The transaction's id: what the API must answer, or it changed the transaction. */
    id: tx.id,
    body: {
      transaction: {
        version: o.version,
        inputs: o.inputs.map((i) => ({
          previousOutpoint: { transactionId: i.transactionId, index: i.index },
          signatureScript: i.signatureScript,
          sequence: Number(i.sequence),
          sigOpCount: i.sigOpCount,
        })),
        outputs: [
          { amount: Number(sompi), scriptPublicKey: { version: toSpk.version, scriptPublicKey: toSpk.script } },
          { amount: Number(amount - sompi - fee), scriptPublicKey: { version: spk.version, scriptPublicKey: spk.script } },
        ],
        lockTime: Number(o.lockTime),
        subnetworkId: o.subnetworkId,
        payload: o.payload,
      },
    },
  };
}
