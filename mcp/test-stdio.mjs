// End-to-end check of the MCP server over stdio.
//
//   node mcp/test-stdio.mjs
//
// It starts the server, asks for the tool list, calls a few tools and prints
// what came back - including the identity, the pricing quote and the usage
// counter. The site is read from the local files when the network is down.

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const server = spawn(process.execPath, [path.join(HERE, 'server.mjs')], {
  stdio: ['pipe', 'pipe', 'pipe'],
  env: { ...process.env, RARE_ATLAS_SITE: process.env.RARE_ATLAS_SITE ?? 'https://feng20100326.github.io/rare-atlas' },
});

let buffer = '';
const pending = new Map();

server.stdout.on('data', (chunk) => {
  buffer += chunk.toString();
  let index;
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (!line.trim()) continue;
    try {
      const msg = JSON.parse(line);
      if (pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    } catch {
      // not a JSON-RPC line
    }
  }
});

server.stderr.on('data', (chunk) => {
  const text = chunk.toString().trim();
  if (text) console.log('[server] ' + text);
});

let nextId = 1;
function call(method, params) {
  const id = nextId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    server.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

function textOf(msg) {
  return msg?.result?.content?.[0]?.text ?? JSON.stringify(msg);
}

const failures = [];
function check(name, condition, detail = '') {
  if (condition) console.log('  ✓ ' + name);
  else {
    failures.push(name);
    console.log('  ✗ ' + name + (detail ? ' — ' + detail : ''));
  }
}

console.log('MCP 服务器（stdio）');

const init = await call('initialize', {});
check('initialize 有响应', !!init.result, JSON.stringify(init).slice(0, 200));
check('协议版本 2024-11-05', init.result?.protocolVersion === '2024-11-05');

const list = await call('tools/list', {});
const names = (list.result?.tools ?? []).map((t) => t.name);
console.log('  工具：' + names.join(', '));
for (const tool of ['search_entries', 'get_entry', 'cite_entry', 'list_types', 'latest_batch', 'site_stats', 'agent_identity', 'pricing', 'usage']) {
  check('工具 ' + tool + ' 已注册', names.includes(tool));
}

const search = await call('tools/call', { name: 'search_entries', arguments: { query: 'lighthouse Scotland', limit: 2 } });
check('search_entries 有结果', /"count":\s*[1-9]/.test(textOf(search)), textOf(search).slice(0, 160));

const stats = await call('tools/call', { name: 'site_stats', arguments: {} });
check('site_stats 有条目数', /"entries":\s*\d+/.test(textOf(stats)));

const identity = await call('tools/call', { name: 'agent_identity', arguments: {} });
const identityText = textOf(identity);
const identityJson = (() => {
  try {
    return JSON.parse(identityText);
  } catch {
    return {};
  }
})();
console.log('  身份：' + (identityJson.did ?? identityJson.note ?? '（无）'));
check('agent_identity 能返回身份（或明确说明还没有）', identityJson.found === true || typeof identityJson.note === 'string');

const pricing = await call('tools/call', { name: 'pricing', arguments: {} });
const pricingJson = (() => {
  try {
    return JSON.parse(textOf(pricing));
  } catch {
    return {};
  }
})();
check('pricing 默认是免费（mode=off）', pricingJson.mode === 'off', JSON.stringify(pricingJson).slice(0, 120));
check('pricing 给出每个工具的价格', pricingJson.prices && typeof pricingJson.prices === 'object');

const usage = await call('tools/call', { name: 'usage', arguments: {} });
const usageJson = (() => {
  try {
    return JSON.parse(textOf(usage));
  } catch {
    return {};
  }
})();
check('usage 记下了调用次数', (usageJson.total ?? 0) >= 4, JSON.stringify(usageJson).slice(0, 160));

server.stdin.end();
await new Promise((r) => server.on('close', r));

console.log(failures.length ? '\n✗ ' + failures.length + ' 项失败' : '\n✓ 全部通过');
process.exitCode = failures.length ? 1 : 0;
