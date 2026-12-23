/** A small IMAP server for the tests. It keeps every command it is sent. */
import { createServer, type Socket } from "node:net"

export type FakeMessage = {
  headers: string
  date?: string
  seen?: boolean
  size?: number
  /** In the search's answer, but not in the fetch's. */
  vanished?: boolean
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
}) {
  const commands: string[] = []
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
    socket.on("error", () => {})
    let held = ""
    let folder: FakeFolder | undefined
    const send = (line: string) => socket.write(line + "\r\n")
    send("* OK [CAPABILITY IMAP4rev1] ready")

    const answer = (line: string) => {
      const [tag, ...rest] = line.split(" ")
      const command = rest.join(" ")
      commands.push(command)
      if (options.dropAt?.test(command)) return void socket.destroy()
      const ok = () => send(`${tag} OK done`)
      const verb = command.replace(/^UID /, "").split(" ")[0]!.toUpperCase()
      if (verb === "CAPABILITY") send("* CAPABILITY IMAP4rev1")
      if (verb === "LOGIN" && !command.includes(options.password ?? "secret"))
        return send(`${tag} NO [AUTHENTICATIONFAILED] Wrong password`)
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
      if (verb === "SEARCH")
        send(`* SEARCH ${folder!.messages.map((_, i) => i + 1).join(" ")}`)
      if (verb === "FETCH") {
        const set = uids(command.split(" ")[2]!)
        folder!.messages.forEach((m, i) => {
          if (!set(i + 1) || m.vanished) return
          const block = Buffer.from(
            m.headers.replace(/\r?\n/g, "\r\n") + "\r\n"
          )
          socket.write(
            `* ${i + 1} FETCH (UID ${i + 1} FLAGS (${m.seen ? "\\Seen" : ""})` +
              ` INTERNALDATE "${m.date ?? "10-Dec-2026 09:00:00 +0000"}"` +
              ` RFC822.SIZE ${m.size ?? 1000}` +
              ` BODY[HEADER.FIELDS (FROM)] {${block.length}}\r\n`
          )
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
