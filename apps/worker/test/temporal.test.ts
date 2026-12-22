/**
 * The Temporal side of ADR-023. Offline: Temporal bundles the workflows into its deterministic sandbox
 * (it refuses code that imports Node's modules), and TRiage's activities run in Temporal's activity
 * context with the information TRiage's engine gives them. The full run on a Temporal test server,
 * skipping time to a 02:00 window, needs that server's binary, which Temporal downloads on first use:
 * it runs only with TRIAGE_TEMPORAL_TESTS=1.
 */
import { MockActivityEnvironment, TestWorkflowEnvironment } from "@temporalio/testing";
import { bundleWorkflowCode, DefaultLogger, Runtime, Worker } from "@temporalio/worker";
import { NonRetryableError } from "@triage/workflows";
import type { ActivityFn } from "@triage/workflows/engine";
import { ACTIVITIES, type ReleaseInput } from "@triage/workflows/release";
import { type Envelope, temporalId } from "@triage/workflows/temporal/shared";
import { describe, expect, it } from "vitest";
import { type TemporalActivity, temporalActivities, workflowsPath } from "../src/temporal";

const quiet = new DefaultLogger("ERROR");

describe("TRiage's workflows on Temporal", () => {
  it("bundle for Temporal's sandbox", async () => {
    const { code } = await bundleWorkflowCode({ workflowsPath, logger: quiet });
    expect(code.length).toBeGreaterThan(10_000);
    for (const type of ["release", "reviewChange", "rollback", "webhook"]) expect(code).toContain(type);
  }, 120_000);

  it("run TRiage's activities in Temporal's activity context", async () => {
    const seen: unknown[] = [];
    const acts = temporalActivities({
      "demo.echo": async (input, info) => {
        seen.push(input);
        return {
          key: info.key,
          attempt: info.attempt,
          workspace: info.workspaceId,
          run: info.runId,
          seq: info.seq,
        };
      },
      "demo.refuse": async () => {
        throw new NonRetryableError("the transport doesn't exist");
      },
      "demo.flaky": async () => {
        throw new Error("SAP timed out");
      },
    } satisfies Record<string, ActivityFn>);
    const env = new MockActivityEnvironment({ attempt: 2 }, { logger: quiet });
    const call = {
      workspaceId: "w-1",
      runId: "release:r-1",
      seq: 7,
      key: "r-1:K4P:item-1",
      input: { ref: "K4DK900231" },
    };
    expect(await env.run(acts["demo.echo"] as TemporalActivity, call)).toEqual({
      key: "r-1:K4P:item-1",
      attempt: 2,
      workspace: "w-1",
      run: "release:r-1",
      seq: 7,
    });
    expect(seen).toEqual([{ ref: "K4DK900231" }]);
    await expect(env.run(acts["demo.refuse"] as TemporalActivity, call)).rejects.toMatchObject({
      nonRetryable: true,
      type: "NonRetryableError",
      message: "the transport doesn't exist",
    });
    await expect(env.run(acts["demo.flaky"] as TemporalActivity, call)).rejects.toMatchObject({
      message: "SAP timed out",
    });
    expect(temporalId("w-1", "release:r-1")).toBe("w-1/release:r-1");
  });

  // Needs Temporal's time-skipping test server, downloaded on first use (ask before enabling).
  it.skipIf(process.env.TRIAGE_TEMPORAL_TESTS !== "1")(
    "wait for the 02:00 window with time skipped, then deploy once",
    async () => {
      Runtime.install({ logger: quiet });
      const env = await TestWorkflowEnvironment.createTimeSkipping();
      try {
        const calls: string[] = [];
        let opensAt = 0;
        const stub = (name: string, result: (input: never) => unknown): [string, ActivityFn] => [
          name,
          async (input) => {
            calls.push(name);
            return result(input as never);
          },
        ];
        const fns = Object.fromEntries([
          stub(ACTIVITIES.update, () => undefined),
          stub(ACTIVITIES.validate, () => ({ ok: true, problems: [] })),
          stub(ACTIVITIES.window, () => {
            if (opensAt === 0) {
              const next = new Date();
              next.setUTCHours(26, 0, 0, 0);
              opensAt = next.getTime();
              return { openNow: false, opensAt };
            }
            return { openNow: true, closesAt: opensAt + 2 * 3_600_000 };
          }),
          stub(ACTIVITIES.deploy("transport"), () => ({
            ok: true,
            rc: 0,
            deploymentId: "d-1",
            message: "imported",
          })),
        ]);
        const attempts: number[] = [];
        fns["webhook.deliver"] = async (_, info) => {
          attempts.push(info.attempt);
          if (info.attempt === 1) throw new Error("Temporary delivery failure");
          return { status: 204 };
        };
        const worker = await Worker.create({
          connection: env.nativeConnection,
          taskQueue: "triage-test",
          workflowsPath,
          activities: temporalActivities(fns),
        });
        const input: ReleaseInput = {
          releaseId: "r-1",
          name: "Campaign pricing",
          kind: "normal",
          manifestHash: "0".repeat(64),
          items: [{ id: "item-1", kind: "transport", ref: "K4DK900224" }],
          stages: [
            { id: "validate", kind: "validate" },
            { id: "window-K4P", kind: "window", system: "K4P" },
            { id: "deploy-K4P", kind: "deploy", system: "K4P" },
          ],
        };
        const args: [Envelope] = [{ workspaceId: "w-1", runId: "release:r-1", input }];
        // Temporal's time-skipping lock belongs to the entire test environment.
        // Wait for one workflow at a time so one result cannot relock the other's clock.
        const { result, delivery } = await worker.runUntil(async () => {
          const delivery = await env.client.workflow.execute("webhook", {
            taskQueue: "triage-test",
            workflowId: temporalId("w-1", "delivery-1"),
            args: [{ workspaceId: "w-1", runId: "delivery-1", input: { id: "delivery-1" } }],
          });
          const result = await env.client.workflow.execute("release", {
            taskQueue: "triage-test",
            workflowId: temporalId("w-1", "release:r-1"),
            args,
          });
          return { result, delivery };
        });
        expect(delivery).toEqual({ status: 204 });
        expect(attempts).toEqual([1, 2]);
        expect(result).toMatchObject({ status: "done", deployed: ["d-1"] });
        expect(await env.currentTimeMs()).toBeGreaterThanOrEqual(opensAt);
        expect(calls.filter((c) => c === ACTIVITIES.deploy("transport"))).toHaveLength(1);
        expect(calls.filter((c) => c === ACTIVITIES.window)).toHaveLength(2);
      } finally {
        await env.teardown();
      }
    },
    300_000,
  );
});
