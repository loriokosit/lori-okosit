// Lóri okosít – hibajelzések (⚑) tárolása az admin oldalnak
// POST /api/report            {ok, uzenet, reszletek, topic}   – a gyerek jelzése (név és személyes adat nélkül)
// GET  /api/report?key=...    – admin: a legutóbbi jelzések listája
// POST /api/report?key=...    {id, done:true|false} vagy {id, del:true}  – admin: megoldottnak jelöl / töröl
import { getStore } from "@netlify/blobs";
import { createHash } from "node:crypto";

const ADMIN_HASH = "fb9e2318e9e525567fa2b4da2dafa58669aeeb88f7081a9d04a11dbd82d899c5";
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const cut = (x, n) => String(x == null ? "" : x).slice(0, n);
const isAdmin = url => createHash("sha256").update(url.searchParams.get("key") || "").digest("hex") === ADMIN_HASH;

export default async (req) => {
  const st = getStore({ name: "lori-reports", consistency: "strong" });
  const url = new URL(req.url);
  let body = {};
  if (req.method === "POST") { try { body = JSON.parse(await req.text()); } catch { return J({ ok: false }, 400); } }

  if (req.method === "POST" && !url.searchParams.has("key")) {
    if (/bot|crawl|spider/i.test(req.headers.get("user-agent") || "")) return J({ ok: true });
    const r = { ts: Date.now(), ok: cut(body.ok, 60), uzenet: cut(body.uzenet, 500), reszletek: cut(body.reszletek, 3000),
      topic: /^[a-z0-9]{2,24}$/.test(body.topic || "") ? body.topic : "", done: false };
    if (!r.ok && !r.uzenet) return J({ ok: false }, 400);
    const id = String(r.ts).padStart(15, "0") + "-" + Math.random().toString(36).slice(2, 8);
    await st.setJSON("r/" + id, r);
    return J({ ok: true });
  }

  if (!isAdmin(url)) return J({ error: "Hibás kulcs" }, 403);

  if (req.method === "POST") {
    const id = String(body.id || "").replace(/[^0-9a-z-]/g, "");
    if (!id) return J({ ok: false }, 400);
    if (body.del) { await st.delete("r/" + id); return J({ ok: true }); }
    const r = await st.get("r/" + id, { type: "json" });
    if (!r) return J({ ok: false }, 404);
    r.done = !!body.done; await st.setJSON("r/" + id, r);
    return J({ ok: true });
  }

  const { blobs } = await st.list({ prefix: "r/" });
  const keys = blobs.map(b => b.key).sort().reverse().slice(0, 200);
  const list = (await Promise.all(keys.map(async k => ({ id: k.slice(2), ...((await st.get(k, { type: "json" })) || {}) })))).filter(x => x.ts);
  return J({ list, total: blobs.length });
};

export const config = { path: "/api/report" };
