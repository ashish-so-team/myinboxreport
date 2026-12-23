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

test("an own domain is known by who receives its mail", async () => {
  expect(
    await findServer("a@example.com", dns({ mx: mx("aspmx.l.google.com.") }))
  ).toMatchObject({ provider: { name: "Gmail" } })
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

test("a domain's own record is used on the encrypted port alone", async () => {
  const at = (port: number) =>
    dns({ srv: () => Promise.resolve([{ name: "Mail.example.com", port }]) })
  expect(await findServer("a@example.com", at(993))).toEqual({
    found: "server",
    host: "mail.example.com",
  })
  expect(await findServer("a@example.com", at(143))).toEqual({
    found: "nothing",
  })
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
