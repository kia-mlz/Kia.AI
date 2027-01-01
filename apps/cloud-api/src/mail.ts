/**
 * Mail delivery for account emails (email verification, password reset).
 *
 * Production needs an approved email provider and credentials. Until then the
 * development server uses `DevMailer`, which keeps the messages in memory and
 * prints them to stdout so an operator can copy the link.
 */

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(message: MailMessage): void | Promise<void>;
}

export interface DevMailerOptions {
  /** Where messages go. Defaults to `console.log`. Tests pass a collector. */
  write?: (line: string) => void;
  /** Keep messages in `messages` for inspection. Defaults to true. */
  keep?: boolean;
}

/** Development mailer: no network, no email leaves the machine. */
export class DevMailer implements Mailer {
  readonly messages: MailMessage[] = [];
  private readonly write: (line: string) => void;
  private readonly keep: boolean;

  constructor(options: DevMailerOptions = {}) {
    this.write = options.write ?? ((line) => console.log(line));
    this.keep = options.keep ?? true;
  }

  send(message: MailMessage): void {
    if (this.keep) this.messages.push(message);
    this.write(`[dev-mail] to=${message.to} subject=${message.subject}\n${message.text}`);
  }
}
