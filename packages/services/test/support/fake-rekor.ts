/**
 * A Rekor v1 log in memory, for tests: it checks a `rekord` entry's signature as Rekor does, keeps the
 * entries as leaves of an RFC 6962 tree, and answers with an inclusion proof, a checkpoint and a
 * signed entry timestamp, signed with its own ECDSA P-256 key. Nothing leaves the process.
 */
import { createHash, createPublicKey, generateKeyPairSync, type KeyObject, sign, verify } from "node:crypto";
import { canonical } from "@triage/db";
import { inclusionProof, leafHash, merkleRoot, toHex } from "../../src/vault/merkle";

interface Stored {
  uuid: string;
  body: Buffer;
  integratedTime: number;
  logIndex: number;
}

export interface FakeRekor {
  fetch: typeof fetch;
  publicKey: KeyObject;
  entries: Stored[];
  /** Answer every request with this status, to test failures. */
  failWith: number | null;
  requests: number;
}

const TREE = "4242424242424242";

export function fakeRekor(now: () => number = () => Date.now()): FakeRekor {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const der = publicKey.export({ type: "spki", format: "der" });
  const logId = createHash("sha256").update(der).digest("hex");
  const hint = createHash("sha256").update(der).digest().subarray(0, 4);
  const entries: Stored[] = [];

  const answer = (e: Stored) => {
    const leaves = entries.map((x) => new Uint8Array(x.body));
    const size = leaves.length;
    const root = merkleRoot(leaves);
    const text = `fake.rekor - ${TREE}\n${size}\n${Buffer.from(root).toString("base64")}\n`;
    const noteSig = Buffer.concat([hint, sign("sha256", Buffer.from(text), privateKey)]);
    const body = e.body.toString("base64");
    const set = sign(
      "sha256",
      Buffer.from(canonical({ body, integratedTime: e.integratedTime, logID: logId, logIndex: e.logIndex })),
      privateKey,
    ).toString("base64");
    return {
      [e.uuid]: {
        body,
        integratedTime: e.integratedTime,
        logID: logId,
        logIndex: e.logIndex,
        verification: {
          signedEntryTimestamp: set,
          inclusionProof: {
            logIndex: e.logIndex,
            treeSize: size,
            rootHash: toHex(root),
            hashes: inclusionProof(leaves, e.logIndex).map(toHex),
            checkpoint: `${text}\n— fake.rekor ${noteSig.toString("base64")}\n`,
          },
        },
      },
    };
  };

  const json = (status: number, value: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(value), {
      status,
      headers: { "content-type": "application/json", ...headers },
    });

  const fake: FakeRekor = {
    publicKey,
    entries,
    failWith: null,
    requests: 0,
    fetch: async (input, init) => {
      fake.requests++;
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (fake.failWith) return json(fake.failWith, { message: "the log is down" });
      if (init?.method === "POST" && url.pathname === "/api/v1/log/entries") {
        const req = JSON.parse(String(init.body)) as {
          kind: string;
          apiVersion: string;
          spec: {
            data: { content: string };
            signature: { format: string; content: string; publicKey: { content: string } };
          };
        };
        if (req.kind !== "rekord" || req.apiVersion !== "0.0.1" || req.spec.signature.format !== "x509")
          return json(400, { message: "unsupported entry" });
        const data = Buffer.from(req.spec.data.content, "base64");
        const pem = Buffer.from(req.spec.signature.publicKey.content, "base64").toString();
        const key = createPublicKey(pem);
        const sig = Buffer.from(req.spec.signature.content, "base64");
        if (!verify(key.asymmetricKeyType === "ed25519" ? null : "sha256", data, key, sig))
          return json(400, { message: "signature does not verify" });
        const body = Buffer.from(
          canonical({
            apiVersion: "0.0.1",
            kind: "rekord",
            spec: {
              data: { hash: { algorithm: "sha256", value: createHash("sha256").update(data).digest("hex") } },
              signature: req.spec.signature,
            },
          }),
        );
        const uuid = TREE + toHex(leafHash(new Uint8Array(body)));
        const known = entries.find((e) => e.uuid === uuid);
        if (known)
          return json(
            409,
            { message: "an equivalent entry already exists" },
            { location: `/api/v1/log/entries/${uuid}` },
          );
        const e: Stored = { uuid, body, integratedTime: Math.floor(now() / 1000), logIndex: entries.length };
        entries.push(e);
        return json(201, answer(e));
      }
      const m = /^\/api\/v1\/log\/entries\/([0-9a-f]+)$/.exec(url.pathname);
      if (m) {
        const e = entries.find((x) => x.uuid === m[1]);
        return e ? json(200, answer(e)) : json(404, { message: "not found" });
      }
      return json(404, { message: "no such route" });
    },
  };
  return fake;
}
