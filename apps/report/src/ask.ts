import { createInterface } from "node:readline/promises"
import { Writable } from "node:stream"

export async function askLine(question: string): Promise<string> {
  const lines = createInterface({
    input: process.stdin,
    output: process.stderr,
  })
  try {
    return (await lines.question(question)).trim()
  } finally {
    lines.close()
  }
}

/**
 * Asks without showing what is typed. The password is never taken as an
 * option or a variable: both end up in a shell's history or a process list.
 */
export async function askHidden(question: string): Promise<string> {
  process.stderr.write(question)
  const nowhere = new Writable({ write: (_chunk, _encoding, done) => done() })
  const lines = createInterface({
    input: process.stdin,
    output: nowhere,
    terminal: process.stdin.isTTY,
  })
  try {
    return (await lines.question("")).trim()
  } finally {
    lines.close()
    process.stderr.write("\n")
  }
}
