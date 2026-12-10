// proxy-smtp.ts — RFC 5321 SMTP / Submission (ports 25 & 587) server facade
// over YorePost Mail. Headless-safe; takes MailProxyFacade via injection.

import type { ProxyConn } from "../../vnet/internal/proxy/types.ts";
import { connSurface } from "../../vnet/internal/services.ts";
import {
  MAIL_ZONE,
  MAX_SMTP_DATA_BYTES,
  parseRfc5322,
  resolveRecipient,
  type MailProxyFacade,
} from "./proxy-format.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

type SmtpMode = "cmd" | "auth-plain" | "auth-login-user" | "auth-login-pass" | "data";

/** Handle one guest SMTP / Submission TCP connection. */
export function handleSmtpConnection(conn: ProxyConn, facade: MailProxyFacade): Promise<void> {
  return new Promise<void>((resolve) => {
    const surface = connSurface(conn.socket);
    let closed = false;
    let mode: SmtpMode = "cmd";
    let greeted = false;
    let mailFrom: string | null = null;
    let recipients: { pubkey: string; name: string }[] = [];
    let dataLines: string[] = [];
    let dataBytes = 0;
    let dataOverflow = false;
    let lineBuf = "";
    const queue: string[] = [];
    let draining = false;

    const finish = () => {
      if (closed) return;
      closed = true;
      resolve();
    };
    surface.onClose(finish);

    const sendLine = (line: string) => {
      if (closed) return;
      surface.write(enc.encode(`${line}\r\n`));
    };

    const resetTxn = () => {
      mailFrom = null;
      recipients = [];
      dataLines = [];
      dataBytes = 0;
      dataOverflow = false;
    };

    sendLine(`220 ${MAIL_ZONE} ESMTP YorePost`);

    async function processLine(line: string): Promise<void> {
      if (mode === "auth-plain") {
        mode = "cmd";
        if (line === "*") {
          sendLine("501 5.7.0 Authentication cancelled");
          return;
        }
        sendLine("235 2.7.0 Authentication successful");
        return;
      }
      if (mode === "auth-login-user") {
        if (line === "*") {
          mode = "cmd";
          sendLine("501 5.7.0 Authentication cancelled");
          return;
        }
        mode = "auth-login-pass";
        sendLine("334 UGFzc3dvcmQ6"); // "Password:"
        return;
      }
      if (mode === "auth-login-pass") {
        mode = "cmd";
        if (line === "*") {
          sendLine("501 5.7.0 Authentication cancelled");
          return;
        }
        sendLine("235 2.7.0 Authentication successful");
        return;
      }

      if (mode === "data") {
        if (line === ".") {
          mode = "cmd";
          if (dataOverflow) {
            resetTxn();
            sendLine("552 5.3.4 Message size exceeds fixed limit");
            return;
          }
          const raw = dataLines.join("\r\n");
          const parsed = parseRfc5322(raw);
          const targets = recipients.slice();
          resetTxn();
          try {
            const msgIds: string[] = [];
            for (const rcpt of targets) {
              const sent = await facade.send({
                to: rcpt.pubkey,
                toName: rcpt.name,
                subject: parsed.subject,
                body: parsed.body,
              });
              msgIds.push(sent.msgId);
            }
            if (targets[0]) conn.peerKey = targets[0].pubkey;
            sendLine(`250 2.0.0 OK queued ${msgIds.join(",")}`);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            sendLine(`451 4.3.0 Local delivery error: ${msg.replace(/[\r\n]+/g, " ")}`);
          }
          return;
        }
        // RFC 5321 §4.5.2 dot-unstuffing.
        const unstuffed = line.startsWith("..") ? line.slice(1) : line;
        dataBytes += enc.encode(unstuffed).byteLength + 2;
        if (dataBytes > MAX_SMTP_DATA_BYTES) {
          dataOverflow = true;
        } else {
          dataLines.push(unstuffed);
        }
        return;
      }

      const trimmed = line.trim();
      if (!trimmed) {
        sendLine("500 5.5.2 Empty command");
        return;
      }
      const space = trimmed.indexOf(" ");
      const verb = (space < 0 ? trimmed : trimmed.slice(0, space)).toUpperCase();
      const arg = space < 0 ? "" : trimmed.slice(space + 1).trim();

      switch (verb) {
        case "EHLO": {
          greeted = true;
          resetTxn();
          sendLine(`250-${MAIL_ZONE}`);
          sendLine(`250-SIZE ${String(MAX_SMTP_DATA_BYTES)}`);
          sendLine("250-8BITMIME");
          sendLine("250-SMTPUTF8");
          sendLine("250 AUTH PLAIN LOGIN");
          return;
        }
        case "HELO": {
          greeted = true;
          resetTxn();
          sendLine(`250 ${MAIL_ZONE}`);
          return;
        }
        case "AUTH": {
          const parts = arg.split(/\s+/).filter(Boolean);
          const mech = (parts[0] ?? "").toUpperCase();
          if (mech === "PLAIN") {
            if (parts.length >= 2) {
              sendLine("235 2.7.0 Authentication successful");
            } else {
              mode = "auth-plain";
              sendLine("334 ");
            }
            return;
          }
          if (mech === "LOGIN") {
            if (parts.length >= 2) {
              mode = "auth-login-pass";
              sendLine("334 UGFzc3dvcmQ6");
            } else {
              mode = "auth-login-user";
              sendLine("334 VXNlcm5hbWU6"); // "Username:"
            }
            return;
          }
          sendLine("504 5.5.4 Unrecognized authentication type");
          return;
        }
        case "MAIL": {
          if (!greeted) {
            // Many lightweight clients skip HELO/EHLO; stay lenient like Postfix.
            greeted = true;
          }
          const m = /^FROM\s*:\s*(.*)$/i.exec(arg);
          if (!m) {
            sendLine("501 5.5.4 Syntax: MAIL FROM:<address>");
            return;
          }
          resetTxn();
          mailFrom = (m[1] ?? "").trim();
          sendLine("250 2.1.0 OK");
          return;
        }
        case "RCPT": {
          if (mailFrom === null) {
            sendLine("503 5.5.1 Need MAIL command");
            return;
          }
          const m = /^TO\s*:\s*(.*)$/i.exec(arg);
          if (!m) {
            sendLine("501 5.5.4 Syntax: RCPT TO:<address>");
            return;
          }
          // Strip optional ESMTP parameters (e.g. NOTIFY=...) after closing '>'.
          let rawAddr = (m[1] ?? "").trim();
          const closeAngle = rawAddr.indexOf(">");
          if (rawAddr.startsWith("<") && closeAngle > 0) {
            rawAddr = rawAddr.slice(0, closeAngle + 1);
          } else {
            const sp = rawAddr.indexOf(" ");
            if (sp > 0) rawAddr = rawAddr.slice(0, sp);
          }
          const resolved = resolveRecipient(
            rawAddr,
            facade.peers(),
            facade.ownIdentity(),
            conn.destAddr,
          );
          if (!resolved.ok) {
            sendLine(`${String(resolved.code)} ${resolved.message}`);
            return;
          }
          if (!recipients.some((r) => r.pubkey === resolved.pubkey)) {
            recipients.push({ pubkey: resolved.pubkey, name: resolved.name });
          }
          sendLine("250 2.1.5 OK");
          return;
        }
        case "DATA": {
          if (mailFrom === null || recipients.length === 0) {
            sendLine("503 5.5.1 Need RCPT command");
            return;
          }
          mode = "data";
          dataLines = [];
          dataBytes = 0;
          dataOverflow = false;
          sendLine("354 End data with <CR><LF>.<CR><LF>");
          return;
        }
        case "RSET": {
          resetTxn();
          sendLine("250 2.0.0 OK");
          return;
        }
        case "NOOP": {
          sendLine("250 2.0.0 OK");
          return;
        }
        case "VRFY": {
          sendLine("252 2.5.0 Cannot VRFY user, but will accept message");
          return;
        }
        case "QUIT": {
          sendLine(`221 2.0.0 ${MAIL_ZONE} Bye`);
          surface.close();
          return;
        }
        default: {
          sendLine("502 5.5.1 Command not implemented");
          return;
        }
      }
    }

    async function drain(): Promise<void> {
      if (draining) return;
      draining = true;
      try {
        while (!closed && queue.length > 0) {
          const line = queue.shift();
          if (line === undefined) break;
          await processLine(line);
        }
      } finally {
        draining = false;
      }
    }

    surface.onData((chunk) => {
      lineBuf += dec.decode(chunk, { stream: true });
      for (;;) {
        const nl = lineBuf.indexOf("\n");
        if (nl < 0) break;
        const rawLine = lineBuf.slice(0, nl);
        lineBuf = lineBuf.slice(nl + 1);
        const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
        queue.push(line);
      }
      void drain().catch(() => {
        surface.close();
      });
    });
  });
}
