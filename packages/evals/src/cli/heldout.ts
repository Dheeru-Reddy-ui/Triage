import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import * as age from "age-encryption";
import { parseCheck } from "../abap/parse-check";
import {
  type Bundle,
  checkHeldout,
  LIMITATIONS,
  loadBundle,
  makeBundle,
  readBundle,
  SEAL_FORMAT,
  type SealRecord,
  sha256,
  sourcesOf,
  summaryOf,
} from "../heldout/bundle";
import { checkThresholds, evaluateCase, gateMetrics, rulesEngine } from "../run/gate-eval";

/**
 * Held-out set (H) lifecycle.
 *
 *   seal    evals/heldout/plain/*.yaml → validate → encrypt (age, X25519, armored)
 *           → evals/heldout/heldout.yaml.age + SEAL.json → round-trip check → overwrite and delete the plaintext.
 *   verify  ciphertext hash against SEAL.json; with the key, decrypt in memory and re-check hashes and counts.
 *           Prints counts only, never content.
 *   open    once, at launch (P19): score in memory and write OPENED.json with the time and the
 *           commit under evaluation. Refuses a second run and refuses a dirty working tree.
 *
 * The key lives in .secrets/heldout.agekey (git-ignored). Back it up: without it H can't be opened.
 */

const EXPECTED_COUNT = 120;

function repoRoot(): string {
  let dir = process.cwd();
  for (;;) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return dir;
    const up = dirname(dir);
    if (up === dir) throw new Error("run this inside the TRiage workspace");
    dir = up;
  }
}

const root = repoRoot();
const paths = {
  plain: join(root, "evals", "heldout", "plain"),
  cipher: join(root, "evals", "heldout", "heldout.yaml.age"),
  seal: join(root, "evals", "heldout", "SEAL.json"),
  opened: join(root, "evals", "heldout", "OPENED.json"),
  key: process.env.TRIAGE_HELDOUT_KEY_FILE ?? join(root, ".secrets", "heldout.agekey"),
};

function readIdentity(): string | undefined {
  if (!existsSync(paths.key)) return undefined;
  const line = readFileSync(paths.key, "utf8")
    .split(/\r?\n/)
    .find((l) => l.startsWith("AGE-SECRET-KEY-"));
  if (!line) throw new Error(`${paths.key} holds no AGE-SECRET-KEY line`);
  return line.trim();
}

async function decryptBundle(identity: string): Promise<{ bytes: Uint8Array; bundle: Bundle }> {
  const d = new age.Decrypter();
  d.addIdentity(identity);
  const bytes = await d.decrypt(age.armor.decode(readFileSync(paths.cipher, "utf8")));
  return { bytes, bundle: readBundle(bytes) };
}

/** Overwrite with random bytes, flush, then unlink. Best effort on SSDs. */
function shred(file: string): void {
  const size = statSync(file).size;
  const fd = openSync(file, "r+");
  try {
    let left = size;
    while (left > 0) {
      const chunk = randomBytes(Math.min(left, 64 * 1024));
      writeSync(fd, chunk);
      left -= chunk.length;
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  unlinkSync(file);
}

function fail(message: string): never {
  console.error(`heldout: ${message}`);
  process.exit(1);
}

/** Steps shared by `check` and `seal`: load, validate, parse-check. Writes nothing. */
function prepare() {
  if (!existsSync(paths.plain)) fail(`no plaintext at ${paths.plain}`);
  const names = readdirSync(paths.plain)
    .filter((n) => n.endsWith(".yaml"))
    .sort();
  if (names.length === 0) fail("no YAML files to seal");
  const files = names.map((name) => ({ name, content: readFileSync(join(paths.plain, name), "utf8") }));
  const { bundle, bytes } = makeBundle(files);

  // 1. Schema, integrity and H's structural rules.
  const { scenarios, documentsPerFile } = loadBundle(bundle);
  const check = checkHeldout(scenarios, EXPECTED_COUNT);
  for (const w of check.warnings) console.warn(`warning: ${w}`);
  if (check.errors.length > 0) {
    for (const e of check.errors) console.error(`error: ${e}`);
    fail(`${check.errors.length} structural error(s); nothing sealed`);
  }

  // 2. Parse-only sanity check of every ABAP source.
  const sources = sourcesOf(scenarios);
  const problems = parseCheck(sources);
  const allowParse = process.argv.includes("--allow-parse-errors");
  for (const p of problems) console.error(`parse: ${p.label} line ${p.line}: ${p.message}`);
  if (problems.length > 0 && !allowParse) {
    fail(
      `${problems.length} ABAP parse problem(s); fix them or pass --allow-parse-errors if they are intended`,
    );
  }
  return { names, bundle, bytes, scenarios, documentsPerFile, sources, problems };
}

async function checkOnly(): Promise<void> {
  const { names, scenarios, sources, problems } = prepare();
  const s = summaryOf(scenarios);
  console.log(
    `ok: ${s.total} scenarios in ${names.length} files, ${sources.length} ABAP sources, ${problems.length} parse problems`,
  );
  console.log(`  decisions:    ${JSON.stringify(s.byDecision)}`);
  console.log(`  classes:      ${JSON.stringify(s.byClass)}`);
  console.log(`  target roles: ${JSON.stringify(s.byTargetRole)}`);
}

async function seal(): Promise<void> {
  if (existsSync(paths.seal) || existsSync(paths.cipher)) {
    fail("H is already sealed. Re-sealing after engine work started would break pre-registration.");
  }
  const { names, bundle, bytes, scenarios, documentsPerFile, sources, problems } = prepare();

  // 3. Encrypt to a fresh X25519 key, then prove the round trip before touching the plaintext.
  if (existsSync(paths.key)) fail(`${paths.key} already exists; move it away first`);
  const identity = await age.generateX25519Identity();
  const recipient = await age.identityToRecipient(identity);
  const e = new age.Encrypter();
  e.addRecipient(recipient);
  const armored = age.armor.encode(await e.encrypt(bytes));

  const d = new age.Decrypter();
  d.addIdentity(identity);
  const back = await d.decrypt(age.armor.decode(armored));
  if (sha256(back) !== sha256(bytes)) fail("round trip failed; nothing written");

  mkdirSync(dirname(paths.key), { recursive: true });
  const sealedAt = new Date().toISOString();
  writeFileSync(
    paths.key,
    [
      "# TRiage held-out set (H) key. Keep a backup somewhere safe: without it H can't be opened.",
      `# created: ${sealedAt}`,
      `# public key: ${recipient}`,
      identity,
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
  writeFileSync(paths.cipher, armored);

  const record: SealRecord = {
    format: SEAL_FORMAT,
    set: "H",
    policy: "docs/gate-policy.md v1 (frozen 15 Dec 2026)",
    sealedAt,
    cipher: "age v1, X25519 recipient, ASCII armor (age-encryption 0.3.1)",
    recipient,
    ciphertext: { file: "heldout.yaml.age", sha256: sha256(armored), bytes: Buffer.byteLength(armored) },
    plaintext: { sha256: sha256(bytes), bytes: bytes.length },
    files: bundle.files.map((f) => ({
      name: f.name,
      sha256: f.sha256,
      documents: documentsPerFile.get(f.name) ?? 0,
    })),
    summary: summaryOf(scenarios),
    parseCheck: { sources: sources.length, problems: problems.length },
    limitations: LIMITATIONS,
  };
  writeFileSync(paths.seal, `${JSON.stringify(record, null, 2)}\n`);

  // 4. Verify what is on disk, then remove the plaintext.
  const onDisk = await decryptBundle(identity);
  if (sha256(onDisk.bytes) !== record.plaintext.sha256)
    fail("on-disk ciphertext does not decrypt to the bundle");
  for (const name of names) shred(join(paths.plain, name));
  if (readdirSync(paths.plain).length === 0) rmdirSync(paths.plain);

  console.log(`sealed ${record.summary.total} scenarios from ${names.length} files`);
  console.log(`  decisions:  ${JSON.stringify(record.summary.byDecision)}`);
  console.log(`  classes:    ${JSON.stringify(record.summary.byClass)}`);
  console.log(`  plaintext sha256:  ${record.plaintext.sha256}`);
  console.log(`  ciphertext sha256: ${record.ciphertext.sha256}`);
  console.log(`  key: ${paths.key} (git-ignored; back it up)`);
}

async function verify(): Promise<void> {
  if (!existsSync(paths.seal) || !existsSync(paths.cipher)) fail("H is not sealed");
  const record = JSON.parse(readFileSync(paths.seal, "utf8")) as SealRecord;
  const armored = readFileSync(paths.cipher, "utf8");
  if (sha256(armored) !== record.ciphertext.sha256) fail("ciphertext hash does not match SEAL.json");
  console.log("ciphertext hash matches SEAL.json");
  if (existsSync(paths.opened)) {
    const opened = JSON.parse(readFileSync(paths.opened, "utf8"));
    if (
      opened.plaintextSha256 !== record.plaintext.sha256 ||
      opened.metrics?.cases !== record.summary.total ||
      !/^[a-f0-9]{40}$/.test(opened.commit)
    )
      fail("opening record does not match the seal");
    console.log("Opening record matches the seal. No further decryption.");
    return;
  }

  const identity = readIdentity();
  if (!identity) {
    console.log("no key at .secrets/heldout.agekey; skipped the plaintext check");
    return;
  }
  const { bytes, bundle } = await decryptBundle(identity);
  if (sha256(bytes) !== record.plaintext.sha256) fail("plaintext hash does not match SEAL.json");
  const { scenarios } = loadBundle(bundle);
  const now = summaryOf(scenarios);
  if (JSON.stringify(now) !== JSON.stringify(record.summary)) fail("scenario counts differ from SEAL.json");
  console.log(`plaintext hash and counts match: ${now.total} scenarios ${JSON.stringify(now.byDecision)}`);
}

async function open(): Promise<void> {
  if (existsSync(paths.opened)) {
    const prior = JSON.parse(readFileSync(paths.opened, "utf8")) as { openedAt: string; commit: string };
    fail(`H was already opened on ${prior.openedAt} for commit ${prior.commit}. It opens once.`);
  }
  const identity = readIdentity() ?? fail("no key at .secrets/heldout.agekey");
  const dirty = execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).trim();
  if (dirty) fail("commit or stash your changes first: H is evaluated against a committed engine");
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();

  const record = JSON.parse(readFileSync(paths.seal, "utf8")) as SealRecord;
  const { bytes, bundle } = await decryptBundle(identity);
  if (sha256(bytes) !== record.plaintext.sha256) fail("plaintext hash does not match SEAL.json");

  if (sha256(readFileSync(paths.cipher, "utf8")) !== record.ciphertext.sha256) fail("ciphertext mismatch");
  const { scenarios } = loadBundle(bundle);
  if (
    scenarios.length !== EXPECTED_COUNT ||
    JSON.stringify(summaryOf(scenarios)) !== JSON.stringify(record.summary)
  )
    fail("seal counts mismatch");
  const results = scenarios.map((s) => evaluateCase(s, rulesEngine));
  const metrics = gateMetrics(results);
  const report = {
    openedAt: new Date().toISOString(),
    commit,
    plaintextSha256: record.plaintext.sha256,
    metrics,
    thresholds: checkThresholds("H", metrics),
    misses: results
      .filter((r) => !r.pass)
      .map((r) => ({
        id: r.id,
        expected: r.expected,
        predicted: r.predicted,
        category: r.class,
        missing: r.missing.length,
        forbidden: r.forbidden.length,
        error: Boolean(r.error),
      })),
  };
  writeFileSync(paths.opened, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  console.log("Scored held-out set", commit, metrics.cases, metrics.decisionAccuracy, report.thresholds);
}

const command = process.argv[2];
const commands: Record<string, () => Promise<void>> = { check: checkOnly, seal, verify, open };
const run = command ? commands[command] : undefined;
if (!run) fail("usage: heldout <check|seal|verify|open>");
await run();
