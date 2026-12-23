/** A small IMAP server for the tests. It keeps every command it is sent. */
import { createServer, type Socket } from "node:net"

export type FakeMessage = {
  headers: string
  date?: string
  seen?: boolean
  size?: number
  /** In the search's answer, but not in the fetch's. */
  vanished?: boolean
  flags?: string
  /** Gmail's id for the message, the same in every folder. */
  gmailId?: string
}
export type FakeFolder = {
  name: string
  use?: string
  messages: FakeMessage[]
}

export async function fakeServer(options: {
  folders: FakeFolder[]
  password?: string
  /** Cut the connection at this command. */
  dropAt?: RegExp
  /** What it says it can do, after `IMAP4rev1`. */
  can?: string
  namespace?: string
  /** Look at this many messages for one search, newest first (RFC 9738). */
  searchLimit?: number
  /** Without saying where it stopped. */
  searchLimitSilent?: boolean
  /** Send each message in two answers, with news of another in between. */
  split?: boolean
  /** Repeat the password when refusing it. */
  echo?: boolean
}) {
  const can = `IMAP4rev1 ${options.can ?? ""}`.trim()
  const commands: string[] = []
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
    socket.on("error", () => {})
    let held = ""
    let folder: FakeFolder | undefined
    const send = (line: string) => socket.write(line + "\r\n")
    send(`* OK [CAPABILITY ${can}] ready`)
    let plainTag = ""

    const answer = (line: string) => {
      if (plainTag) {
        const tag = plainTag
        plainTag = ""
        const said = Buffer.from(line, "base64").toString()
        return said.endsWith("\0" + (options.password ?? "secret"))
          ? send(`${tag} OK done`)
          : send(`${tag} NO no`)
      }
      const [tag, ...rest] = line.split(" ")
      const command = rest.join(" ")
      commands.push(command)
      if (options.dropAt?.test(command)) return void socket.destroy()
      const ok = () => send(`${tag} OK done`)
      const verb = command.replace(/^UID /, "").split(" ")[0]!.toUpperCase()
      if (verb === "CAPABILITY") send(`* CAPABILITY ${can}`)
      if (verb === "NAMESPACE" && options.namespace)
        send(`* NAMESPACE ${options.namespace}`)
      if (verb === "AUTHENTICATE") {
        if (command !== "AUTHENTICATE PLAIN") return send(`${tag} BAD no`)
        plainTag = tag!
        return send("+ ")
      }
      if (verb === "LOGIN" && !command.includes(options.password ?? "secret"))
        return send(
          `${tag} NO [AUTHENTICATIONFAILED] Wrong password` +
            (options.echo ? `: ${command}` : "")
        )
      if (verb === "LIST" || verb === "LSUB") {
        if (command.endsWith('""')) send('* LIST (\\Noselect) "/" ""')
        else
          for (const f of options.folders)
            send(`* ${verb} (${f.use ?? ""}) "/" "${f.name}"`)
      }
      if (verb === "EXAMINE" || verb === "SELECT") {
        folder = options.folders.find((f) => command.includes(f.name))
        send(`* ${folder?.messages.length ?? 0} EXISTS`)
        send("* FLAGS (\\Seen)")
        send("* OK [UIDVALIDITY 1] ok")
        send(`* OK [UIDNEXT ${(folder?.messages.length ?? 0) + 1}] ok`)
        return send(`${tag} OK [READ-ONLY] done`)
      }
      if (verb === "SEARCH") {
        const range = /UID (\d+:\d+)/.exec(command.slice(4))?.[1]
        const within = range ? uids(range) : () => true
        const found = folder!.messages.map((_, i) => i + 1).filter(within)
        const looked = found.slice(-(options.searchLimit ?? found.length))
        send(`* SEARCH ${looked.join(" ")}`)
        if (looked.length < found.length)
          return send(
            `${tag} OK [MESSAGELIMIT ${options.searchLimit}` +
              `${options.searchLimitSilent ? "" : ` ${looked[0]}`}] done`
          )
      }
      if (verb === "FETCH") {
        const set = uids(command.split(" ")[2]!)
        folder!.messages.forEach((m, i) => {
          if (!set(i + 1) || m.vanished) return
          const block = Buffer.from(
            m.headers.replace(/\r?\n/g, "\r\n") + "\r\n"
          )
          const flags = [m.seen ? "\\Seen" : "", m.flags ?? ""].join(" ").trim()
          const first =
            `FLAGS (${flags})` +
            ` INTERNALDATE "${m.date ?? "10-Dec-2026 09:00:00 +0000"}"` +
            ` RFC822.SIZE ${m.size ?? 1000}` +
            (m.gmailId ? ` X-GM-MSGID ${m.gmailId}` : "")
          const open = `* ${i + 1} FETCH (UID ${i + 1} `
          socket.write(open + first)
          if (options.split) {
            send(")")
            send(`* 99 FETCH (FLAGS (\\Seen))`)
            socket.write(open)
          }
          socket.write(` BODY[HEADER.FIELDS (FROM)] {${block.length}}\r\n`)
          socket.write(block)
          send(")")
        })
      }
      ok()
      if (verb === "LOGOUT") socket.end()
    }

    socket.on("data", (chunk) => {
      held += chunk.toString("latin1")
      let end: number
      while ((end = held.indexOf("\r\n")) >= 0) {
        const line = held.slice(0, end)
        held = held.slice(end + 2)
        answer(line)
      }
    })
  })
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  return {
    port: (server.address() as { port: number }).port,
    commands,
    close: () => {
      for (const socket of sockets) socket.destroy()
      server.close()
    },
  }
}

function uids(set: string): (uid: number) => boolean {
  const ranges = set.split(",").map((part) => {
    const [from, to] = part.split(":")
    return [Number(from), Number(to ?? from)] as const
  })
  return (uid) => ranges.some(([from, to]) => uid >= from && uid <= to)
}
