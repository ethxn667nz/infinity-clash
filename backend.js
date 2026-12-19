/* Infinity Clash — backend Supabase.
   Reproduit l'API window.claude.use(...) de la version claude.ai (db, user, assets, downloads),
   pour que le code du jeu tourne sans changement sur le site Vercel. */
(function () {
  "use strict";
  const C = window.IC_CONFIG || {};
  const ok = !!(C.url && C.anon && window.supabase && window.supabase.createClient);
  const sb = ok ? window.supabase.createClient(C.url, C.anon, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "pkce" },
    realtime: { params: { eventsPerSecond: 20 } },
  }) : null;
  window.IC_SB = sb;

  let session = null;
  const ready = sb ? sb.auth.getSession().then(r => { session = r.data && r.data.session; return session; }).catch(() => null) : Promise.resolve(null);
  let initDone = false; ready.then(() => { initDone = true; });
  if (sb) sb.auth.onAuthStateChange((ev, s) => {
    const was = session && session.user && session.user.id, now = s && s.user && s.user.id;
    session = s;
    if (!initDone) return;
    if ((ev === "SIGNED_OUT" && was) || (ev === "SIGNED_IN" && now && was !== now)) setTimeout(() => location.reload(), 50);
  });
  const uid = () => session && session.user ? session.user.id : null;

  // ---------- erreurs au format du jeu ----------
  function E(e) {
    const m = (e && (e.message || e.error_description)) || String(e);
    const x = new Error(m);
    x.code = /row-level security|permission|not allowed|42501/i.test(m + " " + (e && e.code)) ? "permission_denied" : (e && e.code) || "error";
    return x;
  }

  // ---------- base de données ----------
  const colOf = p => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
  const idOf = p => p.slice(p.lastIndexOf("/") + 1);
  const snapDoc = (path, row) => ({ id: idOf(path), exists: !!row, data: () => (row ? row.data : undefined), ref: docRef(path) });
  let chN = 0;
  function live(filter, pull) {
    if (!sb) return () => {};
    const ch = sb.channel("ic" + (++chN) + "_" + Date.now().toString(36))
      .on("postgres_changes", { event: "*", schema: "public", table: "docs", filter }, () => pull())
      .subscribe();
    return () => { try { sb.removeChannel(ch); } catch (e) {} };
  }
  function docRef(path) {
    path = String(path).replace(/^\/+|\/+$/g, "");
    const ref = {
      id: idOf(path), path,
      async get() {
        const { data, error } = await sb.from("docs").select("data").eq("path", path).maybeSingle();
        if (error) throw E(error);
        return snapDoc(path, data);
      },
      async set(v) {
        if (!uid()) throw Object.assign(new Error("Connecte-toi d'abord."), { code: "not_signed_in" });
        const { error } = await sb.from("docs").upsert({ path, col: colOf(path), data: v == null ? {} : v, updated_at: new Date().toISOString() });
        if (error) throw E(error);
      },
      async update(patch) {
        if (!uid()) throw Object.assign(new Error("Connecte-toi d'abord."), { code: "not_signed_in" });
        const { error } = await sb.rpc("doc_update", { p_path: path, p_patch: patch || {} });
        if (error) throw E(error);
      },
      async delete() {
        const { error } = await sb.from("docs").delete().eq("path", path);
        if (error) throw E(error);
      },
      onSnapshot(cb, ecb) {
        let on = true, t = null;
        const pull = () => { clearTimeout(t); t = setTimeout(() => ref.get().then(s => on && cb(s)).catch(e => ecb && ecb(e)), 30); };
        pull();
        const off = live("path=eq." + path, pull);
        return () => { on = false; off(); };
      },
    };
    return ref;
  }
  function colRef(col, lim) {
    col = String(col).replace(/^\/+|\/+$/g, "");
    const ref = {
      path: col,
      doc: id => docRef(col + "/" + id),
      limit: n => colRef(col, n),
      async get() {
        const all = []; const max = lim || 5000; let from = 0;
        while (all.length < max) {
          const to = Math.min(from + 999, max - 1);
          const { data, error } = await sb.from("docs").select("path,data").eq("col", col).order("path").range(from, to);
          if (error) throw E(error);
          all.push(...data); if (data.length < to - from + 1) break; from = to + 1;
        }
        const docs = all.map(r => snapDoc(r.path, r));
        return { docs, size: docs.length, empty: !docs.length, forEach: f => docs.forEach(f) };
      },
      onSnapshot(cb, ecb) {
        let on = true, t = null;
        const pull = () => { clearTimeout(t); t = setTimeout(() => ref.get().then(q => on && cb(q)).catch(e => ecb && ecb(e)), 120); };
        pull();
        const off = live("col=eq." + col, pull);
        return () => { on = false; off(); };
      },
    };
    return ref;
  }
  const db = { doc: docRef, collection: colRef };

  // ---------- joueur ----------
  let adminP = null;
  const isAdmin = () => adminP || (adminP = (uid() ? sb.rpc("is_admin").then(r => !!r.data).catch(() => false) : Promise.resolve(false)));
  function meta() { const u = session && session.user; const m = (u && u.user_metadata) || {}; return { id: uid(), name: m.full_name || m.name || m.user_name || m.custom_claims && m.custom_claims.global_name || (u && u.email ? u.email.split("@")[0] : ""), avatar: m.avatar_url || m.picture || "", provider: u && u.app_metadata && u.app_metadata.provider }; }
  const user = {
    async id() { await ready; return uid(); },
    async isOwner() { await ready; return isAdmin(); },
    async canEdit() { await ready; return isAdmin(); },
    async can() { await ready; return !!uid(); },
    async me() { await ready; return meta(); },
    async profiles(ids) { const o = {}; (ids || []).forEach(i => { o[i] = { id: i, name: "" }; }); const m = meta(); if (m.id && o[m.id]) o[m.id] = m; return o; },
  };

  // ---------- illustrations ----------
  const rid = () => Array.from(crypto.getRandomValues(new Uint8Array(16))).map(b => b.toString(16).padStart(2, "0")).join("");
  const assets = {
    async upload(blob, name) {
      const id = name || rid();
      const { error } = await sb.storage.from("art").upload(id, blob, { contentType: blob.type || "application/octet-stream", upsert: !!name, cacheControl: "31536000" });
      if (error) throw E(error);
      return { id, url: "/_blob/" + id, sizeBytes: blob.size, contentType: blob.type };
    },
    async list() {
      const out = []; let off = 0;
      for (;;) {
        const { data, error } = await sb.storage.from("art").list("", { limit: 1000, offset: off });
        if (error) throw E(error);
        data.filter(f => f.id).forEach(f => out.push({ id: f.name, url: "/_blob/" + f.name, contentType: f.metadata && f.metadata.mimetype, sizeBytes: f.metadata && f.metadata.size }));
        if (data.length < 1000) break; off += 1000;
      }
      return { assets: out, usage: { files: out.length } };
    },
    async delete(id) { const { error } = await sb.storage.from("art").remove([id]); if (error) throw E(error); },
  };

  // ---------- téléchargements ----------
  const downloads = {
    async save({ filename, data }) {
      const blob = data instanceof Blob ? data : new Blob([typeof data === "string" ? data : JSON.stringify(data)], { type: "application/octet-stream" });
      const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = filename || "fichier";
      document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
    },
  };

  // ---------- point d'entrée attendu par le jeu ----------
  window.claude = {
    async use(name) {
      if (!sb) return null;
      await ready;
      if (name === "db") return db;
      if (name === "user") return uid() ? user : null;
      if (name === "assets") return uid() && (await isAdmin()) ? assets : null;
      if (name === "downloads") return downloads;
      return null;
    },
  };

  // ---------- connexion ----------
  async function login(provider) {
    if (!sb) return;
    const redirectTo = location.origin + location.pathname;
    const { error } = await sb.auth.signInWithOAuth({ provider, options: { redirectTo, scopes: provider === "discord" ? "identify email" : undefined } });
    if (error) alertBox("Connexion impossible : " + error.message);
  }
  async function logout() { if (sb) await sb.auth.signOut(); }
  function alertBox(t) { const d = document.createElement("div"); d.className = "ic-toast"; d.textContent = t; document.body.appendChild(d); setTimeout(() => d.remove(), 4000); }

  const ICON = {
    discord: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M20.3 4.4A19.8 19.8 0 0 0 15.4 3l-.6 1.3a18.3 18.3 0 0 0-5.6 0L8.6 3a19.7 19.7 0 0 0-4.9 1.4C.6 9 -.3 13.6.1 18.1a19.9 19.9 0 0 0 6 3l1.3-2.1c-.7-.3-1.4-.6-2-1l.5-.4a14.2 14.2 0 0 0 12.2 0l.5.4c-.6.4-1.3.7-2 1l1.3 2.1a19.8 19.8 0 0 0 6-3c.5-5.2-.8-9.7-3.6-13.7zM8.5 15.4c-1.2 0-2.2-1.1-2.2-2.4s1-2.4 2.2-2.4 2.2 1.1 2.2 2.4-1 2.4-2.2 2.4zm7 0c-1.2 0-2.2-1.1-2.2-2.4s1-2.4 2.2-2.4 2.2 1.1 2.2 2.4-1 2.4-2.2 2.4z"/></svg>',
    google: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5a5.5 5.5 0 0 1-2.4 3.6v3h3.9c2.2-2.1 3.5-5.1 3.5-8.7z"/><path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.1 0-5.8-2.1-6.7-5H1.3v3.1A12 12 0 0 0 12 24z"/><path fill="#FBBC05" d="M5.3 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.3a12 12 0 0 0 0 10.8z"/><path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.3 6.6l4 3.1c.9-2.8 3.6-4.9 6.7-4.9z"/></svg>',
  };
  function loginModal() {
    let m = document.getElementById("ic-login"); if (m) m.remove();
    m = document.createElement("div"); m.id = "ic-login"; m.className = "ic-modal";
    m.innerHTML = `<div class="ic-card" role="dialog" aria-label="Connexion"><button class="ic-x" aria-label="Fermer">×</button>
      <div class="ic-logo">∞</div><h3>Connexion</h3><p>Pour jouer en ligne, apparaître au classement et retrouver ta progression sur tous tes appareils.</p>
      <button class="ic-btn discord" data-p="discord">${ICON.discord}<span>Continuer avec Discord</span></button>
      <button class="ic-btn google" data-p="google">${ICON.google}<span>Continuer avec Google</span></button>
      <small>Contre le bot, pas besoin de compte. Tu peux aussi garder ta progression actuelle avec ton code joueur (Profil).</small><small class="ic-lg"><a href="/confidentialite" target="_blank" rel="noopener">Confidentialité</a> · <a href="/mentions-legales" target="_blank" rel="noopener">Mentions légales</a></small></div>`;
    document.body.appendChild(m);
    m.querySelector(".ic-x").onclick = () => m.remove();
    m.onclick = e => { if (e.target === m) m.remove(); };
    m.querySelectorAll("[data-p]").forEach(b => b.onclick = () => { b.disabled = true; login(b.dataset.p); });
  }
  function accountChip() {
    let c = document.getElementById("ic-acc");
    if (!c) { c = document.createElement("div"); c.id = "ic-acc"; document.body.appendChild(c); }
    const m = meta();
    if (!m.id) { c.innerHTML = `<button class="ic-chip" id="ic-in">Se connecter</button>`; c.querySelector("#ic-in").onclick = loginModal; return; }
    c.innerHTML = `<button class="ic-chip on" id="ic-me">${m.avatar ? `<img src="${m.avatar}" alt="">` : "<i>∞</i>"}<span></span></button>`;
    c.querySelector("span").textContent = m.name || "Mon compte";
    c.querySelector("#ic-me").onclick = () => {
      let menu = document.getElementById("ic-menu"); if (menu) { menu.remove(); return; }
      menu = document.createElement("div"); menu.id = "ic-menu";
      menu.innerHTML = `<div class="ic-mt"></div><small></small><button id="ic-copy">Copier mon identifiant</button><button id="ic-out">Se déconnecter</button>`;
      menu.querySelector(".ic-mt").textContent = m.name || "Mon compte";
      menu.querySelector("small").textContent = "Connecté avec " + (m.provider === "google" ? "Google" : m.provider === "discord" ? "Discord" : m.provider || "");
      c.appendChild(menu);
      menu.querySelector("#ic-out").onclick = logout;
      menu.querySelector("#ic-copy").onclick = e => { try { navigator.clipboard.writeText(m.id); e.target.textContent = "✓ Copié"; } catch (x) { prompt("Ton identifiant", m.id); } };
    };
  }
  window.nxLogin = loginModal;
  window.nxLogout = logout;
  window.IC_BACKEND = { ready, uid, isAdmin, meta, login, logout, sb };

  // Images : servies par Vercel (fichiers à la racine) ; si absente, repli sur Supabase via /_sb/
  document.addEventListener("error", (e) => {
    const el = e.target;
    if (el && el.tagName === "IMG" && el.src && el.src.indexOf("/_blob/") >= 0 && !el.dataset.sbfb) {
      el.dataset.sbfb = "1"; el.src = el.src.replace("/_blob/", "/_sb/");
    }
  }, true);
  window.IC_MM = {
    async find(rp, name) { await ready; const r = await sb.rpc("mm_find", { p_rp: rp | 0, p_name: name || "" }); if (r.error) throw r.error; return r.data; },
    async leave() { try { await ready; await sb.rpc("mm_leave"); } catch (e) {} },
  };
  ready.then(() => { if (document.body) accountChip(); else addEventListener("DOMContentLoaded", accountChip); });

  // ---------- import de l'export claude.ai (admin, une seule fois) ----------
  window.IC_importMigration = async function (file, msg) {
    msg = msg || (() => {});
    if (!uid() || !(await isAdmin())) return msg("Réservé à l'admin connecté.");
    if (!window.JSZip) await new Promise((ok, ko) => { const s = document.createElement("script"); s.src = "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js"; s.onload = ok; s.onerror = ko; document.head.appendChild(s); });
    const z = await JSZip.loadAsync(file);
    const arts = Object.keys(z.files).filter(n => n.startsWith("art/") && !z.files[n].dir);
    let done = 0, fail = 0;
    for (const n of arts) {
      const id = n.slice(4).replace(/\.(webp|bin)$/, ""); const isImg = n.endsWith(".webp");
      try { const b = await z.file(n).async("blob"); await assets.upload(new Blob([b], { type: isImg ? "image/webp" : "text/plain" }), id); done++; }
      catch (e) { if (/exists|duplicate/i.test(e.message)) done++; else fail++; }
      msg(`Images : ${done + fail}/${arts.length}${fail ? ` (${fail} en erreur)` : ""}`);
    }
    const dj = z.file("data.json"); let nd = 0;
    if (dj) {
      const data = JSON.parse(await dj.async("string"));
      for (const c of ["types", "overrides", "custom", "art"]) for (const [id, v] of (data[c] || [])) { try { await docRef(c + "/" + id).set(v); nd++; } catch (e) {} msg(`Données : ${nd}`); }
    }
    msg(`Terminé : ${done} images, ${nd} documents importés${fail ? `, ${fail} images en erreur` : ""}.`);
  };
})();
