/**
 * A stand-in for the Supabase client, for page tests. It serves fixture rows
 * per table through the same chained calls the pages make, so a page loads
 * its data and renders exactly as it would for a member with that data.
 *
 * Deliberately permissive: an unknown table returns no rows, an unknown
 * function returns nothing. A page must survive that too. One function is
 * answered without being asked for: engine-day-open, worked out from the
 * test's own tables by the server's code, since no Engine day opens without it.
 */
import { engineDayOpen } from './engineDayAnswer';

type Row = Record<string, unknown>;
export interface FakeData {
  userId: string;
  email?: string;
  tables: Record<string, Row[]>;
  functions?: Record<string, unknown>;
  rpc?: Record<string, unknown>;
  /** When given, every rpc call is pushed here, so a test can check what was asked for. */
  rpcCalls?: Array<{ name: string; args: unknown }>;
}

function builder(rows: Row[], writes: { table: string; op: string; payload: unknown }[], table: string, failing: () => boolean = () => false) {
  let out = rows.slice();
  let single: 'one' | 'maybe' | null = null;
  let head = false;
  let wantCount = false;
  let limitN: number | null = null;
  let wrote = false;
  const q: Record<string, unknown> = {};
  const filt = (fn: (r: Row) => boolean) => { out = out.filter(fn); return q; };
  const plain = (c: string) => !c.includes('->') && !c.includes('.') && !c.includes('(');
  Object.assign(q, {
    select(_cols?: string, opts?: { count?: string; head?: boolean }) { if (opts?.head) head = true; if (opts?.count) wantCount = true; return q; },
    eq(c: string, v: unknown) { return plain(c) ? filt((r) => !(c in r) || r[c] === v) : q; },
    neq(c: string, v: unknown) { return plain(c) ? filt((r) => r[c] !== v) : q; },
    in(c: string, vs: unknown[]) { return plain(c) ? filt((r) => !(c in r) || vs.includes(r[c])) : q; },
    is(c: string, v: unknown) { return plain(c) ? filt((r) => (r[c] ?? null) === v) : q; },
    not(c: string, op: string, v: unknown) {
      if (!plain(c)) return q;
      if (op === 'is') return filt((r) => (r[c] ?? null) !== v);
      if (op === 'in') { const list = String(v).replace(/[()"]/g, '').split(','); return filt((r) => !list.includes(String(r[c]))); }
      return q;
    },
    gte(c: string, v: unknown) { return plain(c) ? filt((r) => r[c] == null || String(r[c]) >= String(v)) : q; },
    gt(c: string, v: unknown) { return plain(c) ? filt((r) => r[c] == null || String(r[c]) > String(v)) : q; },
    lte(c: string, v: unknown) { return plain(c) ? filt((r) => r[c] == null || String(r[c]) <= String(v)) : q; },
    lt(c: string, v: unknown) { return plain(c) ? filt((r) => r[c] == null || String(r[c]) < String(v)) : q; },
    like() { return q; }, ilike() { return q; }, or() { return q; }, filter() { return q; }, match() { return q; },
    contains() { return q; }, overlaps() { return q; }, textSearch() { return q; },
    order(c: string, o?: { ascending?: boolean }) {
      // Numbers are ordered as numbers, as the database orders them (10 after 2).
      const cmp = (x: unknown, y: unknown) => (typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '') < String(y ?? '') ? -1 : String(x ?? '') > String(y ?? '') ? 1 : 0);
      if (plain(c)) out = out.slice().sort((a, b) => cmp(a[c], b[c]) * (o?.ascending === false ? -1 : 1));
      return q;
    },
    limit(n: number) { limitN = n; return q; },
    range() { return q; },
    single() { single = 'one'; return q; },
    maybeSingle() { single = 'maybe'; return q; },
    insert(payload: unknown) { writes.push({ table, op: 'insert', payload }); out = Array.isArray(payload) ? (payload as Row[]) : [payload as Row]; return q; },
    upsert(payload: unknown) { wrote = true; writes.push({ table, op: 'upsert', payload }); out = Array.isArray(payload) ? (payload as Row[]) : [payload as Row]; return q; },
    update(payload: unknown) { writes.push({ table, op: 'update', payload }); return q; },
    delete() { writes.push({ table, op: 'delete', payload: null }); return q; },
    then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
      // A test can make saves to a table fail, to check the page says so.
      if (wrote && failing()) return Promise.resolve({ data: null, error: { message: 'write refused (test)' } }).then(resolve, reject);
      const list = limitN != null ? out.slice(0, limitN) : out;
      const res = head
        ? { data: null, error: null, count: list.length }
        : single
        ? { data: list[0] ?? null, error: single === 'one' && !list[0] ? { message: 'no rows' } : null }
        : { data: list, error: null, ...(wantCount ? { count: list.length } : {}) };
      return Promise.resolve(res).then(resolve, reject);
    },
  });
  return q;
}

export function fakeSupabase(d: FakeData) {
  const writes: { table: string; op: string; payload: unknown }[] = [];
  /** Tables whose upserts fail. A test adds a name to make saves fail. */
  const failUpserts = new Set<string>();
  const session = { access_token: 'test-token', user: { id: d.userId, email: d.email ?? 'member@example.com' } };
  const channel: Record<string, unknown> = {};
  Object.assign(channel, { on: () => channel, subscribe: () => channel, unsubscribe: () => Promise.resolve() });
  return {
    writes,
    failUpserts,
    session,
    client: {
      from: (table: string) => builder(d.tables[table] ?? [], writes, table, () => failUpserts.has(table)),
      rpc: (name: string, args?: unknown) => {
        d.rpcCalls?.push({ name, args });
        return Promise.resolve({ data: d.rpc?.[name] ?? null, error: null });
      },
      // An answer may be fixed, or a function of what the page sent (a stand-in for the server function).
      functions: { invoke: (name: string, opts?: { body?: unknown }) => { const a = d.functions?.[name] ?? (name === 'engine-day-open' ? engineDayOpen(d.tables) : undefined); return Promise.resolve({ data: (typeof a === 'function' ? (a as (body: unknown, ctx: unknown) => unknown)(opts?.body, { writes, failing: (t: string) => failUpserts.has(t) }) : a) ?? null, error: null }); } },
      auth: {
        getSession: () => Promise.resolve({ data: { session }, error: null }),
        getUser: () => Promise.resolve({ data: { user: session.user }, error: null }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
        signOut: () => Promise.resolve({ error: null }),
      },
      channel: () => channel,
      removeChannel: () => Promise.resolve(),
      storage: { from: () => ({ getPublicUrl: () => ({ data: { publicUrl: '' } }), upload: () => Promise.resolve({ data: null, error: null }) }) },
    },
  };
}
