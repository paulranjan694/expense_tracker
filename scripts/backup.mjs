// Weekly backup: Supabase -> Google Sheet.
// Zero dependencies (Node 18+). Runs in GitHub Actions; see .github/workflows/backup.yml.
//
// Required environment variables (set as GitHub repository secrets):
//   SUPABASE_URL                 e.g. https://abcd1234.supabase.co
//   SUPABASE_SERVICE_ROLE_KEY    Project Settings -> API -> service_role (SECRET, never put in the app)
//   GOOGLE_SERVICE_ACCOUNT_JSON  full contents of the service-account key file
//   GOOGLE_SHEET_ID              the long id in the Google Sheet URL
//
// What it writes into the sheet:
//   "Latest"             overwritten every run with every expense
//   "Backup YYYY-MM-DD"  a dated snapshot per run (the newest KEEP_SNAPSHOTS are kept)

import crypto from 'node:crypto';

const KEEP_SNAPSHOTS = 12;
const LATEST_TAB = 'Latest';
const SNAPSHOT_RE = /^Backup \d{4}-\d{2}-\d{2}$/;

function need(name) {
  const v = process.env[name];
  if (!v || !v.trim()) throw new Error(`Missing required secret/env var: ${name}`);
  return v.trim();
}

const SUPABASE_URL = need('SUPABASE_URL').replace(/\/+$/, '');
const SERVICE_KEY = need('SUPABASE_SERVICE_ROLE_KEY');
const SHEET_ID = need('GOOGLE_SHEET_ID');
let SA;
try {
  SA = JSON.parse(need('GOOGLE_SERVICE_ACCOUNT_JSON'));
} catch {
  throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON. Paste the whole key file contents.');
}
if (!SA.client_email || !SA.private_key) throw new Error('Service account JSON lacks client_email/private_key.');

/* ---------------- Supabase ---------------- */
async function fetchAll(table, select, order) {
  const size = 1000;
  const rows = [];
  for (let from = 0; ; from += size) {
    const url = `${SUPABASE_URL}/rest/v1/${table}?select=${encodeURIComponent(select)}&order=${order}`;
    const res = await fetch(url, {
      headers: {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        'Range-Unit': 'items',
        Range: `${from}-${from + size - 1}`
      }
    });
    if (!res.ok) throw new Error(`Supabase ${table} fetch failed: ${res.status} ${await res.text()}`);
    const page = await res.json();
    rows.push(...page);
    if (page.length < size) break;
  }
  return rows;
}

/* ---------------- Google auth (service account JWT) ---------------- */
const b64url = (buf) => Buffer.from(buf).toString('base64url');

async function googleToken() {
  const now = Math.floor(Date.now() / 1000);
  const tokenUri = SA.token_uri || 'https://oauth2.googleapis.com/token';
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({
    iss: SA.client_email,
    scope: 'https://www.googleapis.com/auth/spreadsheets',
    aud: tokenUri,
    iat: now,
    exp: now + 3600
  }));
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${claim}`);
  const signature = b64url(signer.sign(SA.private_key));
  const res = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${header}.${claim}.${signature}`
    })
  });
  if (!res.ok) throw new Error(`Google auth failed: ${res.status} ${await res.text()}`);
  return (await res.json()).access_token;
}

/* ---------------- Google Sheets ---------------- */
const SHEETS = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(SHEET_ID)}`;
let TOKEN = '';

async function sheets(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${SHEETS}${path}`, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  if (!res.ok) {
    const text = await res.text();
    const hint = res.status === 403 || res.status === 404
      ? ' (Did you share the sheet with the service account email as Editor?)' : '';
    throw new Error(`Sheets API ${method} ${path.split('?')[0]} failed: ${res.status} ${text}${hint}`);
  }
  return res.json();
}

const quoteTab = (name) => `'${name.replace(/'/g, "''")}'`;

async function listTabs() {
  const meta = await sheets('?fields=sheets.properties(sheetId,title)');
  return meta.sheets.map((s) => s.properties);
}

async function ensureTab(title, existing) {
  if (existing.some((t) => t.title === title)) return;
  await sheets(':batchUpdate', { method: 'POST', body: { requests: [{ addSheet: { properties: { title } } }] } });
  existing.push({ title });
}

async function writeTab(title, values) {
  const range = encodeURIComponent(`${quoteTab(title)}`);
  await sheets(`/values/${range}:clear`, { method: 'POST', body: {} });
  // RAW so a note like "=1+1" is stored as plain text, never evaluated as a formula.
  await sheets(`/values/${encodeURIComponent(`${quoteTab(title)}!A1`)}?valueInputOption=RAW`, {
    method: 'PUT',
    body: { range: `${quoteTab(title)}!A1`, majorDimension: 'ROWS', values }
  });
}

/* ---------------- Main ---------------- */
const HEADER = [
  'Date', 'Amount (INR)', 'Category', 'Person', 'Note', 'Struck out',
  'Added by', 'Created (UTC)', 'Last edited (UTC)', 'Edited by', 'Entry ID'
];

async function main() {
  console.log('Fetching data from Supabase...');
  const [cats, people, expenses] = await Promise.all([
    fetchAll('categories', 'id,name', 'name'),
    fetchAll('people', 'id,name', 'name'),
    fetchAll('expenses',
      'id,spent_on,amount,category_id,person_id,note,struck,added_by,created_at,updated_at,updated_by',
      'spent_on.asc,created_at.asc')
  ]);
  const catName = new Map(cats.map((c) => [c.id, c.name]));
  const personName = new Map(people.map((p) => [p.id, p.name]));
  console.log(`Fetched ${expenses.length} expenses, ${cats.length} categories, ${people.length} people.`);

  const values = [
    HEADER,
    ...expenses.map((e) => [
      e.spent_on,
      Number(e.amount),
      catName.get(e.category_id) || 'Unknown',
      e.person_id ? (personName.get(e.person_id) || 'Unknown') : 'Unassigned',
      e.note || '',
      e.struck ? 'YES' : '',
      e.added_by || '',
      e.created_at,
      e.updated_at,
      e.updated_by || '',
      e.id
    ])
  ];

  console.log('Signing in to Google...');
  TOKEN = await googleToken();
  const tabs = await listTabs();

  // Safety net: never replace a populated backup with an empty one.
  if (expenses.length === 0 && tabs.some((t) => t.title === LATEST_TAB)) {
    const prev = await sheets(`/values/${encodeURIComponent(`${quoteTab(LATEST_TAB)}!A1:A2`)}`);
    if ((prev.values || []).length > 1) {
      throw new Error('Supabase returned 0 expenses but the sheet already has data. Refusing to overwrite the backup. Investigate!');
    }
  }

  const stamp = new Date().toISOString().slice(0, 10);
  const snapshot = `Backup ${stamp}`;

  await ensureTab(LATEST_TAB, tabs);
  await ensureTab(snapshot, tabs);
  await writeTab(snapshot, values);   // write the dated copy first
  await writeTab(LATEST_TAB, values);
  console.log(`Wrote "${LATEST_TAB}" and "${snapshot}" (${expenses.length} rows).`);

  // Prune old dated snapshots.
  const fresh = await listTabs();
  const old = fresh
    .filter((t) => SNAPSHOT_RE.test(t.title))
    .sort((a, b) => b.title.localeCompare(a.title))
    .slice(KEEP_SNAPSHOTS);
  if (old.length) {
    await sheets(':batchUpdate', {
      method: 'POST',
      body: { requests: old.map((t) => ({ deleteSheet: { sheetId: t.sheetId } })) }
    });
    console.log(`Pruned ${old.length} old snapshot tab(s).`);
  }
  console.log('Backup complete.');
}

main().catch((err) => {
  console.error('BACKUP FAILED:', err.message);
  process.exit(1);
});
