/** The report as plain text, until its screen exists. */
import type { Report, Sender } from "@myinboxreport/core"

const ROWS = 10
const DAY = 86_400_000

export function printReport(
  report: Report,
  read: { skipped: number; sentFolder: boolean },
  now = Date.now()
): string {
  const lines: string[] = []
  const heading = (text: string) =>
    lines.push("", text, "-".repeat(text.length))
  const n = (value: number) => value.toLocaleString("en-US")

  lines.push(
    `${n(report.received)} received, ${n(report.sent)} sent. ` +
      `${n(report.fromPeople)} from people, ${n(report.automated)} automated, ` +
      `${n(report.unread)} not marked read. ${size(report.bytes)} in all.`
  )
  if (!read.sentFolder)
    lines.push(
      "This server names no Sent folder, so your answers may not be counted."
    )
  else if (report.noSentMail)
    lines.push("Your Sent folder is empty here, so nothing counts as answered.")
  if (read.skipped)
    lines.push(`${n(read.skipped)} could not be read. See them with --skipped.`)

  heading(`Waiting on you (${n(report.waiting.length)})`)
  for (const w of report.waiting.slice(0, ROWS))
    lines.push(row(who(w), ago(now - w.since), w.subject || "(no subject)"))
  if (!report.waiting.length) lines.push("Nobody.")

  heading("Your people")
  for (const p of report.people.slice(0, ROWS))
    lines.push(
      row(
        who(p),
        `${n(p.received)} in, ${n(p.sent)} out`,
        p.received === 0
          ? "has not written to you"
          : `${n(p.answered)} answered` +
              (p.replyMs === null ? "" : `, usually in ${span(p.replyMs)}`)
      )
    )

  heading("Lists and automated mail")
  for (const s of report.senders.slice(0, ROWS))
    lines.push(
      row(sender(s), `${n(s.received)} in`, `${n(s.unread)} not marked read`)
    )

  heading("What takes the space")
  for (const s of report.largest.slice(0, ROWS))
    lines.push(row(sender(s), size(s.bytes), `${n(s.received)} messages`))

  heading("When it arrives")
  const busiest = Math.max(1, ...report.hours)
  report.hours.forEach((count, hour) =>
    lines.push(
      `${String(hour).padStart(2, "0")}:00  ` +
        "#".repeat(Math.round((count / busiest) * 40)).padEnd(41) +
        n(count)
    )
  )
  lines.push("")
  report.weekdays.forEach((count, day) =>
    lines.push(`${WEEKDAYS[day]!.padEnd(10)}${n(count)}`)
  )
  lines.push("")
  for (const { month, received } of report.months)
    lines.push(`${month.padEnd(10)}${n(received)}`)
  return lines.join("\n") + "\n"
}

const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
]

function sender(s: Sender): string {
  return s.name || s.address || s.key
}

function who(of: { name: string; address: string }): string {
  return of.name || of.address || "(no sender)"
}

function row(first: string, second: string, rest: string): string {
  return `${fit(first, 30)}  ${fit(second, 18)}  ${Array.from(rest).slice(0, 60).join("")}`
}

function fit(text: string, width: number): string {
  const letters = Array.from(text)
  return letters.length > width
    ? letters.slice(0, width - 1).join("") + "…"
    : text + " ".repeat(width - letters.length)
}

export function span(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  if (minutes < 60) return unit(minutes, "minute")
  const hours = Math.round(minutes / 60)
  if (hours < 48) return unit(hours, "hour")
  return unit(Math.round(hours / 24), "day")
}

function ago(ms: number): string {
  return ms < DAY ? "today" : `${unit(Math.floor(ms / DAY), "day")} ago`
}

function unit(count: number, name: string): string {
  return `${count} ${name}${count === 1 ? "" : "s"}`
}

export function size(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`
}
