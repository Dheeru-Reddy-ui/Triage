/**
 * The release workflows' runtime (plan P8, ADR-023): the activities with what they send through, as
 * the API (workflows embedded) and apps/worker both build them from the server's settings.
 */

import type { LandscapeIndex } from "@triage/core";
import type { Db } from "@triage/db";
import type { ActivityFn } from "@triage/workflows/engine";
import type { EventBus } from "../bus";
import type { CleanCore } from "../cleancore/index";
import type { PolicyEngine } from "../policy/engine";
import { webhookActivity } from "../webhooks";
import { releaseActivities } from "./activities";
import { linkKey } from "./links";
import { smtpMailer } from "./mail";

export interface ReleaseRuntimeOptions {
  db: Db;
  landscape: () => LandscapeIndex;
  prepare?: ((system: string) => Promise<void>) | undefined;
  bus?: EventBus | undefined;
  /** Approval links are signed with a key derived from it. */
  authSecret: string;
  /** The web app's address, for links in messages. */
  webUrl: string;
  slackToken?: string | undefined;
  smtpUrl?: string | undefined;
  /** Opens a workspace's sealed Teams webhook. */
  openSecret?: ((workspaceId: string, label: string, sealed: Buffer) => Promise<string>) | undefined;
  /** The release policy (P9); the API shares its engine (and so its compiled packs) with the routes. */
  policy?: PolicyEngine | undefined;
  /** Clean-core levels for the policy's clean_core control (P10), when the catalog is loaded. */
  cleanCore?: CleanCore | undefined;
}

export interface ReleaseRuntime {
  activities: Record<string, ActivityFn>;
  links: { key: Buffer; webUrl: string };
}

export function releaseRuntime(o: ReleaseRuntimeOptions): ReleaseRuntime {
  const links = { key: linkKey(o.authSecret), webUrl: o.webUrl.replace(/\/$/, "") };
  const activities = releaseActivities({
    db: o.db,
    landscape: o.landscape,
    prepare: o.prepare,
    bus: o.bus,
    links,
    policy: o.policy,
    cleanCore: o.cleanCore,
    delivery: {
      slackToken: o.slackToken,
      mail: o.smtpUrl ? smtpMailer(o.smtpUrl) : undefined,
      openSecret: o.openSecret,
    },
  });
  return { activities: { ...activities, "webhook.deliver": webhookActivity(o) }, links };
}
