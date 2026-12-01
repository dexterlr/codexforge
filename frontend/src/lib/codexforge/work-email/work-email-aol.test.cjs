/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const { once } = require("node:events");
const { ImapFlow } = require("imapflow");
require("../../../../scripts/codexforge-brain-runtime.cjs");
const { listAolInbox, readAolMessage } = require("./work-email-aol.server.ts");

test("AOL lists headers and reads only the text body, preserving unseen flags on the wire", async (t) => {
  const commands = [];
  const html = "<p>Review at two.</p><img src='https://example.invalid/tracker'>";
  const mime = "Content-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n";
  const envelope = '("Thu, 26 Nov 2026 10:00:00 +0000" "Design" (("Team" NIL "team" "example.invalid")) NIL NIL NIL NIL NIL NIL NIL)';
  const structure = '(("APPLICATION" "PDF" ("NAME" "report.pdf") NIL NIL "BASE64" 500)("TEXT" "HTML" ("CHARSET" "UTF-8") NIL NIL "8BIT" ' + Buffer.byteLength(html) + ' 1) "MIXED")';
  const mail = { email: "operator@example.invalid", accessToken: "example" };
  const capabilities = "IMAP4rev1 AUTH=OAUTHBEARER SASL-IR";
  const server = net.createServer(socket => {
    socket.write("* OK [CAPABILITY " + capabilities + "] Test mail server\r\n");
    socket.setEncoding("utf8");
    let pending = "";
    socket.on("data", chunk => {
      pending += chunk;
      while (pending.includes("\r\n")) {
        const end = pending.indexOf("\r\n");
        const line = pending.slice(0, end);
        pending = pending.slice(end + 2);
        const tag = line.split(" ", 1)[0];
        const command = line.slice(tag.length + 1);
        commands.push(command);
        let data = "";
        let result = "OK done";
        if (/^CAPABILITY$/i.test(command)) data = "* CAPABILITY " + capabilities + "\r\n";
        else if (command.startsWith("AUTHENTICATE OAUTHBEARER ")) {
          const auth = Buffer.from(command.split(" ")[2], "base64").toString("utf8");
          if (!auth.startsWith("n,a=" + mail.email + ",") || !auth.includes("\x01auth=Bearer " + mail.accessToken + "\x01")) {
            result = "NO invalid test credential";
          }
        } else if (/^(?:LIST|LSUB) /i.test(command)) data = '* LIST () "/" "INBOX"\r\n';
        else if (/^EXAMINE /i.test(command)) {
          data = "* FLAGS (\\Seen)\r\n* 1 EXISTS\r\n* OK [UIDVALIDITY 99] valid\r\n* OK [UIDNEXT 8] next\r\n";
          result = "OK [READ-ONLY] examined";
        } else if (/^(?:UID )?FETCH /.test(command)) {
          const fields = ["UID 7"];
          if (command.includes("ENVELOPE")) fields.push("ENVELOPE " + envelope);
          if (command.includes("INTERNALDATE")) fields.push('INTERNALDATE "26-Nov-2026 10:00:00 +0000"');
          if (command.includes("BODYSTRUCTURE")) fields.push("BODYSTRUCTURE " + structure);
          if (command.includes("RFC822.SIZE")) fields.push("RFC822.SIZE 800");
          if (command.includes("BODY.PEEK[2.MIME]")) fields.push("BODY[2.MIME] {" + Buffer.byteLength(mime) + "}\r\n" + mime);
          if (command.includes("BODY.PEEK[2]")) fields.push("BODY[2]<0> {" + Buffer.byteLength(html) + "}\r\n" + html);
          data = "* 1 FETCH (" + fields.join(" ") + ")\r\n";
        } else result = "BAD unexpected command";
        socket.write(data + tag + " " + result + "\r\n");
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());

  const connect = ImapFlow.prototype.connect;
  t.mock.method(ImapFlow.prototype, "connect", function () {
    assert.equal(this.host, "imap.aol.com");
    assert.equal(this.port, 993);
    assert.equal(this.secureConnection, true);
    assert.equal(this.options.tls.rejectUnauthorized, true);
    this.options.transport = {
      connect: (_options, ready) => net.connect(server.address().port, "127.0.0.1", ready),
    };
    return connect.call(this);
  });

  const inbox = await listAolInbox(mail.email, mail.accessToken);
  assert.deepEqual(inbox, [{ id: "99.7", subject: "Design", from: "Team <team@example.invalid>", date: "2026-11-26T10:00:00.000Z" }]);
  const message = await readAolMessage(mail.email, mail.accessToken, inbox[0].id);
  assert.deepEqual(message, { ...inbox[0], body: "Review at two.", truncated: false });
  await assert.rejects(readAolMessage(mail.email, mail.accessToken, "98.7"), { status: 404 });
  assert.equal(commands.filter(line => line.startsWith("EXAMINE ")).length, 3);
  assert.ok(commands.some(line => line.includes("BODY.PEEK[2]")));
  assert.ok(commands.every(line => !/\b(?:SELECT|STORE|EXPUNGE|APPEND|MOVE|COPY|CLOSE)\b|BODY\[|PEEK\[1/.test(line)));
});

test("AOL rejects invalid IDs before connecting and strips sensitive authentication errors", async t => {
  const connect = t.mock.method(ImapFlow.prototype, "connect", async () => {
    throw Object.assign(new Error("sensitive provider response"), { authenticationFailed: true });
  });
  for (const id of ["", "7:*", "1.0", "1.4294967296", "1.7\r\nSTORE"]) {
    await assert.rejects(readAolMessage("user", "example", id), { status: 400 });
  }
  assert.equal(connect.mock.callCount(), 0);
  await assert.rejects(listAolInbox("user", "example"), error =>
    error.status === 401 && !error.message.includes("sensitive"));
});
