/** Which server an address's mail is on. */
import { resolveMx, resolveSrv } from "node:dns/promises"

export type Provider = {
  name: string
  host: string
  /** Where the person makes an app password. */
  appPassword: string
}

const GMAIL: Provider = {
  name: "Gmail",
  host: "imap.gmail.com",
  appPassword: "https://myaccount.google.com/apppasswords",
}
const ICLOUD: Provider = {
  name: "iCloud Mail",
  host: "imap.mail.me.com",
  appPassword: "https://account.apple.com",
}
const FASTMAIL: Provider = {
  name: "Fastmail",
  host: "imap.fastmail.com",
  appPassword: "https://app.fastmail.com/settings/security",
}
const YAHOO: Provider = {
  name: "Yahoo Mail",
  host: "imap.mail.yahoo.com",
  appPassword: "https://login.yahoo.com/account/security",
}
export const IMADO: Provider = {
  name: "imado",
  host: "imap.imado.cloud",
  appPassword: "https://www.imado.cloud/account",
}

const BY_DOMAIN = new Map<string, Provider>([
  ["gmail.com", GMAIL],
  ["googlemail.com", GMAIL],
  ["icloud.com", ICLOUD],
  ["me.com", ICLOUD],
  ["mac.com", ICLOUD],
  ["fastmail.com", FASTMAIL],
  ["fastmail.fm", FASTMAIL],
  ["yahoo.com", YAHOO],
])

/** A domain's incoming server gives away who hosts its mail. */
const BY_MX: readonly [suffix: string, Provider][] = [
  ["google.com", GMAIL],
  ["googlemail.com", GMAIL],
  ["messagingengine.com", FASTMAIL],
  ["mail.icloud.com", ICLOUD],
  ["yahoodns.net", YAHOO],
]

const MICROSOFT_DOMAINS = new Set([
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
])

export type Lookup =
  | { found: "provider"; provider: Provider }
  /** The domain's own record names its server (RFC 6186). */
  | { found: "server"; host: string }
  /** Microsoft takes no passwords over IMAP, so there is no use trying. */
  | { found: "microsoft" }
  | { found: "nothing" }

export type Dns = {
  mx: (domain: string) => Promise<{ exchange: string; priority: number }[]>
  srv: (name: string) => Promise<{ name: string; port: number }[]>
}

const systemDns: Dns = { mx: resolveMx, srv: resolveSrv }

/** A domain that has no such record answers with an error: that is "none". */
async function orNone<T>(ask: Promise<T[]>): Promise<T[]> {
  try {
    return await ask
  } catch {
    return []
  }
}

export async function findServer(
  address: string,
  dns: Dns = systemDns
): Promise<Lookup> {
  const domain = address.slice(address.lastIndexOf("@") + 1).toLowerCase()
  const known = BY_DOMAIN.get(domain)
  if (known) return { found: "provider", provider: known }
  if (MICROSOFT_DOMAINS.has(domain)) return { found: "microsoft" }

  const [srv, mx] = await Promise.all([
    orNone(dns.srv(`_imaps._tcp.${domain}`)),
    orNone(dns.mx(domain)),
  ])
  for (const { exchange } of [...mx].sort((a, b) => a.priority - b.priority)) {
    const name = exchange.toLowerCase().replace(/\.$/, "")
    if (under(name, "protection.outlook.com")) return { found: "microsoft" }
    const hosted = BY_MX.find(([suffix]) => under(name, suffix))
    if (hosted) return { found: "provider", provider: hosted[1] }
  }
  // Only port 993, where the connection is encrypted from its first byte.
  const named = srv.find((r) => r.port === 993 && isHostName(r.name))
  if (named) return { found: "server", host: named.name.toLowerCase() }
  return { found: "nothing" }
}

function under(name: string, suffix: string): boolean {
  return name === suffix || name.endsWith(`.${suffix}`)
}

export function isHostName(value: string): boolean {
  return (
    value.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/i.test(
      value
    )
  )
}
