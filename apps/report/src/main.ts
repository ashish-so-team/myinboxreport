#!/usr/bin/env node
import { cleanAddress, cleanText, makeReport } from "@myinboxreport/core"
import {
  connect,
  ConnectError,
  errorCode,
  findServer,
  isHostName,
  readMailbox,
  ReadError,
  type ConnectFailure,
} from "@myinboxreport/source-imap"
import { parseArgs } from "node:util"

import { askHidden, askLine } from "./ask"
import { printReport } from "./print"

const HELP = `Usage: myinboxreport <your email address> [options]

Reads the headers of your mailbox and prints a report. It never reads a
message's text, never changes your mailbox, and saves nothing.

  --days <n>     how far back to look (90 when not given)
  --host <name>  your mail server, when it can't be found
  --user <name>  your sign-in name, when it is not your address
  --skipped      list the messages that could not be read
`

const FAILED: Record<ConnectFailure, string> = {
  "refused-sign-in":
    "The server refused that sign-in. Most providers need an app password here, not your usual one. If that is what you used, your sign-in name may not be your address: give it with --user.",
  "not-found": "There is no server at that name.",
  "not-secure":
    "The server could not prove who it is, so nothing was sent to it.",
  "no-answer": "The server did not answer.",
}

/** Something to tell the person, with nothing more to show them. */
class Stop extends Error {}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      days: { type: "string", default: "90" },
      host: { type: "string" },
      user: { type: "string" },
      skipped: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  })
  if (values.help) return void process.stdout.write(HELP)

  const days = Number(values.days)
  if (!Number.isInteger(days) || days < 1 || days > 3650)
    throw new Stop("--days takes a whole number from 1 to 3650.")
  const address = cleanAddress(
    positionals[0] ?? (await askLine("Your email address: "))
  )
  if (!address) throw new Stop("That is not an email address.")

  const host = values.host ?? (await hostFor(address))
  if (!isHostName(host)) throw new Stop("That is not a server name.")

  say(`Your mail server is ${host}.`)
  if (process.env.NODE_DEBUG || process.env.NODE_DEBUG_NATIVE)
    throw new Stop(
      "NODE_DEBUG is on, and Node would print your password. Turn it off and try again."
    )
  const password = await askHidden("App password (not shown): ")
  if (!password) throw new Stop("No password was given.")

  const until = Date.now()
  const since = until - days * 86_400_000
  const client = await connect({ user: values.user ?? address, password, host })
  try {
    let read
    try {
      read = await readMailbox(client, {
        since,
        onProgress: ({ read, folder }) =>
          process.stderr.isTTY &&
          process.stderr.write(`\r\x1b[KReading ${printable(folder)}: ${read}`),
      })
    } finally {
      if (process.stderr.isTTY) process.stderr.write("\r\x1b[K")
    }
    // Say goodbye, so the server frees the connection. No need to wait long.
    await Promise.race([
      client.logout().catch(() => {}),
      new Promise((done) => setTimeout(done, 2000).unref()),
    ])
    const report = makeReport({
      messages: read.messages,
      me: address,
      since,
      until,
    })
    process.stdout.write(
      "\n" +
        printReport(report, {
          skipped: read.skipped.length,
          sentFolder: read.sentFolder,
        })
    )
    if (values.skipped)
      for (const s of read.skipped)
        process.stdout.write(`${printable(s.ref)}  ${s.reason}\n`)
    say("\nNothing was saved. You can delete the app password now.")
  } finally {
    client.close()
  }
}

async function hostFor(address: string): Promise<string> {
  const lookup = await findServer(address)
  switch (lookup.found) {
    case "provider":
      say(
        `This looks like ${lookup.provider.name}. Make an app password at ${lookup.provider.appPassword}`
      )
      return lookup.provider.host
    case "suggestion": {
      const whose = lookup.provider ? ` (${lookup.provider.name})` : ""
      const answer = await askLine(
        `Your domain's records name ${lookup.host}${whose} as its mail server. Your password will be sent there.\nType yes if that is right, or the name of the right server: `
      )
      if (!/^y(?:es)?$/i.test(answer)) return answer
      if (lookup.provider)
        say(`Make an app password at ${lookup.provider.appPassword}`)
      return lookup.host
    }
    case "microsoft":
      throw new Stop(
        "Microsoft mailboxes don't accept an app password over IMAP, so MyInboxReport can't read them yet."
      )
    case "nothing":
      return askLine("Your mail server (imado's is imap.imado.cloud): ")
  }
}

function say(text: string): void {
  process.stderr.write(text + "\n")
}

/** A folder's name comes from the server, and a terminal obeys what it is sent. */
function printable(text: string): string {
  return cleanText(text, 200)
}

main().catch((error: unknown) => {
  // The server's own words are never shown: they can hold the password.
  if (error instanceof Stop) say(error.message)
  else if (error instanceof ConnectError)
    say(FAILED[error.reason] + (error.code ? ` (${error.code})` : ""))
  else {
    const why =
      error instanceof ReadError ? printable(error.message) : errorCode(error)
    say("The read stopped before it finished, so there is no report.")
    if (why) say(why)
  }
  process.exitCode = 1
})
