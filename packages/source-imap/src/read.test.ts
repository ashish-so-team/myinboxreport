import { afterEach, describe, expect, test } from "bun:test"
import { ImapFlow } from "imapflow"

import { clientOptions, connect, ConnectError, QUIET, signIn } from "./connect"
import { fakeServer, type FakeFolder } from "./fake-server"
import {
  BATCH,
  batches,
  foldersToRead,
  HEADERS,
  ReadError,
  readMailbox,
} from "./read"

const SINCE = Date.UTC(2026, 11, 1)
const open: { close: () => void }[] = []
afterEach(() => {
  for (const it of open.splice(0)) it.close()
})

async function serve(
  folders: FakeFolder[],
  more: Omit<Parameters<typeof fakeServer>[0], "folders"> = {}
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
      folder: "INBOX",
      serverId: null,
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

  // The commands the library sends depend on what the server says it can
  // do, so a plain server alone would prove little.
  const SERVERS = {
    plain: "",
    Gmail:
      "SASL-IR AUTH=PLAIN ID NAMESPACE UNSELECT IDLE XLIST CHILDREN X-GM-EXT-1 UIDPLUS COMPRESS=DEFLATE ENABLE MOVE CONDSTORE ESEARCH UTF8=ACCEPT LIST-EXTENDED LIST-STATUS SPECIAL-USE",
    "a new one":
      "AUTH=PLAIN IMAP4rev2 ID NAMESPACE ENABLE CONDSTORE QRESYNC COMPRESS=DEFLATE OBJECTID UIDONLY MESSAGELIMIT=1000 WITHIN LIST-EXTENDED SPECIAL-USE UTF8=ACCEPT",
  }
  for (const [name, can] of Object.entries(SERVERS))
    test(`sends only commands that read, and asks for no body: ${name}`, async () => {
      const { server, client } = await serve(
        [
          { name: "INBOX", messages: [{ headers: HELLO }] },
          { name: "Sent", use: "\\Sent", messages: [{ headers: HELLO }] },
        ],
        { can }
      )
      await signIn(client)
      expect(
        (await readMailbox(client, { since: SINCE })).messages
      ).toHaveLength(2)
      await client.logout()
      const allowed =
        /^(?:CAPABILITY$|ID |LOGIN |AUTHENTICATE PLAIN|NAMESPACE$|X?LIST |LSUB |EXAMINE |UID SEARCH |UID FETCH |NOOP$|LOGOUT$)/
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
      const id = server.commands.find((c) => c.startsWith("ID "))
      if (id) expect(id).not.toMatch(/os-version|postal/i)
    })

  test("a search the server stops early is carried on to the end", async () => {
    const messages = Array.from({ length: 25 }, () => ({ headers: HELLO }))
    const { server, client } = await serve([{ name: "INBOX", messages }], {
      searchLimit: 10,
    })
    await signIn(client)
    const read = await readMailbox(client, { since: SINCE })
    expect(read.messages).toHaveLength(25)
    expect(
      server.commands.filter((c) => c.startsWith("UID SEARCH"))
    ).toHaveLength(3)
  })

  test("a search cut short without saying where is an error", async () => {
    const messages = Array.from({ length: 25 }, () => ({ headers: HELLO }))
    const { client } = await serve([{ name: "INBOX", messages }], {
      searchLimit: 10,
      searchLimitSilent: true,
    })
    await signIn(client)
    await expect(readMailbox(client, { since: SINCE })).rejects.toThrow(
      ReadError
    )
  })

  test("a message sent in two parts is one message", async () => {
    const { client } = await serve(
      [{ name: "INBOX", messages: [{ headers: HELLO }, { headers: HELLO }] }],
      { split: true }
    )
    await signIn(client)
    const read = await readMailbox(client, { since: SINCE })
    expect(read.skipped).toEqual([])
    expect(read.messages.map((m) => [m.ref, m.subject, m.sizeBytes])).toEqual([
      ["INBOX:1", "Hello 👋", 1000],
      ["INBOX:2", "Hello 👋", 1000],
    ])
  })

  test("drafts in Gmail's All Mail are not read, and its ids are kept", async () => {
    const { server, client } = await serve(
      [
        {
          name: "All",
          use: "\\All",
          messages: [
            { headers: HELLO, gmailId: "77" },
            { headers: HELLO, flags: "\\Draft" },
            { headers: HELLO, flags: "\\Deleted" },
          ],
        },
      ],
      { can: "X-GM-EXT-1 SPECIAL-USE" }
    )
    await signIn(client)
    const read = await readMailbox(client, { since: SINCE })
    expect(read.messages.map((m) => m.serverId)).toEqual(["77"])
    expect(read.skipped).toEqual([])
    expect(server.commands.find((c) => c.startsWith("UID SEARCH"))).toMatch(
      /UNDRAFT/
    )
  })

  test("a header block that would fill the memory ends the read", async () => {
    const { client } = await serve([
      {
        name: "INBOX",
        messages: [{ headers: `Subject: ${"x".repeat(5 * 1024 * 1024)}\n` }],
      },
    ])
    await signIn(client)
    await expect(readMailbox(client, { since: SINCE })).rejects.toThrow()
  })

  test("another person's folders are not read", async () => {
    const { client } = await serve(
      [
        { name: "INBOX", messages: [{ headers: HELLO }] },
        { name: "Other Users/ben", messages: [{ headers: HELLO }] },
        { name: "Shared/team", messages: [{ headers: HELLO }] },
      ],
      {
        can: "NAMESPACE",
        namespace: '(("" "/")) (("Other Users/" "/")) (("Shared/" "/"))',
      }
    )
    await signIn(client)
    const read = await readMailbox(client, { since: SINCE })
    expect(read.folders).toEqual(["INBOX"])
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

  test("a refused password says so, is tried once, and is never repeated", async () => {
    const { server, client } = await serve([], {
      password: "other",
      echo: true,
    })
    const error = await signIn(client).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ConnectError)
    expect((error as ConnectError).reason).toBe("refused-sign-in")
    expect(Object.values(error as object).join(" ")).not.toContain("secret")
    expect(server.commands.filter((c) => /^LOGIN/.test(c))).toHaveLength(1)
  })
})

describe("the connection", () => {
  const account = { user: "me", password: "secret", host: "imap.example.com" }
  test("checks the certificate, whatever the shell has set", () => {
    expect(clientOptions(account)).toMatchObject({
      port: 993,
      secure: true,
      tls: { rejectUnauthorized: true },
    })
  })
  test("goes to a named server and nowhere else", async () => {
    for (const host of ["", "127.0.0.1", "localhost"])
      await expect(connect({ ...account, host })).rejects.toThrow(ConnectError)
  })
})

test("what is asked for is cut into short commands", () => {
  const plain = [...batches(Array.from({ length: 1001 }, (_, i) => i + 5))]
  expect(plain.map((b) => b.set)).toEqual(["5:504", "505:1004", "1005"])
  const sparse = Array.from({ length: 2000 }, (_, i) => 100_000_000 + i * 2)
  const cut = [...batches(sparse)]
  expect(cut.flatMap((b) => b.uids)).toEqual(sparse)
  expect(Math.max(...cut.map((b) => b.set.length))).toBeLessThanOrEqual(900)
  expect([...batches([3, 4, 9])][0]!.set).toBe("3:4,9")
  expect([...batches([])]).toEqual([])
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
        folder("Parent", undefined, "\\NoSelect"),
        folder("Deleted Messages", undefined, "\\trash"),
        folder("Parent/Work"),
      ]).map((f) => f.path)
    ).toEqual(["INBOX", "Sent", "Parent/Work"])
  })
  test("a second Sent folder is Sent too", () => {
    expect(
      foldersToRead([
        folder("Sent", "\\Sent", "\\Sent"),
        folder("Sent Messages", undefined, "\\Sent"),
      ]).map((f) => f.sent)
    ).toEqual([true, true])
  })
  const withAll = [
    folder("INBOX"),
    folder("Label"),
    folder("All Mail", "\\All"),
    folder("Sent Mail", "\\Sent"),
  ]
  test("on Gmail, the one that holds everything and Sent", () => {
    expect(foldersToRead(withAll, { gmail: true }).map((f) => f.path)).toEqual([
      "All Mail",
      "Sent Mail",
    ])
  })
  test("elsewhere, each folder and not the view over them", () => {
    expect(foldersToRead(withAll).map((f) => f.path)).toEqual([
      "INBOX",
      "Label",
      "Sent Mail",
    ])
  })
})
