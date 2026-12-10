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
| `site_stats` | Corpus size, latest day, and the machine-readable endpoints of the site. |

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
