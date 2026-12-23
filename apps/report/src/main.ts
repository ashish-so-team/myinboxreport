#!/usr/bin/env node
import { cleanAddress, makeReport } from "@myinboxreport/core"
import {
  connect,
  ConnectError,
  findServer,
  isHostName,
  readMailbox,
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
  --skipped      list the messages that could not be read
`

const FAILED: Record<ConnectFailure, string> = {
  "refused-sign-in":
    "The server refused that sign-in. Most providers need an app password here, not your usual one.",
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
  const password = await askHidden("App password (not shown): ")
  if (!password) throw new Stop("No password was given.")

  const until = Date.now()
  const since = until - days * 86_400_000
  const client = await connect({ address, password, host })
  try {
    const read = await readMailbox(client, {
      since,
      onProgress: ({ read, folder }) =>
        process.stderr.isTTY &&
        process.stderr.write(`\r\x1b[KReading ${printable(folder)}: ${read}`),
    })
    if (process.stderr.isTTY) process.stderr.write("\r\x1b[K")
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
    case "server":
      return lookup.host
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
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, "?")
}

main().catch((error: unknown) => {
  if (error instanceof Stop) say(error.message)
  else if (error instanceof ConnectError) {
    say(FAILED[error.reason])
    if (error.detail) say(`It said: ${printable(error.detail)}`)
  } else {
    say("The read stopped before it finished, so there is no report.")
    say(printable(error instanceof Error ? error.message : String(error)))
  }
  process.exitCode = 1
})
