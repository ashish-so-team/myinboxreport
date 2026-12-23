import { afterEach, describe, expect, test } from "bun:test"
import { ImapFlow } from "imapflow"

import { ConnectError, QUIET, signIn } from "./connect"
import { fakeServer, type FakeFolder } from "./fake-server"
import { BATCH, foldersToRead, HEADERS, readMailbox } from "./read"

const SINCE = Date.UTC(2026, 11, 1)
const open: { close: () => void }[] = []
afterEach(() => {
  for (const it of open.splice(0)) it.close()
})

async function serve(
  folders: FakeFolder[],
  more: { dropAt?: RegExp; password?: string } = {}
) {
  const server = await fakeServer({ folders, ...more })
  open.push(server)
  // The tests alone make a client without TLS; `connect` cannot.
  const client = new ImapFlow({
    host: "127.0.0.1",
    port: server.port,
    secure: false,
    doSTARTTLS: false,
    auth: { user: "me@example.com", pass: "secret" },
    ...QUIET,
  })
  open.push(client)
  return { server, client }
}

const HELLO = `From: =?UTF-8?Q?Ash=C3=A1?= <Asha@Example.com>
To: Me <me@example.com>, Team: ben@example.com, cy@example.com;
Subject: =?UTF-8?B?SGVsbG8g8J+Riw==?=
Message-ID: <1@example.com>
References: <0@example.com>
In-Reply-To: <0@example.com>
`

describe("reading a mailbox", () => {
  test("gives clean headers for each message", async () => {
    const { client } = await serve([
      {
        name: "INBOX",
        messages: [
          { headers: HELLO, seen: false, size: 4321 },
          {
            headers: `From: News <news@example.com>\nList-Id: News <n.example.com>\nList-Unsubscribe: <https://example.com/u>\n`,
            seen: true,
          },
        ],
      },
    ])
    await signIn(client)
    const read = await readMailbox(client, { since: SINCE })
    expect(read.skipped).toEqual([])
    expect(read.sentFolder).toBe(false)
    expect(read.messages[0]).toEqual({
      ref: "INBOX:1",
      messageId: "<1@example.com>",
      replyTo: ["<0@example.com>"],
      receivedAt: Date.UTC(2026, 11, 10, 9),
      sizeBytes: 4321,
      unread: true,
      from: { address: "asha@example.com", name: "Ashá" },
      to: [
        { address: "me@example.com", name: "Me" },
        { address: "ben@example.com", name: "" },
        { address: "cy@example.com", name: "" },
      ],
      cc: [],
      subject: "Hello 👋",
      listId: null,
      automated: false,
      sent: false,
    })
    expect(read.messages[1]).toMatchObject({
      listId: "n.example.com",
      automated: true,
      unread: false,
    })
  })

  test("sends only commands that read, and asks for no body", async () => {
    const { server, client } = await serve([
      { name: "INBOX", messages: [{ headers: HELLO }] },
      { name: "Sent", use: "\\Sent", messages: [{ headers: HELLO }] },
    ])
    await signIn(client)
    await readMailbox(client, { since: SINCE })
    const allowed =
      /^(?:CAPABILITY|ID |LOGIN |NAMESPACE|LIST |LSUB |EXAMINE |UID SEARCH |UID FETCH |NOOP|LOGOUT)/
    expect(server.commands.filter((c) => !allowed.test(c))).toEqual([])
    const fetches = server.commands.filter((c) => c.startsWith("UID FETCH"))
    expect(fetches.length).toBe(2)
    for (const fetch of fetches) {
      const parts = fetch.match(/(?:BODY|RFC822|BINARY)[^\s()]*/g) ?? []
      expect(parts.toSorted()).toEqual([
        "BODY.PEEK[HEADER.FIELDS",
        "RFC822.SIZE",
      ])
      expect(fetch.toUpperCase()).toContain(
        `[HEADER.FIELDS (${HEADERS.join(" ").toUpperCase()})]`
      )
    }
  })

  test("reads a large folder in batches, and tells how far it is", async () => {
    const total = BATCH * 2 + 1
    const { server, client } = await serve([
      {
        name: "INBOX",
        messages: Array.from({ length: total }, (_, i) => ({
          headers: `From: a@example.com\nMessage-ID: <${i}@x>\n`,
        })),
      },
    ])
    await signIn(client)
    const seen: number[] = []
    const read = await readMailbox(client, {
      since: SINCE,
      onProgress: (p) => seen.push(p.read),
    })
    expect(read.messages).toHaveLength(total)
    expect(seen).toEqual([BATCH, BATCH * 2, total])
    expect(
      server.commands.filter((c) => c.startsWith("UID FETCH"))
    ).toHaveLength(3)
  })

  test("a message that can't be read is listed with its reason", async () => {
    const { client } = await serve([
      {
        name: "INBOX",
        messages: [
          { headers: HELLO },
          { headers: HELLO, vanished: true },
          { headers: `Subject: ${"x".repeat(300 * 1024)}\n` },
        ],
      },
    ])
    await signIn(client)
    const read = await readMailbox(client, { since: SINCE })
    expect(read.messages).toHaveLength(1)
    expect(read.skipped.toSorted((a, b) => (a.ref < b.ref ? -1 : 1))).toEqual([
      { ref: "INBOX:2", reason: "The server did not return it." },
      { ref: "INBOX:3", reason: "Its headers are too large to read." },
    ])
  })

  test("holds to the exact start, whatever day the server searches by", async () => {
    const { client } = await serve([
      {
        name: "INBOX",
        messages: [
          { headers: HELLO, date: "30-Nov-2026 23:59:59 +0000" },
          { headers: HELLO, date: " 1-Dec-2026 00:00:00 +0000" },
        ],
      },
    ])
    await signIn(client)
    const read = await readMailbox(client, { since: SINCE })
    expect(read.messages.map((m) => m.ref)).toEqual(["INBOX:2"])
  })

  test("a dropped connection is an error, never half a report", async () => {
    const { client } = await serve(
      [{ name: "INBOX", messages: [{ headers: HELLO }] }],
      { dropAt: /^UID FETCH/ }
    )
    await signIn(client)
    await expect(readMailbox(client, { since: SINCE })).rejects.toThrow()
  })

  test("a refused password says so, and is tried once", async () => {
    const { server, client } = await serve([], { password: "other" })
    const error = await signIn(client).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ConnectError)
    expect((error as ConnectError).reason).toBe("refused-sign-in")
    expect((error as ConnectError).detail).not.toContain("secret")
    expect(server.commands.filter((c) => /^LOGIN/.test(c))).toHaveLength(1)
  })
})

describe("which folders are read", () => {
  const folder = (path: string, specialUse?: string, ...flags: string[]) => ({
    path,
    specialUse: specialUse as string,
    flags: new Set(flags),
  })
  test("all but Junk, Trash, Drafts and ones that can't be opened", () => {
    expect(
      foldersToRead([
        folder("INBOX"),
        folder("Sent", "\\Sent"),
        folder("Junk", "\\Junk"),
        folder("Trash", "\\Trash"),
        folder("Drafts", "\\Drafts"),
        folder("Parent", undefined, "\\Noselect"),
        folder("Parent/Work"),
      ]).map((f) => f.path)
    ).toEqual(["INBOX", "Sent", "Parent/Work"])
  })
  test("where one folder holds everything, that one and Sent", () => {
    expect(
      foldersToRead([
        folder("INBOX"),
        folder("Label"),
        folder("[Gmail]/All Mail", "\\All"),
        folder("[Gmail]/Sent Mail", "\\Sent"),
      ]).map((f) => f.path)
    ).toEqual(["[Gmail]/All Mail", "[Gmail]/Sent Mail"])
  })
})
