// Lóri okosít – névtelen látogatásszámláló (azonosító, IP és személyes adat nélkül)
// POST /api/stat  {sid, v, nv, nw, nm, nf, t, c, ts, g:{1:n,...}}  (nv/nw/nm/nf: új készülék ma / ezen a héten / ebben a hónapban / először)  – jel a böngészőből (sid: lapbetöltésenként új, véletlen, sehol nem tároljuk tartósan)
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
const empty = () => ({ dev: 0, visits: 0, tasks: 0, ok: 0, tests: 0, g: {}, pv: {}, pd: {} });
const PLATS = ["pc", "android", "iphone", "tablet", "old"];   // számítógép, Android telefon, iPhone, tablet (Android/iPad)
// Budapesti idő szerinti óra, hónap és ISO-hét
const bp = (d = new Date()) => { const o = {}; for (const x of new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Budapest", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(d)) o[x.type] = x.value; return { y: +o.year, m: +o.month, d: +o.day, h: +o.hour % 24 }; };
const month = (d = new Date()) => { const t = bp(d); return t.y + "-" + String(t.m).padStart(2, "0"); };
const week = (d = new Date()) => { const t = bp(d), u = new Date(Date.UTC(t.y, t.m - 1, t.d)), wd = u.getUTCDay() || 7; u.setUTCDate(u.getUTCDate() + 4 - wd);
  const y0 = new Date(Date.UTC(u.getUTCFullYear(), 0, 1)); return u.getUTCFullYear() + "-W" + String(Math.ceil(((u - y0) / 86400000 + 1) / 7)).padStart(2, "0"); };

async function countActive(act, prune) {
  const now = Date.now(); let n = 0; const by = {};
  const { blobs } = await act.list();
  const vals = await Promise.all(blobs.map(b => act.get(b.key).then(v => [b.key, String(v || "")])));
  for (const [k, v] of vals) {
    const [ts, p] = v.split("|"), t = Number(ts) || 0;
    if (now - t < ACTIVE_MS) { n++; const q = PLATS.includes(p) ? p : "old"; by[q] = (by[q] || 0) + 1; }
    else if (prune && now - t > DROP_MS) act.delete(k).catch(() => {});
  }
  return { n, by };
}

async function bump(st, key, d, hour) {
  const cur = (await st.get(key, { type: "json" })) || empty();
  for (const f of ["dev", "visits", "tasks", "ok", "tests"]) cur[f] = (cur[f] || 0) + (d[f] || 0);
  cur.g = cur.g || {};
  for (const [g, n] of Object.entries(d.g || {})) cur.g[g] = (cur.g[g] || 0) + n;
  if (d.p) { cur.pv = cur.pv || {}; cur.pd = cur.pd || {}; cur.pv[d.p] = (cur.pv[d.p] || 0) + (d.visits || 0); cur.pd[d.p] = (cur.pd[d.p] || 0) + (d.dev || 0); }
  if (d.tp) { cur.tp = cur.tp || {}; for (const [k, [n, o]] of Object.entries(d.tp)) { const a = cur.tp[k] || (cur.tp[k] = [0, 0]); a[0] += n; a[1] += o; } }
  if (d.r && d.visits) { cur.pr = cur.pr || {}; cur.pr[d.r] = (cur.pr[d.r] || 0) + d.visits; }
  if (hour !== undefined) {                      // napi kulcsnál óránkénti bontás is
    cur.hv = cur.hv || Array(24).fill(0); cur.ht = cur.ht || Array(24).fill(0);
    cur.hv[hour] += d.visits || 0; cur.ht[hour] += d.tasks || 0;
  }
  await st.setJSON(key, cur);
}

export default async (req) => {
  const act = getStore({ name: "lori-active", consistency: "strong" });
  const st = getStore({ name: "lori-stat", consistency: "strong" });
  const url = new URL(req.url);

  if (req.method === "POST" && url.searchParams.has("key")) {   // admin: üzenősáv beállítása
    if (createHash("sha256").update(url.searchParams.get("key") || "").digest("hex") !== ADMIN_HASH) return J({ error: "Hibás kulcs" }, 403);
    let b = {}; try { b = JSON.parse(await req.text()); } catch { return J({ ok: false }, 400); }
    const cfg = getStore({ name: "lori-cfg", consistency: "strong" });
    if (String(b.reset || "").normalize("NFC").toUpperCase() === "NULLÁZ") {   // minden statisztika törlése (a hibajelzések és az üzenősáv megmarad)
      // Előbb az új „korszak” (epoch): a böngészők ebből tudják, hogy újra kell kezdeniük a számolást.
      const epoch = Date.now(); await cfg.set("epoch", String(epoch));
      // A statisztika kulcsait kis adagokban töröljük (egyszerre ezrével törölve a tároló visszadobta a kéréseket).
      const st = getStore({ name: "lori-stat", consistency: "strong" });
      const { blobs } = await st.list(); let del = 0, hiba = 0;
      for (let i = 0; i < blobs.length; i += 8) {
        const r = await Promise.allSettled(blobs.slice(i, i + 8).map(x => st.delete(x.key)));
        for (const x of r) x.status === "fulfilled" ? del++ : hiba++;
      }
      // A „most aktív” jelek maguktól elévülnek (2 perc), ezeket nem kell egyenként törölni.
      const left = (await st.list()).blobs.length;
      return J({ ok: left === 0, epoch, torolve: del, hiba, maradt: left }, left === 0 ? 200 : 500);
    }
    if (!b.banner || !String(b.banner.text || "").trim()) { await cfg.delete("banner"); return J({ ok: true, banner: null }); }
    const x = b.banner, bn = { id: Date.now(), text: String(x.text).trim().slice(0, 200), icon: String(x.icon || "📣").slice(0, 4),
      link: /^https?:\/\//.test(x.link || "") ? String(x.link).slice(0, 300) : "", linkText: String(x.linkText || "").slice(0, 40) };
    await cfg.setJSON("banner", bn); return J({ ok: true, banner: bn });
  }
  if (req.method === "POST") {
    if (/bot|crawl|spider|slurp|preview|facebookexternalhit|headless|lighthouse|inspectiontool/i.test(req.headers.get("user-agent") || "")) return J({ ok: true, skip: "bot" });
    let b = {};
    try { b = JSON.parse(await req.text()); } catch { return J({ ok: false }, 400); }
    const sid = String(b.sid || "").replace(/[^a-zA-Z0-9-]/g, "").slice(0, 40);
    if (sid.length < 8) return J({ ok: false }, 400);
    const plat = PLATS.includes(b.p) ? b.p : "old";   // régi (2.1 előtti) oldalverzió: nem küld eszköztípust
    await act.set(sid, Date.now() + "|" + plat);
    const g = {};
    for (const [k, v] of Object.entries(b.g || {})) if (/^[1-4]$/.test(k)) g[k] = num(v, 100);
    const tp = {}; let tn = 0;   // témánkénti [feladat, helyes] – legfeljebb 30 téma egy jelben
    for (const [k, v] of Object.entries(b.tp || {})) { if (tn >= 30 || !/^[a-z0-9]{2,24}$/.test(k) || !Array.isArray(v)) continue; const n = num(v[0], 100); if (!n) continue; tp[k] = [n, Math.min(n, num(v[1], 100))]; tn++; }
    const REFS = ["youtube", "facebook", "instagram", "tiktok", "kereso", "kozvetlen", "mas"];
    const d = { visits: num(b.v, 1), dev: num(b.nv, 1), tasks: num(b.t, 100), ok: num(b.c, 100), tests: num(b.ts, 10), g, p: plat, tp, r: REFS.includes(b.r) ? b.r : (b.v ? "kozvetlen" : "") };
    d.ok = Math.min(d.ok, d.tasks);
    if (d.visits || d.dev || d.tasks || d.tests) {
      const now = new Date();
      await bump(st, "d/" + day(now), d, bp(now).h);
      await bump(st, "w/" + week(now), { ...d, dev: num(b.nw, 1) });
      await bump(st, "m/" + month(now), { ...d, dev: num(b.nm, 1) });
      await bump(st, "total", { ...d, dev: num(b.nf, 1) });
    }
    return J({ ok: true });
  }

  const cfg = getStore({ name: "lori-cfg", consistency: "strong" });
  if (url.searchParams.get("pub")) return J({ active: (await countActive(act, Math.random() < 0.2)).n, banner: (await cfg.get("banner", { type: "json" })) || null, epoch: (await cfg.get("epoch")) || "" });

  const key = url.searchParams.get("key") || "";
  if (createHash("sha256").update(key).digest("hex") !== ADMIN_HASH) return J({ error: "Hibás kulcs" }, 403);
  const ks = [...new Set(Array.from({ length: 31 }, (_, i) => day(new Date(Date.now() - i * 86400000))))].slice(0, 30);
  const get = async k => (await st.get(k, { type: "json" })) || empty();
  const days = await Promise.all(ks.map(async k => ({ day: k, ...(await get("d/" + k)) })));
  const now = Date.now(), wk = [week(), week(new Date(now - 7 * 86400000))];
  const t = bp(), mk = [month()]; for (let i = 1; i < 12; i++) { const m = new Date(Date.UTC(t.y, t.m - 1 - i, 15)); mk.push(m.getUTCFullYear() + "-" + String(m.getUTCMonth() + 1).padStart(2, "0")); }
  const [w0, w1, months, total, active] = await Promise.all([get("w/" + wk[0]), get("w/" + wk[1]), Promise.all(mk.map(async k => ({ month: k, ...(await get("m/" + k)) }))), get("total"), countActive(act, true)]);
  // A heti/havi darabszámokat a napi adatokból adjuk össze (így a bevezetés előtti napok is számítanak); a különböző készülék a heti/havi kulcsból jön.
  const sumDays = (f, base) => { const r = { ...empty(), dev: base.dev || 0, pd: base.pd || {} }; for (const d of days) if (f(d.day)) { for (const k of ["visits", "tasks", "ok", "tests"]) r[k] += d[k] || 0; for (const [g, n] of Object.entries(d.g || {})) r.g[g] = (r.g[g] || 0) + n; for (const [q, n] of Object.entries(d.pv || {})) r.pv[q] = (r.pv[q] || 0) + n; r.pr = r.pr || {}; for (const [q, n] of Object.entries(d.pr || {})) r.pr[q] = (r.pr[q] || 0) + n; r.tp = r.tp || {}; for (const [k, [n, o]] of Object.entries(d.tp || {})) { const a = r.tp[k] || (r.tp[k] = [0, 0]); a[0] += n; a[1] += o; } } return r; };
  const wOf = k => week(new Date(k + "T12:00:00Z"));
  Object.assign(w0, sumDays(k => wOf(k) === wk[0], w0)); Object.assign(w1, sumDays(k => wOf(k) === wk[1], w1));
  Object.assign(months[0], sumDays(k => k.slice(0, 7) === mk[0], months[0]));
  const hv = Array(24).fill(0), ht = Array(24).fill(0);
  for (const d of days) for (let h = 0; h < 24; h++) { hv[h] += (d.hv || [])[h] || 0; ht[h] += (d.ht || [])[h] || 0; }
  const banner = (await cfg.get("banner", { type: "json" })) || null;
  return J({ banner, active: active.n, activeBy: active.by, today: days[0], thisWeek: { key: wk[0], ...w0 }, lastWeek: { key: wk[1], ...w1 }, thisMonth: months[0], lastMonth: months[1], months, total, days, hours: { visits: hv, tasks: ht }, now: new Date().toISOString() });
};

export const config = { path: "/api/stat" };
