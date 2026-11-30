---
'@emigrate/postgres': minor
'@emigrate/docs': minor
---

Run JavaScript and TypeScript migrations inside a transaction, so a failing migration no longer leaves partial changes behind. A migration can opt out by exporting `transaction = false` (e.g. for `CREATE INDEX CONCURRENTLY`), and the loader accepts a `transaction: false` option to turn it off for all migrations
