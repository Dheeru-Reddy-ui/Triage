/// <reference path="./pdfkit.d.ts" />
/**
 * The evidence pack's PDF (plan P9, ported from v1's): the release, what it deploys, its stages, the
 * approvals with their passkey signatures and test evidence, the release policy's decisions, the
 * overrides, deploys and rollbacks, and the audit trail with each event's anchor. The JSON next to
 * it is the record; this is for reading. pdfkit's standard fonts are registered from their modules so
 * the API's esbuild bundle needs no font files, and footers are written with the bottom margin at 0
 * (H.2) so they don't push a page break. Text goes through safe(): the standard fonts are WinAnsi.
 */
import type { EvidenceDocument } from "./evidence";

interface PdfkitModule {
  default: new (options?: PDFKit.PDFDocumentOptions) => PDFKit.PDFDocument;
  registerStdFonts(...fonts: unknown[]): void;
}

let loaded: Promise<PdfkitModule> | undefined;
function pdfkit(): Promise<PdfkitModule> {
  loaded ??= (async () => {
    const mod = (await import("pdfkit")) as unknown as PdfkitModule;
    const fonts = await Promise.all([
      import("pdfkit/standard-fonts/Helvetica"),
      import("pdfkit/standard-fonts/HelveticaBold"),
      import("pdfkit/standard-fonts/Courier"),
    ]);
    mod.registerStdFonts(...fonts.map((f) => f.default));
    return mod;
  })();
  return loaded;
}

/** WinAnsi's characters beyond Latin-1. */
const WIN_ANSI = new Set("€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ");
const SWAP: Record<string, string> = {
  "→": "->",
  "←": "<-",
  "≠": "!=",
  "≤": "<=",
  "≥": ">=",
  "≈": "~",
  "−": "-",
  "✓": "v",
  "✔": "v",
  "✗": "x",
  "\u00a0": " ",
  "\t": " ",
};

/** Text the standard fonts can draw: known symbols spelled out, anything else outside WinAnsi a "?". */
export function safe(v: unknown): string {
  return Array.from(String(v ?? ""), (ch) => {
    const swap = SWAP[ch];
    if (swap !== undefined) return swap;
    const c = ch.codePointAt(0) ?? 0;
    if (ch === "\n" || (c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || WIN_ANSI.has(ch)) return ch;
    return "?";
  }).join("");
}

const INK = "#111111";
const MUTED = "#555555";
const RULE = "#d4d4d4";
const HEAD = "#efefef";
const short = (h: string | null | undefined, n = 12) => (h ? `${h.slice(0, n)}…` : "none");
const stamp = (iso: string | null | undefined) => (iso ? `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC` : "");

interface Col {
  title: string;
  /** A share of the text width. */
  share: number;
  mono?: boolean;
}

export async function renderEvidencePdf(doc: EvidenceDocument, at: Date): Promise<Buffer> {
  const { default: PDFDocument } = await pdfkit();
  const pdf = new PDFDocument({
    size: "A4",
    margins: { top: 56, bottom: 64, left: 56, right: 56 },
    bufferPages: true,
    lang: "en",
    displayTitle: true,
    info: {
      Title: safe(`Release evidence: ${doc.release.name}`),
      Author: "TRiage",
      Subject: `Release ${doc.release.id}, manifest ${doc.manifestHash ?? "none"}`,
      Keywords: "release evidence, approvals, release policy, audit",
      CreationDate: at,
      ModDate: at,
    },
  });
  const chunks: Buffer[] = [];
  pdf.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    pdf.on("end", () => resolve(Buffer.concat(chunks)));
    pdf.on("error", reject);
  });

  const left = pdf.page.margins.left;
  const width = pdf.page.width - left - pdf.page.margins.right;
  const limit = () => pdf.page.height - pdf.page.margins.bottom;
  const ensure = (h: number) => {
    if (pdf.y + h > limit()) pdf.addPage();
  };
  const text = (s: string, o: { size?: number; bold?: boolean; mono?: boolean; color?: string } = {}) => {
    pdf
      .font(o.mono ? "Courier" : o.bold ? "Helvetica-Bold" : "Helvetica")
      .fontSize(o.size ?? 9)
      .fillColor(o.color ?? INK)
      .text(safe(s), left, pdf.y, { width });
  };
  const section = (title: string, note?: string) => {
    ensure(48);
    pdf.moveDown(0.9);
    text(title, { size: 12, bold: true });
    if (note) text(note, { size: 8, color: MUTED });
    pdf.moveDown(0.35);
  };
  const table = (cols: Col[], rows: string[][], empty: string) => {
    if (rows.length === 0) return text(empty, { color: MUTED });
    const total = cols.reduce((n, c) => n + c.share, 0);
    const widths = cols.map((c) => (c.share / total) * width);
    const fontOf = (c: Col, head: boolean) => (head ? "Helvetica-Bold" : c.mono ? "Courier" : "Helvetica");
    const row = (cells: string[], head: boolean) => {
      const size = 8;
      const heights = cells.map((cell, i) => {
        const col = cols[i] as Col;
        return pdf
          .font(fontOf(col, head))
          .fontSize(size)
          .heightOfString(safe(cell), { width: (widths[i] ?? 0) - 6 });
      });
      const h = Math.max(...heights) + 6;
      if (pdf.y + h > limit()) {
        pdf.addPage();
        if (!head)
          row(
            cols.map((c) => c.title),
            true,
          );
      }
      const y = pdf.y;
      if (head) pdf.rect(left, y, width, h).fill(HEAD);
      let x = left;
      cells.forEach((cell, i) => {
        const col = cols[i] as Col;
        pdf
          .font(fontOf(col, head))
          .fontSize(size)
          .fillColor(INK)
          .text(safe(cell), x + 3, y + 3, { width: (widths[i] ?? 0) - 6 });
        x += widths[i] ?? 0;
      });
      pdf.y = y + h;
      pdf
        .moveTo(left, pdf.y)
        .lineTo(left + width, pdf.y)
        .lineWidth(0.5)
        .strokeColor(RULE)
        .stroke();
    };
    row(
      cols.map((c) => c.title),
      true,
    );
    for (const r of rows) row(r, false);
    pdf.x = left;
  };

  // --- The release ---------------------------------------------------------------------------
  const r = doc.release;
  text("Release evidence", { size: 9, bold: true, color: MUTED });
  text(r.name, { size: 18, bold: true });
  pdf.moveDown(0.3);
  text(
    `${r.kind === "urgent" ? "Urgent fix" : "Normal release"} · ${r.status} · ${r.route.test} → ${r.route.production} · ${doc.workspace.name ?? doc.workspace.id}`,
    { color: MUTED },
  );
  text(
    `Created by ${r.createdBy ?? "someone"} at ${stamp(r.createdAt)}${r.finishedAt ? ` · finished ${stamp(r.finishedAt)}` : ""}`,
    { color: MUTED },
  );
  text(`Release ${r.id}`, { size: 8, mono: true, color: MUTED });
  text(`Manifest SHA-256 ${doc.manifestHash ?? "none"}`, { size: 8, mono: true, color: MUTED });
  pdf.moveDown(0.6);
  const signed = doc.approvals.filter((a) => a.passkey).length;
  const denied = doc.policy.decisions.filter((d) => !d.allow).length;
  const anchored = doc.audit.events.filter((e) => e.proof).length;
  text(
    `${doc.items.length} items · ${doc.approvals.length} decisions (${signed} signed with a passkey) · ` +
      `${doc.policy.decisions.length} policy decisions (${denied} denied) · ${doc.deployments.length} deploys · ` +
      `${doc.rollbacks.length} rollbacks · ${doc.audit.events.length} audit events (${anchored} anchored)`,
  );

  section("What it deploys", "In this order. The manifest above is the SHA-256 of this list as JSON.");
  table(
    [
      { title: "#", share: 4 },
      { title: "Kind", share: 10 },
      { title: "Ref", share: 18, mono: true },
      { title: "Version", share: 12, mono: true },
      { title: "Title", share: 40 },
    ],
    doc.items.map((i, n) => [String(n + 1), i.kind, i.ref, i.version ?? "", i.title ?? ""]),
    "No items.",
  );

  section("Stages");
  table(
    [
      { title: "Stage", share: 22, mono: true },
      { title: "Kind", share: 12 },
      { title: "Status", share: 12 },
      { title: "Started", share: 18 },
      { title: "Ended", share: 18 },
    ],
    doc.stages.map((s) => [s.id, s.kind, s.status, stamp(s.startedAt), stamp(s.endedAt)]),
    "No stages.",
  );

  section(
    "Approvals",
    "A passkey signature is a WebAuthn assertion whose challenge is the manifest's SHA-256: it covers exactly the items above.",
  );
  if (doc.approvals.length === 0) text("No decisions yet.", { color: MUTED });
  for (const a of doc.approvals) {
    ensure(54);
    text(
      `${a.actor ?? "Someone"} · ${a.role ?? ""} · ${a.decision === "approve" ? "approved" : "rejected"} ${a.stageId}`,
      {
        bold: true,
      },
    );
    text(
      `${stamp(a.at)} · via ${a.via} · manifest ${short(a.manifestHash, 16)} · ${a.counted ? "counted" : "not counted (the release changed)"}`,
      { size: 8, color: MUTED },
    );
    if (a.passkey)
      text(
        `Signed with passkey ${short(a.passkey.credential, 16)} for ${a.passkey.rpID} from ${a.passkey.origin}` +
          `${a.passkey.userVerified ? ", the person verified" : ""}, signature counter ${a.passkey.counter}.`,
        { size: 8 },
      );
    else text("Not signed with a passkey.", { size: 8, color: MUTED });
    if (a.evidence?.link) text(`Test evidence: ${a.evidence.link}`, { size: 8 });
    if (a.evidence?.runs?.length)
      text(`Test runs: ${a.evidence.runs.map((x) => `${x.test} ${x.result}`).join(", ")}`.slice(0, 1200), {
        size: 8,
      });
    if (a.comment) text(`"${a.comment}"`, { size: 8, color: MUTED });
    pdf.moveDown(0.4);
  }

  section(
    "Release policy",
    "Each decision names the policy pack that made it and the SHA-256 of what it was told.",
  );
  if (doc.policy.decisions.length === 0) text("The release policy made no decisions.", { color: MUTED });
  for (const d of doc.policy.decisions) {
    ensure(40);
    text(
      `${d.allow ? "Allowed" : "Denied"}: ${d.point}${d.stageId ? ` (${d.stageId})` : ""} for ${d.actor ?? "someone"} at ${stamp(d.at)}`,
      { bold: true, color: d.allow ? INK : "#8a1c1c" },
    );
    text(`Pack ${short(d.packHash, 16)} · input ${short(d.inputHash, 16)}`, {
      size: 8,
      mono: true,
      color: MUTED,
    });
    for (const f of d.deny) text(`deny  ${f.control}.${f.rule}: ${f.message}`, { size: 8 });
    for (const f of d.warn) text(`warn  ${f.control}.${f.rule}: ${f.message}`, { size: 8, color: MUTED });
    pdf.moveDown(0.3);
  }

  section("Overrides");
  table(
    [
      { title: "Who", share: 14 },
      { title: "Stage", share: 16, mono: true },
      { title: "Kind", share: 10 },
      { title: "Why", share: 40 },
      { title: "When", share: 18 },
    ],
    doc.overrides.map((o) => [o.actor ?? "", o.stageId, o.kind, o.justification ?? "", stamp(o.at)]),
    "No overrides.",
  );

  section("Deploys and rollbacks");
  table(
    [
      { title: "System", share: 8 },
      { title: "Ref", share: 18, mono: true },
      { title: "Status", share: 12 },
      { title: "RC", share: 5 },
      { title: "Deployed", share: 18 },
      { title: "Rolled back", share: 18 },
    ],
    doc.deployments.map((d) => [
      d.system,
      d.ref,
      d.status,
      d.rc === null || d.rc === undefined ? "" : String(d.rc),
      stamp(d.at),
      stamp(d.rolledBackAt),
    ]),
    "Nothing deployed.",
  );

  section(
    "Audit trail",
    "Each event's SHA-256 chains to the one before it; anchored events have a Merkle proof to a daily root TRiage signed.",
  );
  table(
    [
      { title: "Seq", share: 6 },
      { title: "When", share: 17 },
      { title: "Event", share: 18 },
      { title: "Who", share: 14 },
      { title: "Hash", share: 16, mono: true },
      { title: "Anchor", share: 11 },
    ],
    doc.audit.events.map((e) => [
      String(e.seq),
      stamp(e.createdAt),
      e.action,
      e.actorName ?? e.actorType,
      short(e.hash, 12),
      e.proof ? e.proof.day : "not yet",
    ]),
    "No audit events.",
  );

  section("How to check this pack");
  text(
    "manifest.json lists every file in this bundle with its SHA-256, and manifest.sig is TRiage's Ed25519 signature over it " +
      `(key ${Object.keys(doc.audit.keys)[0] ?? ""}, public key in public-key.pem). Run "node verify.mjs" in the unzipped folder: ` +
      "it checks the signature, the files, the manifest's hash, every passkey signature, every policy decision's input and " +
      "every audit event with its anchor, with Node and nothing else. VERIFY.md says how to check it by hand with OpenSSL.",
  );

  // Footers: the bottom margin is 0 while they're written, or pdfkit starts a new page (H.2).
  const range = pdf.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    pdf.switchToPage(i);
    const bottom = pdf.page.margins.bottom;
    pdf.page.margins.bottom = 0;
    pdf.font("Helvetica").fontSize(7).fillColor(MUTED);
    pdf.text(
      safe(
        `TRiage release evidence · ${r.id} · manifest ${short(doc.manifestHash, 16)} · page ${i + 1} of ${range.count}`,
      ),
      left,
      pdf.page.height - 44,
      { width, align: "center", lineBreak: false },
    );
    pdf.text("Not affiliated with SAP or ReleaseOwl.", left, pdf.page.height - 34, {
      width,
      align: "center",
      lineBreak: false,
    });
    pdf.page.margins.bottom = bottom;
  }
  pdf.end();
  return done;
}
