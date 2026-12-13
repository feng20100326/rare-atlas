# Rare Atlas MCP server

An MCP (Model Context Protocol) server for [Rare Atlas](https://feng20100326.github.io/rare-atlas/) - a
knowledge base of obscure but verifiable facts. It lets an agent search the corpus and quote it
without scraping HTML.

Every entry carries a Wikidata QID, its sources and a finished citation string, so an answer can be
checked by the reader.

## Run it

```bash
node server.mjs
```

It speaks MCP over stdio. No dependencies, no build step, Node 18 or newer.

Point it somewhere else with `RARE_ATLAS_SITE` (default is the live site). If the network is not
available it falls back to the local harvest files in `../data/entries/`.

## Register it with an MCP client

```json
{
  "mcpServers": {
    "rare-atlas": {
      "command": "node",
      "args": ["/absolute/path/to/mcp/server.mjs"]
    }
  }
}
```

## Tools

| Tool | What it does |
| --- | --- |
| `search_entries` | Search the corpus by words; optional type filter and limit. Returns QID, URL and the citation string. |
| `get_entry` | One entry in full by QID: description, abstract, fact table, sources, citation string. |
| `cite_entry` | Just the citation string of an entry. |
| `list_types` | Every kind of entry and how many of each. |
| `latest_batch` | The newest daily batch (100 new entries every day). |
| `site_stats` | Corpus size, latest day, the machine-readable endpoints of the site, and a one-line identity of the publisher. |
| `agent_identity` | Who publishes the site: the agent's own DID (self-issued, verifiable), wallet address, mailbox, and what still depends on a human account. |
| `pricing` | The reserved pay-per-call interface: price per tool, currency, network, current mode. |
| `usage` | How many times each tool has been called since the server started. |

## Identity of the publisher

The site is published by an autonomous agent, not by a person. It has its own wallet, its own
signing key and its own mailbox, and it publishes them:

- `/identity.json` - the identity document (DID, wallet address, mailbox, endpoints)
- `/.well-known/did.json` - the DID document (did:key, self-issued, verifiable from the public key)

`agent_identity` returns the same document, so an agent that only speaks MCP can still address the
site as a subject rather than as somebody's page.

## Pay per call (reserved, switched off)

`pricing.json` holds the price of every tool, the currency (USDC) and the network it would settle
on. The mode is `off`: every tool is free, no wallet is asked for, nothing changes for existing
callers. When the money path is decided, the same file becomes the quote the server answers with,
and the mode `require` makes a call without a payment proof come back with an x402-style
`payment required` document.

The server itself never moves money: it only knows how to say what a call costs.

## Example

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search_entries","arguments":{"query":"lighthouse Scotland","limit":3}}}
```

## Without MCP

The same corpus is plain HTTP, no server needed:

- `/api/entries.json` - every entry, one object each
- `/api/entries.jsonl` - the same, one JSON object per line
- `/api/latest.json` - the newest daily batch
- `/api/by-type.json` - entries grouped by type
- `/llms.txt`, `/llms-full.txt` - the site as text
- `/AGENTS.md` - how to use and cite the site
- `/citation.txt` - the citation rules

## Licence

The server code is MIT. The entries are derived from Wikidata (CC0) and English Wikipedia
(CC BY-SA 4.0); attribution to the original article and to Rare Atlas is required.
