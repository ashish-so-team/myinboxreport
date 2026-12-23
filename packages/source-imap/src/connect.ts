/** One encrypted connection, signed in (docs/imap-first.md I5). */
import { ImapFlow } from "imapflow"

import { isHostName } from "./providers"

export type Account = {
  /** What the server knows the person as: nearly always the address. */
  user: string
  password: string
  host: string
}

export type ConnectFailure =
  "refused-sign-in" | "not-found" | "not-secure" | "no-answer"

export class ConnectError extends Error {
  constructor(
    readonly reason: ConnectFailure,
    /**
     * A short code of ours or Node's. Never the server's own words: a server
     * can repeat the password back in them.
     */
    readonly code: string
  ) {
    super(reason)
    this.name = "ConnectError"
  }
}

export async function connect(account: Account): Promise<ImapFlow> {
  if (!isHostName(account.host)) throw new ConnectError("not-found", "BAD_NAME")
  return signIn(new ImapFlow(clientOptions(account)))
}

export function clientOptions(account: Account) {
  return {
    host: account.host,
    port: 993,
    // TLS from the first byte, with the certificate checked. There is no
    // option for less: a person who could switch it off would, on the one
    // network where it matters. Said outright, because left out it follows
    // NODE_TLS_REJECT_UNAUTHORIZED from the shell.
    secure: true,
    tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" },
    auth: { user: account.user, pass: account.password },
    ...QUIET,
  } as const
}

/** What every client is made with, in the tests too. */
export const QUIET = {
  // Its log holds every header it reads.
  logger: false,
  // `os` is there because Yahoo asks for it. Naming it here keeps the
  // library from adding its version.
  clientInfo: {
    name: "MyInboxReport",
    version: "1",
    vendor: "imado",
    "support-url": "https://github.com/ashish-so-team/myinboxreport",
    os: process.platform,
  },
  // Fewer commands to answer for: neither is needed to read headers once.
  disableCompression: true,
  disableAutoEnable: true,
  disableAutoIdle: true,
  // A header block over MAX_HEADER_BYTES is skipped and listed. These stop
  // one, or a whole answer, that would fill the memory before that check.
  maxLiteralSize: 4 * 1024 * 1024,
  maxResponseSize: 32 * 1024 * 1024,
  connectionTimeout: 20_000,
  greetingTimeout: 20_000,
  socketTimeout: 120_000,
} as const

export async function signIn(client: ImapFlow): Promise<ImapFlow> {
  // Once connected, a drop is also reported here; without a listener it
  // would end the program. The read that was running gets the error.
  client.on("error", () => {})
  try {
    await client.connect()
    return client
  } catch (error) {
    client.close()
    throw asConnectError(error)
  }
}

function asConnectError(error: unknown): ConnectError {
  const e = error as { code?: unknown; authenticationFailed?: boolean }
  const code = errorCode(e)
  if (e.authenticationFailed) return new ConnectError("refused-sign-in", code)
  if (code === "ENOTFOUND" || code === "EAI_AGAIN")
    return new ConnectError("not-found", code)
  if (
    /^(?:CERT_|ERR_TLS|ERR_SSL|EPROTO|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO)/.test(
      code
    )
  )
    return new ConnectError("not-secure", code)
  return new ConnectError("no-answer", code)
}

/** An error's code when it is one word, as Node's and the library's are. */
export function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === "string" && /^\w{1,60}$/.test(code) ? code : ""
}
