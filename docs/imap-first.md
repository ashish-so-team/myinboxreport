# IMAP first: the report, from any mailbox

**Open** · written 2026-12-23 · changes the order in
[architecture.md](./architecture.md) §9 and settles what it left open about
the IMAP bridge.

## 1. What this delivers

```bash
npx myinboxreport
```

A page opens on the person's own computer. They enter an email address and
an app password, pick how far back to look, and get a report:

- **Waiting on you**: conversations where a person wrote last and never got
  an answer.
- **Your people**: who writes to you, how often you answer, how long it
  takes.
- **Senders you skip**: lists and automated mail, how much each sends, and
  how much of it is still unread.
- **When it arrives**: by hour, by weekday, by month.
- **What takes the space**: the largest senders by size.

No model, no account, no Google review. It counts headers, so there is
nothing to configure and nothing to get wrong about categories (the lesson
of v1). Chat, tables and extraction come after it, on the same source.

## 2. Why the order changes

The October plan had Gmail's API first and IMAP last. Three facts reverse it:

- **One adapter covers almost everyone.** imado, Gmail, iCloud, Fastmail and
  Yahoo all accept IMAP with an app password.
- **Gmail's API needs Google's approval before the public can use it.**
  `gmail.readonly` is a restricted scope, and Google's verification applies
  even when mail never reaches a server of ours. IMAP with an app password
  needs no approval from anyone.
- **imado now speaks IMAP**, so a mailbox we know well can be tested from
  end to end.

Not covered: Outlook.com and Microsoft 365, which accept only OAuth over
IMAP. The connect screen says so instead of failing at sign-in.

## 3. Decisions

**I1. The program on the person's computer serves the whole app.** A web
page cannot open an IMAP connection. The October plan had
myinboxreport.com call a bridge on `localhost`. Chrome now asks the person
for permission before a public site may reach their own machine, and Safari
has long refused such calls from a secure page. So the bridge serves the
page as well, from `http://127.0.0.1`, and both problems disappear.
myinboxreport.com stays the public site: what it is, a sample report, how
to run it. _Rules out:_ a relay we host. It would hold people's mail
passwords, which rule 1 exists to prevent.

**I2. The first version keeps nothing.** The password and the headers live
in the program's memory. Closing it forgets both; the next run reads again.
_Rules out for now:_ saved passwords, history, incremental sync. They
arrive with the database (architecture D7), as their own change.

**I3. Headers only.** It asks for the date, size, read flag and ten named
headers of each message (§4). It never asks for a body or an attachment, so it
cannot leak one.

**I4. It cannot change a mailbox.** Folders are opened with `EXAMINE`,
IMAP's read-only mode, and headers are fetched with `PEEK`, which leaves
mail unread. A test records every command sent and refuses any outside a
short list.

**I5. One connection, encrypted, to one server the person agreed to.** TLS
on port 993 with the certificate checked. No plain-text fallback and no
"ignore certificate errors" switch, and one set in the shell for Node is not
followed. A well-known address (`gmail.com`) has its server written in the
code. For any other domain DNS only suggests one, and the person confirms the
name before typing a password: a forged answer can point at a stranger's
server with a perfectly good certificate of its own.

**I6. Published as one bundled file with no runtime dependencies.** What we
tested is what runs, and `npx` resolves nothing else at install time.

## 4. What is read, kept and sent

|                |                                                                                                                                                                                             |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read           | From, To, Cc, Subject, Message-ID, In-Reply-To, References, List-Id, List-Unsubscribe, Auto-Submitted; plus arrival date, size and read flag                                                |
| Not read       | bodies, attachments, Junk, Trash, Drafts wherever they are kept, messages marked deleted, and folders other people share with you                                                           |
| Kept on disk   | nothing                                                                                                                                                                                     |
| Kept in memory | the password and the headers, until the program closes or the person presses Forget                                                                                                         |
| Sent           | the address (or sign-in name) and password, this program's name and version, and the kind of computer (`darwin`, `linux`, `win32`; Yahoo asks for it), to that mail server and nowhere else |
| Looked up      | the address's domain in DNS, to find its mail server                                                                                                                                        |

## 5. How the report counts

- **Written by you** means it was in a Sent folder. A From address proves
  nothing, since anyone can write yours there. Only a mailbox with nothing in
  Sent falls back to it.
- **Your addresses** are the one signed in with and every From address found
  in Sent, so aliases count as you. `me+shop@` is `me@`, and Gmail's dots are
  ignored.
- **Automated** mail has a `List-Id` or `List-Unsubscribe`, an
  `Auto-Submitted` other than `no`, or a sender such as `no-reply@`. So is mail
  from your own address that is not in Sent, such as a form on your site.
  Everything else is a person.
- **A conversation** joins messages through `Message-ID`, `In-Reply-To` and
  `References`. Subjects are never used to join: two invoices with one
  subject are not one conversation.
- **Answered** means a message of yours replies to it directly, or is sent to
  its sender later in the conversation. An answer to one person is not an
  answer to another who wrote in the same conversation. A reply is always
  placed after what it answers, even when a clock says otherwise.
- **Waiting** is counted for each person in a conversation, from the first of
  theirs without an answer, longest wait first. Mail you are only copied on
  is not waiting on you.
- An answer sent from a server that did not save it to Sent cannot be seen,
  and the report says so when it finds no Sent folder.
- **Unread** is the server's flag. It says "not marked read", not "never
  looked at", and the screen uses those words.
- A message in several folders is counted once: by the server's own id for it
  where there is one (Gmail, Fastmail), or by `Message-ID` and sender. Two in
  one folder with one `Message-ID` are two messages.
- Only mail inside the days asked for is counted, to the second.

## 6. Threat model

### Hostile input

| Field                          | Comes from                   | Reaches                  | Shape required                                                                                                                                                           | Test                                     |
| ------------------------------ | ---------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| Subject, names, addresses, ids | any sender                   | memory, screen           | decoded, control and direction-changing characters removed, length capped                                                                                                | `normalise.test.ts`                      |
| References chains              | any sender                   | conversation joining     | at most 50 ids a message; joining is iterative                                                                                                                           | `report.test.ts`: a 20,000-message chain |
| Rendered values                | any sender                   | the page                 | written as text, never as HTML; no link or image made from mail                                                                                                          | `page.test.ts` (change 2)                |
| Server replies                 | the mail server              | the program              | a message without a usable date, or that never came, is listed as skipped, with the reason; one answer is at most 32 MB; a search cut short is carried on or is an error | `read.test.ts`                           |
| Server's own words             | the mail server              | the terminal             | never shown: they can repeat the password                                                                                                                                | `read.test.ts`                           |
| The server's name              | DNS, which can be forged     | where the password goes  | a suggestion the person confirms (I5)                                                                                                                                    | `providers.test.ts`                      |
| Requests to the local page     | any site open in the browser | the password, the report | exact `Host`, same `Origin`, and a random key made at each start                                                                                                         | `server.test.ts` (change 2)              |

Without the last row, any site the person has open could ask
`127.0.0.1` for their report. A site can also point its own name at
`127.0.0.1`, which the exact `Host` check refuses.

### Lost answers

Every call is a read, so a lost one changes nothing. A connection that drops
midway ends the run with what went wrong and how far it got. It does not
present a part as the whole, and it does not sign in again by itself:
repeated sign-ins get accounts locked.

### Accepted, because

- Another program running as the same person can read this one's memory. It
  could equally read their mail app's.
- App passwords can usually do more than read. Providers do not offer a
  read-only one, so I4 is ours to keep, and the connect screen says to
  revoke the password afterwards.

## 7. Order

| #   | Change                                                                                                                        | Depends on |
| --- | ----------------------------------------------------------------------------------------------------------------------------- | ---------- |
| 1   | This plan; `core` (normalise, conversations, the report), `source-imap`, and a program that prints the report in the terminal | —          |
| 2   | The local page (I1) with the connect and report screens, after their mockup is approved                                       | 1          |
| 3   | Publish to npm; the site shows a sample report and the command                                                                | 2          |
| 4   | The database (architecture D7), then models and chat (PRs 5 to 7)                                                             | 3          |
| —   | Gmail's API and JMAP: later, for people who do not want an app password                                                       | —          |
