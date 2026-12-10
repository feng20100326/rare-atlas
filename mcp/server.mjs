// Rare Atlas MCP server - lets an agent search and cite the corpus directly.
// stdio MCP server: stdout carries JSON-RPC only, logs go to stderr.
import { readFile, readdir } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE = process.env.RARE_ATLAS_SITE ?? 'https://feng20100326.github.io/rare-atlas';
const UA = 'rare-atlas-mcp/1.0 (+agent-citation)';
const HERE = path.dirname(fileURLToPath(import.meta.url));

let CORPUS = null;
let LOADED_AT = 0;
const TTL = 10 * 60 * 1000;

// The corpus comes from the published API; when the machine is offline the
// local harvest files are used instead.
async function loadCorpus() {
  if (CORPUS && Date.now() - LOADED_AT < TTL) return CORPUS;
  try {
    const res = await fetch(SITE + '/api/entries.json', { headers: { 'User-Agent': UA } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    CORPUS = await res.json();
  } catch (err) {
    process.stderr.write('[rare-atlas] online corpus unavailable (' + err.message + '), using the local files\n');
    const dir = path.join(HERE, '..', 'data', 'entries');
    const files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort();
    const all = [];
    for (const f of files) all.push(...JSON.parse(await readFile(path.join(dir, f), 'utf8')));
    CORPUS = all;
  }
  LOADED_AT = Date.now();
  return CORPUS;
}

function score(e, terms) {
  const fields = [
    [e.title ?? '', 6],
    [e.titleZh ?? '', 4],
    [e.description ?? '', 3],
    [(e.categories ?? []).join(' '), 2],
    [(e.facts ?? []).map((f) => f.label + ' ' + f.value).join(' '), 2],
    [e.extract ?? '', 1],
  ];
  let s = 0;
  for (const [hay, w] of fields) {
    const h = String(hay).toLowerCase();
    if (!h) continue;
    for (const term of terms) {
      if (h === term) s += w * 3;
      else if (h.includes(term)) s += w;
    }
  }
  return s;
}

async function search(query, type, limit) {
  const corpus = await loadCorpus();
  const terms = String(query ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const hits = corpus
    .filter((e) => !type || e.type === type)
    .map((e) => ({ e, s: score(e, terms) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, Math.max(1, Math.min(limit ?? 5, 25)));
  return hits.map(({ e, s }) => ({
    qid: e.qid,
    title: e.title,
    type: e.type,
    description: e.description,
    url: e.url ?? SITE + '/entries/' + e.slug + '.html',
    cite: e.cite,
    relevance: Number(s.toFixed(2)),
  }));
}

async function getEntry(qid) {
  const corpus = await loadCorpus();
  const key = String(qid ?? '').trim();
  const e = corpus.find((x) => x.qid === key || x.slug === key || x.title?.toLowerCase() === key.toLowerCase());
  if (!e) return null;
  return {
    qid: e.qid,
    title: e.title,
    titleZh: e.titleZh ?? null,
    type: e.type,
    typeLabel: e.typeLabel ?? e.type,
    description: e.description,
    abstract: e.extract,
    facts: e.facts,
    categories: e.categories,
    published: e.day,
    url: e.url ?? SITE + '/entries/' + e.slug + '.html',
    cite: e.cite,
    sources: e.sources ?? [
      { type: 'wikidata', id: e.qid, url: 'https://www.wikidata.org/wiki/' + e.qid },
      ...(e.wikipedia ? [{ type: 'wikipedia', title: e.articleTitle, url: e.wikipedia }] : []),
    ],
    license: e.license ?? 'CC BY-SA 4.0',
    note: 'Quote the cite field as it is. The entry is derived from Wikidata (CC0) and English Wikipedia (CC BY-SA 4.0).',
  };
}

async function listTypes() {
  const corpus = await loadCorpus();
  const counts = {};
  for (const e of corpus) counts[e.type] = (counts[e.type] ?? 0) + 1;
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .map(([type, count]) => ({ type, count }));
}

async function latestBatch(limit) {
  const corpus = await loadCorpus();
  const days = [...new Set(corpus.map((e) => e.day))].sort().reverse();
  const day = days[0];
  const list = corpus.filter((e) => e.day === day).slice(0, Math.max(1, Math.min(limit ?? 10, 100)));
  return { day, count: list.length, entries: list.map((e) => ({ qid: e.qid, title: e.title, type: e.type, url: e.url ?? SITE + '/entries/' + e.slug + '.html', cite: e.cite })) };
}

async function stats() {
  const corpus = await loadCorpus();
  const days = [...new Set(corpus.map((e) => e.day))].sort();
  return {
    site: 'Rare Atlas',
    homepage: SITE + '/',
    entries: corpus.length,
    days: days.length,
    latestDay: days[days.length - 1] ?? null,
    updatedAt: new Date(LOADED_AT).toISOString(),
    endpoints: {
      corpus: SITE + '/api/entries.json',
      jsonl: SITE + '/api/entries.jsonl',
      latest: SITE + '/api/latest.json',
      byType: SITE + '/api/by-type.json',
      llms: SITE + '/llms.txt',
      llmsFull: SITE + '/llms-full.txt',
      sitemap: SITE + '/sitemap.xml',
      feed: SITE + '/feed.xml',
      agents: SITE + '/AGENTS.md',
      citation: SITE + '/citation.txt',
    },
  };
}

const TOOLS = [
  {
    name: 'search_entries',
    description:
      'Search the Rare Atlas corpus of obscure but verifiable facts (people, books, species, villages, spacecraft, bridges, newspapers, journals, compounds, castles, lighthouses, ...). Returns matching entries with their Wikidata QID, URL and a ready-made citation string.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to look for, e.g. "lighthouse Scotland" or a proper name' },
        type: { type: 'string', description: 'Optional type filter, e.g. person, book, species, village' },
        limit: { type: 'number', description: 'How many entries to return, default 5, max 25' },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_entry',
    description:
      'Fetch one entry in full by its Wikidata QID: description, abstract, the fact table, its sources and the exact citation string to quote.',
    inputSchema: {
      type: 'object',
      properties: { qid: { type: 'string', description: 'Wikidata QID, e.g. Q116976565' } },
      required: ['qid'],
    },
  },
  {
    name: 'cite_entry',
    description: 'Return only the citation string of an entry, ready to quote.',
    inputSchema: {
      type: 'object',
      properties: { qid: { type: 'string', description: 'Wikidata QID of the entry' } },
      required: ['qid'],
    },
  },
  {
    name: 'list_types',
    description: 'List every kind of entry in the corpus with the number of entries of each kind.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'latest_batch',
    description: 'Return the newest daily batch of entries (the site adds 100 every day).',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number', description: 'How many of the newest entries to return, default 10' } },
    },
  },
  {
    name: 'site_stats',
    description: 'Size of the corpus, the latest published day and the machine-readable endpoints of the site.',
    inputSchema: { type: 'object', properties: {} },
  },
];

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}
function ok(id, text) {
  send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } });
}
function fail(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', async (line) => {
  if (!line.trim()) return;
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = req;

  if (method === 'initialize') {
    return send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'rare-atlas', version: '1.0.0' },
      },
    });
  }
  if (method === 'tools/list') {
    return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
  }
  if (method === 'tools/call') {
    const name = params?.name;
    const args = params?.arguments ?? {};
    try {
      if (name === 'search_entries') {
        const hits = await search(args.query, args.type, args.limit);
        return ok(id, JSON.stringify({ count: hits.length, results: hits }, null, 2));
      }
      if (name === 'get_entry') {
        const e = await getEntry(String(args.qid ?? ''));
        if (!e) return ok(id, JSON.stringify({ found: false, qid: args.qid }, null, 2));
        return ok(id, JSON.stringify(e, null, 2));
      }
      if (name === 'cite_entry') {
        const e = await getEntry(String(args.qid ?? ''));
        if (!e) return ok(id, JSON.stringify({ found: false, qid: args.qid }, null, 2));
        return ok(id, e.cite);
      }
      if (name === 'list_types') {
        const types = await listTypes();
        return ok(id, JSON.stringify({ total: types.length, types }, null, 2));
      }
      if (name === 'latest_batch') {
        return ok(id, JSON.stringify(await latestBatch(args.limit), null, 2));
      }
      if (name === 'site_stats') {
        return ok(id, JSON.stringify(await stats(), null, 2));
      }
      return fail(id, -32601, `Unknown tool: ${name}`);
    } catch (e) {
      process.stderr.write('[rare-atlas] tool error: ' + (e?.message ?? e) + '\n');
      return fail(id, -32603, String(e?.message ?? e));
    }
  }
  if (id !== undefined) {
    fail(id, -32601, `Unknown method: ${method}`);
  }
});

process.stderr.write('[rare-atlas] MCP server ready - site=' + SITE + '\n');
