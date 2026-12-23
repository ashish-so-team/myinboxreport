import { expect, test } from "bun:test"

import { findServer, isHostName, type Dns } from "./providers"

const none = () => Promise.reject(new Error("ENODATA"))
const dns = (more: Partial<Dns>): Dns => ({ mx: none, srv: none, ...more })
const mx = (exchange: string) => () =>
  Promise.resolve([{ exchange, priority: 10 }])

test("a well-known address needs no lookup", async () => {
  const found = await findServer("a@gmail.com", dns({}))
  expect(found).toMatchObject({ provider: { host: "imap.gmail.com" } })
})

test("what DNS says is a suggestion to confirm, never a decision", async () => {
  expect(
    await findServer("a@example.com", dns({ mx: mx("aspmx.l.google.com.") }))
  ).toMatchObject({
    found: "suggestion",
    host: "imap.gmail.com",
    provider: { name: "Gmail" },
  })
  expect(
    await findServer("a@example.com", dns({ mx: mx("notgoogle.com") }))
  ).toEqual({ found: "nothing" })
})

test("Microsoft is told apart before a password is asked for", async () => {
  expect(await findServer("a@hotmail.com", dns({}))).toEqual({
    found: "microsoft",
  })
  expect(
    await findServer(
      "a@example.com",
      dns({ mx: mx("example-com.mail.protection.outlook.com") })
    )
  ).toEqual({ found: "microsoft" })
})

test("a domain's own record comes before a guess, by its priority", async () => {
  const record = (name: string, port: number, priority: number) => ({
    name,
    port,
    priority,
  })
  const at = (...records: ReturnType<typeof record>[]) =>
    dns({
      srv: () => Promise.resolve(records),
      mx: mx("in1-smtp.messagingengine.com"),
    })
  expect(
    await findServer(
      "a@example.com",
      at(record("b.example.com", 993, 20), record("Mail.example.com.", 993, 10))
    )
  ).toEqual({ found: "suggestion", host: "mail.example.com", provider: null })
  expect(
    await findServer("a@example.com", at(record("imap.imado.cloud", 993, 1)))
  ).toMatchObject({ provider: { name: "imado" } })
  // Port 143 starts unencrypted, so it is passed over.
  expect(
    await findServer("a@example.com", at(record("mail.example.com", 143, 1)))
  ).toMatchObject({ host: "imap.fastmail.com" })
})

test("a server name is a name, not a path or an address", () => {
  expect(isHostName("imap.example.com")).toBe(true)
  for (const bad of [
    "localhost",
    "a b.com",
    "imap.example.com/x",
    "10.0.0.1",
    "",
  ])
    expect(isHostName(bad)).toBe(false)
})
