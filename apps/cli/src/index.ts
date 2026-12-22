#!/usr/bin/env node
import { sarif, Triage } from "@triage/sdk";
import { Command, Option } from "commander";

const program = new Command().name("triage");
program
  .command("review <change>")
  .requiredOption("--target <system>")
  .addOption(new Option("--format <format>").choices(["json", "sarif", "text"]).default("text"))
  .option("--key <idempotency-key>")
  .action(async (change: string, o: { target: string; format: string; key?: string }) => {
    const sdk = new Triage(
      process.env.TRIAGE_API_URL ?? "http://localhost:8040",
      process.env.TRIAGE_TOKEN ?? "",
    );
    const r = await sdk.review(change, o.target, o.key);
    console.log(
      o.format === "text"
        ? [r.change, r.target, r.decision, "RC " + r.rc, r.basis].join(" ")
        : JSON.stringify(o.format === "sarif" ? sarif(r) : r, null, 2),
    );
    if (r.decision === "BLOCK") process.exitCode = 2;
  });
program.parseAsync().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
