/**
 * Merkle trees as Certificate Transparency and Sigstore Rekor build them (RFC 6962, RFC 9162 §2.1):
 * a leaf hashes as SHA-256(0x00 || leaf), a node as SHA-256(0x01 || left || right), and a tree of n
 * leaves splits at the largest power of two below n. An audit anchor is such a tree over its events'
 * hashes, so the proof that one event is in it takes a few hashes, and Rekor's own proofs verify with
 * the same code.
 */
import { createHash } from "node:crypto";

export type Bytes = Uint8Array;

const sha256 = (...parts: Bytes[]): Bytes => {
  const h = createHash("sha256");
  for (const p of parts) h.update(p);
  return new Uint8Array(h.digest());
};

export const leafHash = (leaf: Bytes): Bytes => sha256(Uint8Array.of(0), leaf);
export const nodeHash = (left: Bytes, right: Bytes): Bytes => sha256(Uint8Array.of(1), left, right);

/** The root of an empty tree: SHA-256 of nothing. */
export const EMPTY_ROOT = sha256();

/** The largest power of two below n (n > 1). */
const split = (n: number): number => {
  let k = 1;
  while (k * 2 < n) k *= 2;
  return k;
};

function rootOf(hashes: readonly Bytes[], from: number, to: number): Bytes {
  const n = to - from;
  if (n === 0) return EMPTY_ROOT;
  if (n === 1) return hashes[from] as Bytes;
  const k = split(n);
  return nodeHash(rootOf(hashes, from, from + k), rootOf(hashes, from + k, to));
}

/** MTH(D[n]): the tree head of the leaves. */
export function merkleRoot(leaves: readonly Bytes[]): Bytes {
  const hashes = leaves.map(leafHash);
  return rootOf(hashes, 0, hashes.length);
}

/** PATH(m, D[n]): leaf `index`'s audit path, from its sibling up to the root's child. */
export function inclusionProof(leaves: readonly Bytes[], index: number): Bytes[] {
  if (!Number.isInteger(index) || index < 0 || index >= leaves.length)
    throw new RangeError(`leaf ${index} is not in a tree of ${leaves.length}`);
  const hashes = leaves.map(leafHash);
  const path = (m: number, from: number, to: number): Bytes[] => {
    const n = to - from;
    if (n === 1) return [];
    const k = split(n);
    return m < k
      ? [...path(m, from, from + k), rootOf(hashes, from + k, to)]
      : [...path(m - k, from + k, to), rootOf(hashes, from, from + k)];
  };
  return path(index, 0, hashes.length);
}

/**
 * The root an audit path leads to (RFC 9162 §2.1.3.2) from a leaf's hash, for leaf `index` of a tree
 * of `size`. The proof holds when it equals the root you trust. Throws when the path's length doesn't
 * fit the tree.
 */
export function rootFromLeafHash(hash: Bytes, index: number, size: number, proof: readonly Bytes[]): Bytes {
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(size) || index < 0 || index >= size)
    throw new RangeError(`leaf ${index} is not in a tree of ${size}`);
  // Indices reach past 2^31 in Rekor's logs: plain division, not bit shifts.
  let fn = index;
  let sn = size - 1;
  let r = hash;
  for (const p of proof) {
    if (sn === 0) throw new Error("the proof is longer than the tree is deep");
    if (fn % 2 === 1 || fn === sn) {
      r = nodeHash(p, r);
      if (fn % 2 === 0)
        while (fn % 2 === 0 && fn !== 0) {
          fn = Math.floor(fn / 2);
          sn = Math.floor(sn / 2);
        }
    } else r = nodeHash(r, p);
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }
  if (sn !== 0) throw new Error("the proof is shorter than the tree is deep");
  return r;
}

/** The same, from the leaf itself. */
export const rootFromProof = (leaf: Bytes, index: number, size: number, proof: readonly Bytes[]): Bytes =>
  rootFromLeafHash(leafHash(leaf), index, size, proof);

export const toHex = (b: Bytes): string => Buffer.from(b).toString("hex");
export function fromHex(s: string): Bytes {
  if (!/^(?:[0-9a-f]{2})*$/i.test(s)) throw new Error("not a hex string");
  return new Uint8Array(Buffer.from(s, "hex"));
}
export const equalBytes = (a: Bytes, b: Bytes): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);
