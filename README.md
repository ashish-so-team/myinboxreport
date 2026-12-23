# MyInboxReport

Ask your inbox questions. MyInboxReport reads your mail **in your browser**,
builds a small database of it that only you hold, and answers in charts and
tables: what you spend on subscriptions, who writes to you most, which
receipts you never filed.

- **Nothing leaves your machine** except to the mail provider you connect and
  the model you choose. There is no MyInboxReport server.
- **Any mailbox with IMAP and an app password**: imado, Gmail, iCloud,
  Fastmail, Yahoo. Not Outlook.com or Microsoft 365 yet.
- **Your model**: a local one through Ollama, or your own API key.
- **Open source**, MIT.

Made by [imado](https://imado.cloud).

> Status: being rebuilt from scratch. What works today is a report in the
> terminal, from headers alone (below). The page, the database and the chat
> come next: [docs/imap-first.md](./docs/imap-first.md), then
> [docs/architecture.md](./docs/architecture.md).

## Try the report

Needs [Bun](https://bun.sh) and Node 22 or later.

```bash
bun install
bun --filter myinboxreport build
node apps/report/dist/myinboxreport.js you@example.com --days 90
```

It asks for an app password, reads message headers, prints the report and
keeps nothing. It never reads a message's text and never changes a mailbox.

## Develop

```bash
bun install
bun run dev
```

## License

[MIT](./LICENSE)
