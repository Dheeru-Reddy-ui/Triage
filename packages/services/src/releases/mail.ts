/**
 * Email for approval requests (plan P8): Nodemailer over the server's SMTP_URL (for example Gmail
 * with an app password). Without SMTP_URL nothing is sent and the notification says so.
 */
import { createTransport } from "nodemailer";
import type { Delivery } from "./notify";

export function smtpMailer(
  url: string,
  from = "TRiage <no-reply@triage.local>",
): NonNullable<Delivery["mail"]> {
  const transport = createTransport(url);
  return async (m) => {
    await transport.sendMail({ from, to: m.to, subject: m.subject, text: m.text, html: m.html });
  };
}
