// Lóri okosít – névtelen látogatásszámláló (azonosító, IP és személyes adat nélkül)
// POST /api/stat  {sid, v, nv, nf, t, c, ts, g:{1:n,...}}  – jel a böngészőből (sid: lapbetöltésenként új, véletlen, sehol nem tároljuk tartósan)
// GET  /api/stat?pub=1   – {active}: hányan vannak most az oldalon
// GET  /api/stat?key=... – admin összesítő
import { getStore } from "@netlify/blobs";
import { createHash } from "node:crypto";

const ADMIN_HASH = "fb9e2318e9e525567fa2b4da2dafa58669aeeb88f7081a9d04a11dbd82d899c5";
const ACTIVE_MS = 2 * 60 * 1000;          // 2 percen belüli jel = aktív
const DROP_MS = 15 * 60 * 1000;           // 15 perce néma kulcsot töröljük
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const day = (d = new Date()) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Budapest" }).format(d); // ÉÉÉÉ-HH-NN
const num = (x, max) => { x = Math.floor(Number(x) || 0); return x < 0 ? 0 : x > max ? max : x; };
const empty = () => ({ dev: 0, visits: 0, tasks: 0, ok: 0, tests: 0, g: {} });

async function countActive(act, prune) {
  const now = Date.now(); let n = 0;
  const { blobs } = await act.list();
  const vals = await Promise.all(blobs.map(b => act.get(b.key).then(v => [b.key, Number(v) || 0])));
  for (const [k, t] of vals) {
    if (now - t < ACTIVE_MS) n++;
    else if (prune && now - t > DROP_MS) act.delete(k).catch(() => {});
  }
  return n;
}

async function bump(st, key, d) {
  const cur = (await st.get(key, { type: "json" })) || empty();
  for (const f of ["dev", "visits", "tasks", "ok", "tests"]) cur[f] = (cur[f] || 0) + (d[f] || 0);
  cur.g = cur.g || {};
  for (const [g, n] of Object.entries(d.g || {})) cur.g[g] = (cur.g[g] || 0) + n;
  await st.setJSON(key, cur);
}

export default async (req) => {
  const act = getStore({ name: "lori-active", consistency: "strong" });
  const st = getStore({ name: "lori-stat", consistency: "strong" });
  const url = new URL(req.url);

  if (req.method === "POST") {
    let b = {};
    try { b = JSON.parse(await req.text()); } catch { return J({ ok: false }, 400); }
    const sid = String(b.sid || "").replace(/[^a-zA-Z0-9-]/g, "").slice(0, 40);
    if (sid.length < 8) return J({ ok: false }, 400);
    await act.set(sid, String(Date.now()));
    const g = {};
    for (const [k, v] of Object.entries(b.g || {})) if (/^[1-4]$/.test(k)) g[k] = num(v, 100);
    const d = { visits: num(b.v, 1), dev: num(b.nv, 1), tasks: num(b.t, 100), ok: num(b.c, 100), tests: num(b.ts, 10), g };
    d.ok = Math.min(d.ok, d.tasks);
    if (d.visits || d.dev || d.tasks || d.tests) {
      await bump(st, "d/" + day(), d);
      await bump(st, "total", { ...d, dev: num(b.nf, 1) });
    }
    return J({ ok: true });
  }

  if (url.searchParams.get("pub")) return J({ active: await countActive(act, Math.random() < 0.2) });

  const key = url.searchParams.get("key") || "";
  if (createHash("sha256").update(key).digest("hex") !== ADMIN_HASH) return J({ error: "Hibás kulcs" }, 403);
  const ks = [...new Set(Array.from({ length: 31 }, (_, i) => day(new Date(Date.now() - i * 86400000))))].slice(0, 30);
  const days = await Promise.all(ks.map(async k => ({ day: k, ...((await st.get("d/" + k, { type: "json" })) || empty()) })));
  return J({ active: await countActive(act, true), today: days[0], total: (await st.get("total", { type: "json" })) || empty(), days, now: new Date().toISOString() });
};

export const config = { path: "/api/stat" };
