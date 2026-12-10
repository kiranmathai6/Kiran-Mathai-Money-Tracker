/**
 * A tiny stand-in for Supabase (auth + the REST calls the app uses), for multi-device sync tests.
 * Mirrors the real database's rules that matter for sync:
 *  - every row belongs to one login (row level security)
 *  - upsert on (user_id, id); an older edit arriving late never overwrites a newer one (mm_touch)
 *  - each write gets a fresh server timestamp `synced_at` (what devices pull by)
 *  - no deletes
 */
import http from 'node:http';

type Row = Record<string, any>;
const TABLES = ['accounts', 'categories', 'transactions', 'schedules', 'budgets', 'goals', 'loans', 'rules', 'settings', 'push_subscriptions'];

export class FakeSupabase {
  users = new Map<string, { id: string; email: string; password: string }>();
  tables = new Map<string, Map<string, Row>>(TABLES.map((t) => [t, new Map()]));
  private clock = Date.parse('2026-01-01T00:00:00Z');
  private server?: http.Server;
  offline = false;

  reset() {
    this.users.clear();
    for (const t of TABLES) this.tables.set(t, new Map());
    this.offline = false;
  }

  rows(table: string, live = true) {
    return [...this.tables.get(table)!.values()].filter((r) => !live || !r.deleted);
  }

  private stamp() {
    this.clock += 1;
    return new Date(this.clock).toISOString();
  }

  private token(userId: string) {
    const b = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const exp = Math.floor(Date.now() / 1000) + 10 * 365 * 86400;
    return `${b({ alg: 'HS256', typ: 'JWT' })}.${b({ sub: userId, role: 'authenticated', aud: 'authenticated', exp })}.sig`;
  }

  private session(u: { id: string; email: string }) {
    const now = Math.floor(Date.now() / 1000);
    return {
      access_token: this.token(u.id),
      token_type: 'bearer',
      expires_in: 10 * 365 * 86400,
      expires_at: now + 10 * 365 * 86400,
      refresh_token: 'r-' + u.id,
      user: { id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() },
    };
  }

  private userFrom(req: http.IncomingMessage) {
    const m = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''));
    if (!m) return null;
    try {
      const sub = JSON.parse(Buffer.from(m[1].split('.')[1], 'base64url').toString()).sub;
      return [...this.users.values()].find((u) => u.id === sub) ?? null;
    } catch {
      return null;
    }
  }

  start(port: number) {
    this.server = http.createServer((req, res) => void this.handle(req, res));
    return new Promise<void>((ok) => this.server!.listen(port, '127.0.0.1', ok));
  }
  stop() {
    return new Promise<void>((ok) => (this.server ? this.server.close(() => ok()) : ok()));
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
    res.setHeader('Access-Control-Expose-Headers', '*');
    if (req.method === 'OPTIONS') return res.writeHead(204).end();
    if (this.offline) return res.destroy();
    const url = new URL(req.url!, 'http://x');
    let body: any = null;
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    if (chunks.length) body = JSON.parse(Buffer.concat(chunks).toString() || 'null');
    const json = (code: number, o: unknown) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(o));

    // ---- auth
    if (url.pathname === '/auth/v1/signup') {
      if ([...this.users.values()].some((u) => u.email === body.email)) return json(422, { code: 422, error_code: 'user_already_exists', msg: 'User already registered' });
      const u = { id: crypto.randomUUID(), email: body.email, password: body.password };
      this.users.set(u.id, u);
      return json(200, this.session(u));
    }
    if (url.pathname === '/auth/v1/token') {
      if (url.searchParams.get('grant_type') === 'refresh_token') {
        const u = this.users.get(String(body.refresh_token).slice(2));
        return u ? json(200, this.session(u)) : json(400, { error: 'invalid_grant', error_description: 'Invalid Refresh Token' });
      }
      const u = [...this.users.values()].find((x) => x.email === body.email && x.password === body.password);
      return u ? json(200, this.session(u)) : json(400, { error: 'invalid_grant', error_description: 'Invalid login credentials', code: 'invalid_credentials' });
    }
    if (url.pathname === '/auth/v1/user') {
      const u = this.userFrom(req);
      return u ? json(200, this.session(u).user) : json(401, { msg: 'not signed in' });
    }
    if (url.pathname === '/auth/v1/logout') return res.writeHead(204).end();

    // ---- REST (row level security: only your own rows)
    const m = /^\/rest\/v1\/(\w+)$/.exec(url.pathname);
    if (!m || !this.tables.has(m[1])) return json(404, { message: 'not found' });
    const user = this.userFrom(req);
    if (!user) return json(401, { message: 'permission denied' });
    const table = this.tables.get(m[1])!;
    if (req.method === 'GET') {
      let rows = [...table.values()].filter((r) => r.user_id === user.id);
      let order = '';
      let limit = Infinity;
      for (const [k, v] of url.searchParams) {
        if (k === 'select') continue;
        if (k === 'order') order = v;
        else if (k === 'limit') limit = Number(v);
        else {
          const [op, ...rest] = v.split('.');
          const val = rest.join('.');
          const cmp = (x: any) => (typeof x === 'boolean' ? String(x) : String(x));
          if (op === 'eq') rows = rows.filter((r) => cmp(r[k]) === val);
          else if (op === 'gt') rows = rows.filter((r) => String(r[k]) > val);
        }
      }
      if (order.startsWith('synced_at')) rows.sort((a, b) => (a.synced_at < b.synced_at ? -1 : 1));
      return json(200, rows.slice(0, limit));
    }
    if (req.method === 'POST') {
      const list: Row[] = Array.isArray(body) ? body : [body];
      for (const r of list) {
        if (r.user_id !== user.id) return json(403, { message: 'new row violates row-level security policy' });
        const key = `${r.user_id}|${r.id}`;
        const old = table.get(key);
        if (old && Date.parse(r.updated_at) < Date.parse(old.updated_at)) continue; // newer edit wins
        table.set(key, { ...(old ?? {}), ...r, synced_at: this.stamp() });
      }
      return res.writeHead(201).end();
    }
    return json(405, { message: 'method not allowed' });
  }
}
