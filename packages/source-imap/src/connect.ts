/** One encrypted connection, signed in (docs/imap-first.md I5). */
import { ImapFlow } from "imapflow"

export type Account = { address: string; password: string; host: string }

export type ConnectFailure =
  "refused-sign-in" | "not-found" | "not-secure" | "no-answer"

export class ConnectError extends Error {
  constructor(
    readonly reason: ConnectFailure,
    /** What the server said, for the person. Never the password. */
    readonly detail: string
  ) {
    super(reason)
    this.name = "ConnectError"
  }
}

export async function connect(account: Account): Promise<ImapFlow> {
  const client = new ImapFlow({
    host: account.host,
    port: 993,
    // TLS from the first byte, with the certificate checked. There is no
    // option for less: a person who could switch it off would, on the one
    // network where it matters.
    secure: true,
    auth: { user: account.address, pass: account.password },
    ...QUIET,
  })
  return signIn(client)
}

/** What every client is made with, in the tests too. */
export const QUIET = {
  // Its log holds every header it reads.
  logger: false,
  clientInfo: { name: "MyInboxReport" },
  disableAutoIdle: true,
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
  const e = error as {
    code?: string
    message?: string
    authenticationFailed?: boolean
    responseText?: string
  }
  const detail = String(e.responseText ?? e.message ?? "").slice(0, 300)
  if (e.authenticationFailed) return new ConnectError("refused-sign-in", detail)
  const code = e.code ?? ""
  if (code === "ENOTFOUND" || code === "EAI_AGAIN")
    return new ConnectError("not-found", detail)
  if (
    /^(?:CERT_|ERR_TLS|ERR_SSL|EPROTO|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO)/.test(
      code
    )
  )
    return new ConnectError("not-secure", detail)
  return new ConnectError("no-answer", detail)
}
