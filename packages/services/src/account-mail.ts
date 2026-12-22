import type { AuthOptions } from "./auth";
import type { smtpMailer } from "./releases/mail";

type SendLink = NonNullable<AuthOptions["sendLink"]>;
const MESSAGES: Record<Parameters<SendLink>[2], { subject: string; text: string }> = {
  verify: {
    subject: "Verify your TRiage email address",
    text: "Verify your TRiage email address by opening this link:",
  },
  reset: {
    subject: "Reset your TRiage password",
    text: "Choose a new TRiage password with this link. It works once and expires in an hour.\nIf you didn't ask for it, ignore this email.",
  },
  invitation: {
    subject: "You're invited to a TRiage team",
    text: "Join the team on TRiage by opening this link and signing in with this email address:",
  },
};
const escapeHtml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** Sends account links by email. Only a verification reports a failure to the person who asked for it. */
export function accountMailer(
  mail: ReturnType<typeof smtpMailer> | undefined,
  warn: (purpose: string, reason: string) => void,
): SendLink {
  return async (to, url, purpose) => {
    if (!mail) {
      if (purpose === "verify") throw new Error("Email verification is disabled");
      warn(purpose, "no email transport configured: link not sent");
      return;
    }
    const { subject, text: intro } = MESSAGES[purpose];
    const text = intro + "\n\n" + url;
    const sent = mail({ to: [to], subject, text, html: "<pre>" + escapeHtml(text) + "</pre>" });
    if (purpose === "verify") return sent;
    // An invitation stands without its email, since the admin can copy the link. Waiting for a reset
    // email, or failing with it, would show whether the address has an account.
    void sent.catch(() => warn(purpose, "email not delivered"));
  };
}
