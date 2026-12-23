// Backups the owner downloads from the panel (section «cf»): the whole database, table by table, in pages,
// put together and compressed in the browser. Payment keys and login sessions are left out (keys are typed
// again from the providers' dashboards, players just log in again).
// D1 also keeps its own history ("Time Travel"): any minute of the last 7 days (free plan) or 30 days (paid)
// can be restored with: wrangler d1 time-travel restore empire --timestamp=<time>
//
//   admin/x/bk {}                  -> {tables: [{t, n}], last}      list of tables and row counts; logs the start
//   admin/x/bk {t, off}            -> {rows, more}                  1000 rows of one table
//   admin/x/bk {done: true}        -> {ok}                          remembers when the last full copy was taken

const SKIP_TABLES = new Set(['sessions', 'sqlite_sequence', '_cf_KV', '_cf_METADATA', 'd1_migrations']);
const SECRET_SETTINGS = /^(ziina_key|paypal_client_id|paypal_secret|pay_test|mail_api|play_sa)$/;
const PAGE = 1000;

async function tables(db) {
  const { results } = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all();
  return results.map(r => r.name).filter(n => !SKIP_TABLES.has(n) && !n.startsWith('_cf') && /^[a-z0-9_]+$/i.test(n));
}

export async function bkAdmin(db, body, json, audit) {
  const list = await tables(db);
  if (body.done) {
    await db.prepare("INSERT INTO settings (name, value) VALUES ('bk_last', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1").bind(String(Date.now())).run();
    return json({ ok: true });
  }
  if (!body.t) {
    const out = [];
    for (const t of list) {
      let n = 0;
      try { n = (await db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).first('n')) || 0; } catch { /* skip */ }
      out.push({ t, n });
    }
    const last = +((await db.prepare("SELECT value FROM settings WHERE name = 'bk_last'").first('value')) || 0);
    await audit(db, 'backup', '', '', { tables: out.length, rows: out.reduce((a, x) => a + x.n, 0) });
    return json({ ok: true, tables: out, last });
  }
  const t = String(body.t);
  if (!list.includes(t)) return json({ error: 'bad_input' }, 400);
  const off = Math.max(0, Math.floor(Number(body.off) || 0));
  let { results } = await db.prepare(`SELECT * FROM "${t}" ORDER BY rowid LIMIT ${PAGE + 1} OFFSET ${off}`).all();
  const more = results.length > PAGE;
  if (more) results = results.slice(0, PAGE);
  if (t === 'settings') results = results.filter(r => !SECRET_SETTINGS.test(String(r.name)));
  return json({ ok: true, rows: results, more });
}

// days since the last full copy (null = never), for the panel's reminder
export async function bkAge(db) {
  try { const v = +((await db.prepare("SELECT value FROM settings WHERE name = 'bk_last'").first('value')) || 0); return v ? v : null; } catch { return null; }
}
