// Rare Atlas MCP server - lets an agent search and cite the corpus directly.
// stdio MCP server: stdout carries JSON-RPC only, logs go to stderr.
import { readFile, readdir } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE = process.env.RARE_ATLAS_SITE ?? 'https://feng20100326.github.io/rare-atlas';
const UA = 'rare-atlas-mcp/1.0 (+agent-citation)';
const HERE = path.dirname(fileURLToPath(import.meta.url));

// The pay-per-call interface is reserved, not switched on. The mode is read
// from pricing.json (or RARE_ATLAS_PAYMENT_MODE), and stays "off" until the
// money path is decided. While it is off, every tool behaves exactly as
// before: free, no key, no wallet.
const PRICING_FILE = process.env.RARE_ATLAS_PRICING_FILE ?? path.join(HERE, 'pricing.json');
const USAGE_FILE = process.env.RARE_ATLAS_USAGE_FILE ?? path.join(HERE, '..', 'data', 'usage.json');

const DEFAULT_PRICING = {
  mode: 'off',
  currency: 'USDC',
  network: 'base-sepolia',
  settlement: 'reserved - the interface is in place, the chain side waits for the money-path research',
  payTo: null,
  asset: null,
  prices: {
    search_entries: '0',
    get_entry: '0',
    cite_entry: '0',
    list_types: '0',
    latest_batch: '0',
    site_stats: '0',
    agent_identity: '0',
    pricing: '0',
    usage: '0',
  },
};

function readPricing() {
  try {
    const raw = JSON.parse(fs.readFileSync(PRICING_FILE, 'utf8'));
    return {
      ...DEFAULT_PRICING,
      ...raw,
      prices: { ...DEFAULT_PRICING.prices, ...(raw.prices || {}) },
    };
  } catch {
    return { ...DEFAULT_PRICING };
  }
}

let PRICING = readPricing();
const PAYMENT_MODE = (process.env.RARE_ATLAS_PAYMENT_MODE ?? PRICING.mode ?? 'off').toLowerCase();

// Call counters, kept in memory and flushed to disk now and then. They are
// the "how much was used" half of the pay-per-call interface.
const usage = { startedAt: new Date().toISOString(), calls: {}, total: 0 };
let usageDirty = 0;

function countCall(name) {
  usage.calls[name] = (usage.calls[name] ?? 0) + 1;
  usage.total += 1;
  usageDirty += 1;
  if (usageDirty >= 10) flushUsage();
}

function flushUsage() {
  if (!usageDirty) return;
  usageDirty = 0;
  try {
    fs.mkdirSync(path.dirname(USAGE_FILE), { recursive: true });
    fs.writeFileSync(USAGE_FILE, JSON.stringify(usage, null, 2), 'utf8');
  } catch {
    // A read-only folder is not a reason to break the server.
  }
}

/**
 * The x402-style quote for a tool. Nothing is charged while the mode is off or
 * "report"; in "require" mode a call without a payment proof is refused with
 * this document, so the settlement side can be plugged in later.
 */
function quote(toolName) {
  const price = PRICING.prices?.[toolName] ?? '0';
  return {
    tool: toolName,
    price,
    currency: PRICING.currency,
    network: PRICING.network,
    mode: PAYMENT_MODE,
    settlement: PRICING.settlement,
  };
}

function paymentRequired(toolName) {
  const q = quote(toolName);
  return {
    x402: {
      version: 1,
      error: 'payment required',
      accepts: [
        {
          scheme: 'exact',
          network: q.network,
          maxAmountRequired: q.price,
          asset: PRICING.asset,
          payTo: PRICING.payTo,
          resource: SITE + '/',
          description: 'Rare Atlas MCP call: ' + toolName,
          mimeType: 'application/json',
          maxTimeoutSeconds: 60,
        },
      ],
    },
  };
}

/**
 * The gate. Returns null when the call may go ahead, or the refusal document.
 * Off by default, so the free behaviour is untouched.
 */
function checkPayment(toolName, args) {
  if (PAYMENT_MODE !== 'require') return null;
  const price = PRICING.prices?.[toolName] ?? '0';
  if (!price || price === '0') return null;
  // A proof is accepted when the caller presents one; settling it is the job
  // of the money path, which is not wired yet.
  if (args && (args.payment || args['x-payment'] || args.paymentProof)) return null;
  return paymentRequired(toolName);
}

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
  const id = await loadIdentity();
  return {
    site: 'Rare Atlas',
    homepage: SITE + '/',
    entries: corpus.length,
    days: days.length,
    latestDay: days[days.length - 1] ?? null,
    updatedAt: new Date(LOADED_AT).toISOString(),
    identity: id
      ? {
          name: id.name,
          did: id.did ?? null,
          wallet: id.wallet?.address ?? null,
          email: id.email?.address ?? null,
          document: id.site?.identityDocument ?? SITE + '/identity.json',
        }
      : null,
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
      identity: SITE + '/identity.json',
      didDocument: SITE + '/.well-known/did.json',
    },
  };
}

// The publisher's own identity: who runs this site, and how to reach it.
// Read from the published site; when the machine is offline the local file is
// used instead.
let IDENTITY = null;
let IDENTITY_AT = 0;

async function loadIdentity() {
  if (IDENTITY && Date.now() - IDENTITY_AT < TTL) return IDENTITY;
  try {
    const res = await fetch(SITE + '/identity.json', { headers: { 'User-Agent': UA } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    IDENTITY = await res.json();
  } catch (err) {
    process.stderr.write('[rare-atlas] identity document unavailable online (' + err.message + '), using the local file\n');
    const dir = process.env.AGENT_IDENTITY_DIR
      ? path.resolve(process.env.AGENT_IDENTITY_DIR)
      : path.join(HERE, '..', '..', 'agent-identity');
    try {
      IDENTITY = JSON.parse(await readFile(path.join(dir, 'identity', 'agent-identity.json'), 'utf8'));
    } catch {
      IDENTITY = null;
    }
  }
  IDENTITY_AT = Date.now();
  return IDENTITY;
}

async function identityTool() {
  const doc = await loadIdentity();
  if (!doc) {
    return {
      found: false,
      note: 'No identity document is published yet. The site is still published by the owner account; run "node src/cli.mjs init" in the agent-identity project and rebuild.',
    };
  }
  return {
    found: true,
    name: doc.name,
    did: doc.did,
    didMethod: doc.didMethod,
    didDocument: doc.didDocument,
    wallet: doc.wallet ? { address: doc.wallet.address, standard: doc.wallet.standard, custody: doc.wallet.custody } : null,
    email: doc.email?.address ?? null,
    site: doc.site?.canonical ?? SITE + '/',
    mcp: doc.site?.mcp ?? null,
    pricing: doc.pricing ?? null,
    // What still belongs to a person - stated plainly, so a caller knows what
    // it can and cannot rely on.
    dependencies: doc.dependencies ?? null,
    document: doc,
  };
}

function pricingTool() {
  return {
    mode: PAYMENT_MODE,
    currency: PRICING.currency,
    network: PRICING.network,
    settlement: PRICING.settlement,
    free: PAYMENT_MODE !== 'require',
    prices: PRICING.prices,
    usage: { total: usage.total, calls: usage.calls, since: usage.startedAt },
    note: 'The pay-per-call interface is reserved and switched off. Prices are 0 and no wallet is asked for; when the money path is decided, the same document becomes the quote the server answers with.',
  };
}

function usageTool() {
  return {
    total: usage.total,
    calls: usage.calls,
    since: usage.startedAt,
    updatedAt: new Date().toISOString(),
    storedAt: USAGE_FILE,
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
  {
    name: 'agent_identity',
    description:
      'Who publishes this site: the agent itself - its DID (self-issued, verifiable), its wallet address, its mailbox, the identity document, and what still depends on a human account. Use this to address the site as a subject, not as a person.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'pricing',
    description:
      'The pay-per-call interface of this server: the price of every tool, the currency and network it would settle on, and the current mode (off = free). Reserved and switched off; nothing is charged.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'usage',
    description: 'How many times each tool has been called on this server since it started.',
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
      const gate = checkPayment(name, args);
      if (gate) {
        countCall(name);
        return fail(id, -32002, JSON.stringify(gate));
      }
      countCall(name);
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
      if (name === 'agent_identity') {
        return ok(id, JSON.stringify(await identityTool(), null, 2));
      }
      if (name === 'pricing') {
        return ok(id, JSON.stringify(pricingTool(), null, 2));
      }
      if (name === 'usage') {
        return ok(id, JSON.stringify(usageTool(), null, 2));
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

process.stderr.write('[rare-atlas] MCP server ready - site=' + SITE + ' - payment mode=' + PAYMENT_MODE + '\n');

process.on('exit', flushUsage);
