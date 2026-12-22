import { createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";

const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const [file, trust] = process.argv.slice(2);
if (!file || !trust) throw Error("Usage: node scripts/verify-review.mjs review.json keys.json");
const pack = read(file);
const key = read(trust).keys.find((k) => k.id === pack.keyId);
if (!key || pack.algorithm !== "Ed25519") throw Error("Untrusted signing key");
const pub = createPublicKey(key.publicKeyPem);
const bytes = Buffer.from(pack.payload, "base64");
if (pub.asymmetricKeyType !== "ed25519" || !verify(null, bytes, pub, Buffer.from(pack.signature, "base64")))
  throw Error("Invalid signature");
const data = JSON.parse(bytes.toString("utf8"));
if (data.format !== "triage.review.v1") throw Error("Incorrect evidence format");
console.log("Verified review", data.review.id, "in workspace", data.workspaceId);
