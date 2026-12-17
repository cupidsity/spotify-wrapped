// Lists the error reports the live site has collected, newest first, grouped by
// what went wrong so repeats show up as one line with a count.
//
// Reads from the R2 bucket over its S3-compatible API. One-time setup, from this folder:
//   cp .env.example .env    then fill in the R2 token (see .env / README)
// Then any time:            npm run errors            (or: npm run errors -- 2026-12-20)
import { S3Client, GetObjectCommand, paginateListObjectsV2 } from '@aws-sdk/client-s3';
import { readFile } from 'node:fs/promises';
import { SourceMapConsumer } from 'source-map-js';

// Load R2 credentials from .env (gitignored) if they aren't already in the environment.
try {
  for (const line of (await readFile('.env', 'utf8')).split('\n')) {
    const m = line.match(/^(R2_ACCOUNT_ID|R2_ACCESS_KEY_ID|R2_SECRET_ACCESS_KEY|R2_BUCKET|SITE)=["']?(.*?)["']?$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
} catch { /* no .env: rely on the environment */ }

const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY } = process.env;
const BUCKET = process.env.R2_BUCKET || 'wrapped-extended-reports';
if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY) {
  console.log('No R2 credentials. Copy .env.example to .env and fill in R2_ACCOUNT_ID,');
  console.log('R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY (R2 → Manage API Tokens → Object Read & Write).');
  process.exit(1);
}

const s3 = new S3Client({
  region: 'auto',
  endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
});

// Where the live site is, to fetch each version's source map (set SITE=... to override).
const SITE = process.env.SITE || 'https://spotifywrappedextended.dev';
const maps = new Map();
async function original(frame) {
  const m = frame.match(/^assets\/app-([0-9a-f]+)\.js:(\d+):(\d+)$/);
  if (!m) return frame;
  if (!maps.has(m[1])) {
    maps.set(m[1], fetch(`${SITE}/assets/app-${m[1]}.js.map`).then((r) => (r.ok ? r.json() : null)).then((j) => j && new SourceMapConsumer(j)).catch(() => null));
  }
  const c = await maps.get(m[1]);
  const p = c?.originalPositionFor({ line: +m[2], column: +m[3] - 1 });
  return p?.source ? `${p.source.replace(/^(\.\.\/)+/, '')}:${p.line}` : frame;
}

const day = process.argv[2] || '';
const reports = [];
for await (const page of paginateListObjectsV2({ client: s3 }, { Bucket: BUCKET, Prefix: `reports/${day}` })) {
  for (const obj of page.Contents || []) {
    const res = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: obj.Key }));
    reports.push(JSON.parse(await res.Body.transformToString()));
  }
}

if (!reports.length) { console.log('No error reports yet.'); process.exit(0); }

const groups = new Map();
for (const r of reports) {
  const key = [r.kind, r.error, r.step || '', r.where?.[0] || ''].join(' | ');
  const g = groups.get(key) || { count: 0, last: '', browsers: new Set(), versions: new Set(), example: r };
  g.count++; g.browsers.add(r.browser); g.versions.add(r.version);
  if (r.at > g.last) { g.last = r.at; g.example = r; }
  groups.set(key, g);
}

for (const [key, g] of [...groups].sort((a, b) => b[1].last.localeCompare(a[1].last))) {
  console.log(`\n${g.count}x  ${key}`);
  console.log(`    last ${g.last}  ·  ${[...g.browsers].join(', ')}  ·  version ${[...g.versions].join(', ')}`);
  if (g.example.where?.length) console.log(`    at ${(await Promise.all(g.example.where.map(original))).join('  ←  ')}`);
  for (const f of g.example.layout?.files || []) console.log(`    file ${f.name} [${f.kind}]: ${f.fields.join(', ') || '(no fields)'}`);
  if (g.example.layout?.otherFiles) console.log(`    + ${g.example.layout.otherFiles} other files skipped`);
}
console.log(`\n${reports.length} report(s) in ${groups.size} group(s).`);
