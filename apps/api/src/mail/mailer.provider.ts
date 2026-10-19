import { Logger } from "@nestjs/common";
import nodemailer from "nodemailer";
import { ConsoleMailer } from "./console.mailer";
import { MAILER, type MailerPort } from "./mailer.port";
import { SmtpMailer } from "./smtp.mailer";

const DEFAULT_SMTP_PORT = 587;

/** Une variable vide ou blanche (compose `${VAR:-}`, .env.example) est traitée comme absente. */
function nonBlank(v?: string): string | undefined {
  return v?.trim() ? v.trim() : undefined;
}

export function buildMailer(
  env: NodeJS.ProcessEnv,
  createTransport: typeof nodemailer.createTransport = nodemailer.createTransport,
): MailerPort {
  const host = nonBlank(env.SMTP_HOST);
  if (!host) return new ConsoleMailer();

  const mailFrom = nonBlank(env.MAIL_FROM);
  if (!mailFrom) throw new Error("MAIL_FROM est requis quand SMTP_HOST est défini");

  const user = nonBlank(env.SMTP_USER);
  const transport = createTransport({
    host,
    port: Number(nonBlank(env.SMTP_PORT) ?? DEFAULT_SMTP_PORT),
    secure: nonBlank(env.SMTP_SECURE) === "true",
    auth: user ? { user, pass: nonBlank(env.SMTP_PASSWORD) } : undefined,
  });
  return new SmtpMailer(transport, mailFrom);
}

export const mailerProvider = {
  provide: MAILER,
  useFactory: (): MailerPort => {
    const mailer = buildMailer(process.env);
    if (!mailer.configured) {
      new Logger("Mailer").warn("SMTP non configuré : mode console, aucun email ne part.");
    }
    return mailer;
  },
};
