

(function () {
  "use strict";
  const cfg = window.ZOZDLE_SUPABASE || {};
  const ok = !!(cfg.url && cfg.anonKey && /^https?:\/\//.test(cfg.url) && window.supabase);
  const $ = (s) => document.querySelector(s);

  const O = (window.ZOZDLE_ONLINE = { enabled: ok, user: null, guest: null, guestsAllowed: false, profile: null, seasons: [] });

  O.seasonName = (n) => {
    if (!n) return "Season 0";
    let r = "";
    for (const [v, s] of [[10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]]) while (n >= v) { r += s; n -= v; }
    return "Season " + r;
  };

  if (!ok) {
    document.addEventListener("DOMContentLoaded", () =>
      ["#btn-account", "#btn-compete"].forEach((s) => { const b = $(s); if (b) b.classList.add("hidden"); }));
    return;
  }

  const sb = window.supabase.createClient(cfg.url, cfg.anonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  });


  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const isDefaultName = (n) => /^player\d+$/i.test(n || "");
  const gtoast = (m, bad) => (window.ZOZDLE_GAME && window.ZOZDLE_GAME.toast ? window.ZOZDLE_GAME.toast(m, bad) : null);
  function toast(m, bad) {
    const modal = document.querySelector(".backdrop.open .modal");
    if (!modal) return gtoast(m, bad);
    let box = modal.querySelector(".modal-msg");
    if (!box) {
      box = document.createElement("div");
      box.className = "modal-msg";
      const head = modal.querySelector(".modal-head");
      modal.insertBefore(box, head ? head.nextElementSibling : modal.firstChild);
    }
    box.className = "modal-msg " + (bad ? "bad" : "ok");
    box.textContent = m;
    clearTimeout(box._t);
    box._t = setTimeout(() => { box.className = "modal-msg"; box.textContent = ""; }, 3200);
  }
  const openModal = (sel) => {
    document.querySelectorAll(".backdrop.open").forEach((b) => b.classList.remove("open"));
    const m = $(sel);
    const msg = m.querySelector(".modal-msg");
    if (msg) { msg.className = "modal-msg"; msg.textContent = ""; }
    m.classList.add("open");
  };
  const closeModals = () => document.querySelectorAll(".backdrop.open").forEach((b) => b.classList.remove("open"));
  const localDate = () => { const d = new Date(), p = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };

  const SEASONS_KEY = "zozdle-seasons-v1";
  try { O.seasons = JSON.parse(localStorage.getItem(SEASONS_KEY)) || []; } catch {}
  O.seasonsReady = (async () => {
    try {
      const { data, error } = await sb.rpc("list_seasons");
      if (error || !Array.isArray(data)) return;
      O.seasons = data;
      localStorage.setItem(SEASONS_KEY, JSON.stringify(data));
    } catch {}
  })();
  O.playerProfile = async (name) => {
    const { data, error } = await sb.rpc("player_profile", { p_username: name });
    if (error) throw error;
    if (!data || data.error) throw new Error("Player not found");
    return data;
  };

  async function loadProfile() {
    O.me = null;
    if (!O.user) { O.profile = null; O.dist = null; return; }
    const [{ data: prof, error }, { data: plays }] = await Promise.all([
      sb.from("profiles").select("username,current_streak,max_streak,total_wins,total_played").eq("id", O.user.id).single(),
      sb.from("plays").select("solved,tries"),
    ]);
    if (error) console.warn("Zozdle: profile load failed —", error.message);
    O.profile = prof || null;
    // Streaks restart each season. Without the seasons tables, the all-time streak stays.
    if (prof) try {
      const me = await O.playerProfile(prof.username);
      O.me = me;
      prof.current_streak = me.current ? me.current.streak : 0;
    } catch {}
    const dist = {};
    for (const p of plays || []) if (p.solved && p.tries != null) dist[p.tries] = (dist[p.tries] || 0) + 1;
    O.dist = dist;
  }
  O.refreshProfile = async () => { await loadProfile(); updateTopbar(); };

  function updateTopbar() {
    const b = $("#btn-account");
    if (b) b.classList.toggle("on", !!O.user);
  }

  let lastUid;
  function onAuth() {
    updateTopbar();
    const uid = O.user ? O.user.id : null;
    if (uid !== lastUid) {
      const first = lastUid === undefined;
      lastUid = uid;
      const g = window.ZOZDLE_GAME;
      if (g && g.isDaily && g.isDaily()) g.reloadDaily();
      if (!first && O.user && O.profile && isDefaultName(O.profile.username)) openAccount();
      else if (O.user) O.seasonsReady.then(maybeRecap);
    }
  }

  // Guests are on if anonymous sign-ins are switched on in Supabase.
  const GUESTS_KEY = "zozdle-guests", TICKET_KEY = "zozdle-guest-ticket";
  O.guestsAllowed = localStorage.getItem(GUESTS_KEY) === "1";
  const guestsReady = (async () => {
    try {
      const r = await fetch(cfg.url + "/auth/v1/settings", { headers: { apikey: cfg.anonKey } });
      if (!r.ok) return;
      O.guestsAllowed = !!(await r.json()).external.anonymous_users;
      localStorage.setItem(GUESTS_KEY, O.guestsAllowed ? "1" : "0");
    } catch {}
  })();

  // The first guess makes the guest account. Returns what went wrong, if anything.
  async function ensureSession() {
    if (O.user || O.guest) return null;
    const { data, error } = await sb.auth.signInAnonymously();
    if (error) return error.status === 429 ? "busy" : "network";
    O.guest = data.user;
    return null;
  }
  async function keepGuest() {
    if (!O.guest) return;
    try {
      const { data } = await sb.rpc("guest_ticket");
      if (data) localStorage.setItem(TICKET_KEY, data);
    } catch {}
  }
  async function claimGuest() {
    const ticket = localStorage.getItem(TICKET_KEY);
    if (!O.user || !ticket) return;
    try {
      const { error } = await sb.rpc("claim_guest", { p_ticket: ticket });
      if (!error) localStorage.removeItem(TICKET_KEY);
    } catch {}
  }

  O.ready = new Promise((resolve) => {
    let done = false;
    sb.auth.onAuthStateChange((_e, session) => {
      const u = session ? session.user : null;
      O.user = u && !u.is_anonymous ? u : null;
      O.guest = u && u.is_anonymous ? u : null;
      setTimeout(async () => {
        await claimGuest();
        if (!O.user && !O.guest) await guestsReady;
        await loadProfile();
        onAuth();
        if (!done) { done = true; resolve(); }
      }, 0);
    });
  });

  O.dailyStatus = async () => { const { data, error } = await sb.rpc("daily_status", { p_date: localDate() }); if (error) throw error; return data; };
  O.submitGuess = async (g, date) => { const problem = await ensureSession(); if (problem) return { error: problem }; const { data, error } = await sb.rpc("submit_guess", { p_guess: g, p_date: date || localDate() }); return error ? { error: "network" } : data; };


  const VAPID = (window.ZOZDLE_PUSH && window.ZOZDLE_PUSH.vapidPublic) || "";
  O.pushSupported = !!VAPID && !VAPID.includes("YOUR-") && "Notification" in window && "serviceWorker" in navigator && "PushManager" in window;
  const tzGuess = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } };

  function urlB64ToUint8(base64) {
    const pad = "=".repeat((4 - (base64.length % 4)) % 4);
    const b64 = (base64 + pad).replace(/-/g, "+").replace(/_/g, "/");
    const raw = atob(b64); const arr = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
    return arr;
  }

  async function ensureSubscribed() {
    let perm = Notification.permission;
    if (perm !== "granted") perm = await Notification.requestPermission();
    if (perm !== "granted") return false;
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8(VAPID) });
    const j = sub.toJSON();
    await sb.from("push_subscriptions").upsert(
      { user_id: O.user.id, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, tz: tzGuess(), updated_at: new Date().toISOString() },
      { onConflict: "endpoint" }
    );
    return true;
  }

  O.loadNotifyPrefs = async () => {
    if (!O.user) return { notify_new: false, notify_before: false };
    const { data } = await sb.from("notify_prefs").select("notify_new,notify_before").eq("user_id", O.user.id).maybeSingle();
    return data || { notify_new: false, notify_before: false };
  };

  O.enablePush = async () => {
    if (!O.user) return false;
    try { return await ensureSubscribed(); } catch { return false; }
  };

  O.setNotifyPref = async (patch) => {
    if (!O.user) return { error: "auth" };
    const { error } = await sb.from("notify_prefs").upsert(
      { user_id: O.user.id, tz: tzGuess(), updated_at: new Date().toISOString(), ...patch },
      { onConflict: "user_id" }
    );
    return error ? { error: "network" } : { ok: true };
  };
  O.myPlays = async () => { const { data, error } = await sb.from("plays").select("puzzle_date,solved,finished,tries"); if (error) throw error; return data || []; };
  O.archiveStatus = async (date) => { const { data, error } = await sb.rpc("archive_status", { p_date: date }); if (error) throw error; return data; };
  O.submitArchiveGuess = async (g, date) => { const problem = await ensureSession(); if (problem) return { error: problem }; const { data, error } = await sb.rpc("submit_archive_guess", { p_guess: g, p_date: date }); return error ? { error: "network" } : data; };


  // Destructive buttons need a second tap within four seconds.
  function tapTwice(btn, again, run) {
    const label = btn.textContent;
    let timer, armed = false;
    const reset = () => { armed = false; btn.textContent = label; btn.classList.remove("armed"); };
    btn.onclick = async () => {
      clearTimeout(timer);
      if (!armed) { armed = true; btn.textContent = again; btn.classList.add("armed"); timer = setTimeout(reset, 4000); return; }
      btn.disabled = true;
      await run();
      btn.disabled = false; reset();
    };
  }

  let pendingEmail = "";

  O.signIn = (email) => sb.auth.signInWithOtp({ email });
  O.verify = (email, token) => sb.auth.verifyOtp({ email, token, type: "email" });
  O.signOut = () => sb.auth.signOut();


  O.setUsername = async (n) => { const { data, error } = await sb.rpc("set_username", { p_username: n }); if (error) throw error; if (!data.error) await loadProfile(); return data; };
  O.myLeagues = async () => { const { data, error } = await sb.rpc("my_leagues"); if (error) throw error; return data || []; };
  O.createLeague = async (n) => { const { data, error } = await sb.rpc("create_league", { p_name: n }); if (error) throw error; return data; };
  O.joinLeague = async (c) => { const { data, error } = await sb.rpc("join_league", { p_code: c }); if (error) throw error; return data; };
  O.globalBoard = async () => { const { data, error } = await sb.rpc("global_board", { p_limit: 1000 }); if (error) throw error; return data || []; };
  O.leagueBoard = async (id) => { const { data, error } = await sb.rpc("league_board", { p_league: id }); if (error) throw error; return data || []; };
  O.leagueGrids = async (id, d) => { const { data, error } = await sb.rpc("league_day_grids", { p_league: id, p_date: d }); if (error) throw error; return data || []; };
  const call = async (fn, args) => { const { data, error } = await sb.rpc(fn, args); return error ? { error: "network" } : data || {}; };
  O.leaveLeague = (id) => call("leave_league", { p_league: id });
  O.removeMember = (id, name) => call("remove_member", { p_league: id, p_username: name });
  O.deleteLeague = (id) => call("delete_league", { p_league: id });
  O.deleteAccount = () => call("delete_account");
  O.openCompete = () => openCompete();
  O.openAccount = () => openAccount();



  function openAccount() {
    const body = $("#account-body");
    if (!O.user) {
      body.innerHTML = `
        ${O.guest ? `<p>You're playing as a guest. Sign up to <strong>keep your streak</strong> and join the leaderboards.</p>` : ""}
        <p>No passwords — enter your email and we'll send a <strong>6-digit code</strong>.</p>
        <input class="field" id="auth-email" type="email" inputmode="email" placeholder="you@email.com" autocomplete="email" />
        <div class="btn-row"><button class="btn btn-primary" id="auth-send">Send code</button></div>
        <div id="auth-step2" class="hidden">
          <p style="margin-top:12px">Enter the 6-digit code from the email:</p>
          <input class="field code-input" id="auth-code" inputmode="numeric" maxlength="6" placeholder="000000" autocomplete="one-time-code" />
          <div class="btn-row"><button class="btn btn-ghost" id="auth-verify">Sign in</button></div>
        </div>
        <div class="account-links"><a href="privacy.html">Privacy</a></div>`;
      $("#auth-send").onclick = async () => {
        const email = $("#auth-email").value.trim();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return toast("Enter a valid email", true);
        const btn = $("#auth-send"); btn.disabled = true;
        const { error } = await O.signIn(email); btn.disabled = false;
        if (error) return toast(error.message || "Couldn't send link", true);
        pendingEmail = email; $("#auth-step2").classList.remove("hidden"); $("#auth-code").focus(); toast("Code sent ✦ — check your email");
      };
      $("#auth-verify").onclick = async () => {
        const token = $("#auth-code").value.trim();
        if (token.length < 6) return toast("Enter the 6-digit code", true);
        const btn = $("#auth-verify"); btn.disabled = true;
        await keepGuest();
        const { error } = await O.verify(pendingEmail, token); btn.disabled = false;
        if (error) return toast("Invalid or expired code", true);
        closeModals(); toast("Signed in ✦");
      };
    } else {
      const p = O.profile || {};
      body.innerHTML = `
        <p>Signed in as <strong>${esc(O.user.email)}</strong></p>
        <label class="field-label" for="uname">Display name — shown on leaderboards</label>
        <input class="field" id="uname" maxlength="16" value="${esc(p.username || "")}" />
        <div class="btn-row"><button class="btn btn-primary" id="uname-save">Save name</button></div>
        <div class="kv-list" style="margin-top:16px">
          <div class="kv"><span>Current streak</span><span class="v"><svg class="ic flame" aria-hidden="true"><use href="#i-flame"/></svg>${p.current_streak || 0}</span></div>
          <div class="kv"><span>All-time max streak</span><span class="v">${p.max_streak || 0}</span></div>
          <div class="kv"><span>All-time wins</span><span class="v">${p.total_wins || 0}</span></div>
        </div>
        <div id="my-seasons"></div>
        <div class="btn-row" style="margin-top:14px"><button class="btn btn-ghost" id="signout">Sign out</button></div>
        <div class="account-links"><a href="privacy.html">Privacy</a><button id="del-open">Delete account</button></div>
        <div id="del-panel" class="hidden">
          <p>This permanently deletes your account, games, points and badges. It <strong>can't be undone</strong>. Leagues you own pass to another member.</p>
          <label class="field-label" for="del-confirm">Type DELETE to confirm</label>
          <input class="field" id="del-confirm" autocomplete="off" autocapitalize="characters" />
          <div class="btn-row"><button class="btn btn-danger" id="del-go" disabled>Delete my account</button></div>
        </div>`;
      $("#del-open").onclick = () => { $("#del-panel").classList.remove("hidden"); $("#del-confirm").focus(); };
      $("#del-confirm").oninput = (e) => { $("#del-go").disabled = e.target.value.trim().toUpperCase() !== "DELETE"; };
      $("#del-go").onclick = async () => {
        $("#del-go").disabled = true;
        const r = await O.deleteAccount();
        if (!r.ok) { $("#del-go").disabled = false; return toast("Couldn't delete your account", true); }
        await sb.auth.signOut({ scope: "local" });
        closeModals(); toast("Account deleted");
      };
      const mine = $("#my-seasons");
      if (p.username) O.playerProfile(p.username).then((pl) => {
        mine.innerHTML = badgeRow(pl) + (pl.seasons.length
          ? `<p class="sec">Season history</p>` + pl.seasons.map((s) => seasonCard(O.seasonName(s.number), s, s.name)).join("") : "");
      }).catch(() => {});
      $("#uname-save").onclick = async () => {
        const n = $("#uname").value.trim();
        const r = await O.setUsername(n).catch(() => ({ error: "network" }));
        if (r.error) return toast({ format: "3–16 letters, numbers or _", taken: "That name's taken", auth: "Sign in first" }[r.error] || "Couldn't save", true);
        updateTopbar(); toast("Saved ✦");
      };
      $("#signout").onclick = async () => { await O.signOut(); closeModals(); toast("Signed out"); };
    }
    openModal("#m-account");
  }

  function openCompete() {
    if (!O.user) { toast("Sign in to compete", true); return openAccount(); }
    openModal("#m-compete");
    showTab("global");
  }
  function showTab(tab) {
    $("#tab-global").setAttribute("aria-pressed", String(tab === "global"));
    $("#tab-leagues").setAttribute("aria-pressed", String(tab === "leagues"));
    tab === "global" ? renderGlobal() : renderLeagues();
  }

  const loading = `<div class="loading">Loading…</div>`;
  const ORD = { 1: "1st", 2: "2nd", 3: "3rd" };
  function badgesHTML(list) {
    return `<div class="badges">` + list.map((b) => {
      const trophy = `<svg class="ic" aria-hidden="true"><use href="#i-trophy"/></svg>`;
      const spark = `<svg class="ic" aria-hidden="true"><use href="#i-spark"/></svg>`;
      const [cls, icon, title] = b.kind === "place" ? ["p" + b.place, trophy, ORD[b.place] + " place"]
        : b.kind === "league" ? ["league", `<span class="initials">${esc(b.initials)}</span>`, b.league ? esc(b.league) + " winner" : "League winner"]
        : ["founder", spark, "Founder"];
      return `<span class="badge ${cls}"><span class="medal">${icon}</span><span><b>${title}</b>${O.seasonName(b.season)}</span></span>`;
    }).join("") + `</div>`;
  }
  const badgeRow = (pl) => (pl.badges || []).length ? `<p class="sec">Badges</p>` + badgesHTML(pl.badges) : "";
  function seasonCard(title, s, note, isNow) {
    return `<div class="season-card">
      <div class="season-head"><b>${esc(title)}</b>${note ? `<span>${esc(note)}</span>` : ""}</div>` +
      (s ? `<div class="stats-grid">
        <div class="stat"><div class="num">${s.points}</div><div class="lbl">Points</div></div>
        <div class="stat"><div class="num">#${s.place}</div><div class="lbl">Rank</div></div>
        <div class="stat"><div class="num">${isNow ? s.streak : s.max_streak}</div><div class="lbl">${isNow ? "Streak" : "Max streak"}</div></div>
        <div class="stat"><div class="num">${s.wins}<small>/${s.played}</small></div><div class="lbl">Wins</div></div>
      </div>` : `<p class="season-none">No games yet</p>`) + `</div>`;
  }

  async function renderPlayer(username, back) {
    const body = $("#compete-body");
    body.innerHTML = `
      <button class="link-back" id="pl-back">← Leaderboard</button>
      <h3 class="detail-title">${esc(username)}</h3>
      <div id="pl-body">${loading}</div>`;
    $("#pl-back").onclick = back;
    const el = $("#pl-body");
    try {
      const pl = await O.playerProfile(username);
      el.innerHTML = (badgeRow(pl) || `<p class="sec">Badges</p><p class="season-none">None yet</p>`) +
        `<p class="sec">Seasons</p>` +
        seasonCard("This season", pl.current, O.seasonName(pl.season), true) +
        (pl.season > 0 ? seasonCard("Last season", pl.last, O.seasonName(pl.season - 1)) : "") +
        (pl.best ? seasonCard("Best season", pl.best, O.seasonName(pl.best.number)) : "");
    } catch { el.innerHTML = `<p class="empty">Couldn't load this player.</p>`; }
  }
  // Badges go by points, so that is the default view.
  const SORT_KEY = "zozdle-board-sort";
  const SORTS = { points: ["points", "max_streak", "wins", "streak"], streak: ["streak", "points", "max_streak", "wins"] };
  function showBoardRows(el, rows, back) {
    const draw = (by) => {
      const keys = SORTS[by];
      const sorted = rows.slice().sort((a, b) => {
        for (const k of keys) { const d = (b[k] || 0) - (a[k] || 0); if (d) return d; }
        return 0;
      });
      el.innerHTML = seasonNote() + `<div class="seg" role="group" aria-label="Rank by">` + ["points", "streak"].map((k) =>
        `<button class="seg-btn${k === by ? " on" : ""}" data-sort="${k}" aria-pressed="${k === by}">${k === "points" ? "Points" : "Streak"}</button>`).join("") + `</div>` +
        lbTable(sorted.slice(0, 100));
      el.querySelectorAll("[data-sort]").forEach((b) => (b.onclick = () => { localStorage.setItem(SORT_KEY, b.dataset.sort); draw(b.dataset.sort); }));
      el.querySelectorAll("[data-player]").forEach((b) => (b.onclick = () => renderPlayer(b.dataset.player, back)));
    };
    draw(localStorage.getItem(SORT_KEY) === "streak" ? "streak" : "points");
  }

  const daysTo = (iso) => Math.round((Date.parse(iso) - Date.parse(localDate())) / 864e5);
  function seasonEnd() {
    const today = localDate();
    const next = O.seasons.find((s) => s.starts_on > today);
    if (!next) return null;
    const now = O.seasonName(next.number - 1), d = daysTo(next.starts_on);
    return { days: d, text: d === 1 ? `Last day of ${now}` : `${now} ends in ${d} days` };
  }
  const seasonNote = () => { const e = seasonEnd(); return e ? `<p class="season-ends">${e.text}</p>` : ""; };
  function showSeasonChip() {
    const el = $("#season-chip"), e = seasonEnd();
    if (!el) return;
    el.classList.toggle("hidden", !(e && e.days <= 7));
    if (e) el.textContent = e.text;
  }

  // Last season's result, once a day for the first seven days of a new season.
  const RECAP_KEY = "zozdle-recap-seen";
  function maybeRecap() {
    const pl = O.me, today = localDate();
    if (!pl || !pl.last || !pl.last.played) return;
    const season = O.seasons.filter((s) => s.starts_on <= today).pop();
    if (!season || season.number !== pl.season || -daysTo(season.starts_on) > 6) return;
    const seen = O.user.id + " " + today;
    if (localStorage.getItem(RECAP_KEY) === seen || $(".backdrop.open")) return;
    localStorage.setItem(RECAP_KEY, seen);

    const s = pl.last, was = O.seasonName(s.number), won = pl.badges.filter((b) => b.season === s.number);
    $("#recap-title").textContent = was + " results";
    $("#recap-body").innerHTML =
      `<p>${O.seasonName(pl.season)} is here, so points and streaks start again from zero. Here's how you did, <strong>${esc(pl.username)}</strong>.</p>` +
      seasonCard("Your season", s, s.final ? "Final" : "Ranks are final tomorrow") +
      (won.length ? `<p class="sec">You earned</p>` + badgesHTML(won) : "") +
      `<div class="btn-row"><button class="btn btn-primary" id="recap-share"><svg class="ic"><use href="#i-share"/></svg> Share</button></div>`;
    $("#recap-share").onclick = () => window.ZOZDLE_GAME.share(
      `Zozdle ${was}\n#${s.place} with ${s.points} points\n${s.wins}/${s.played} wins, best streak ${s.max_streak}\nhttps://zozdle.vercel.app`);
    openModal("#m-recap");
  }

  function lbTable(rows) {
    return `<div class="lb">` + rows.map((r, i) =>
      `<button class="lb-row${O.profile && r.username === O.profile.username ? " me" : ""}" data-player="${esc(r.username)}">
         <span class="lb-rank">${i + 1}</span>
         <span class="lb-name">${esc(r.username)}</span>
         <span class="lb-streak"><svg class="ic flame" aria-hidden="true"><use href="#i-flame"/></svg>${r.streak}</span>
         <span class="lb-pts"><svg class="ic spark" aria-hidden="true"><use href="#i-spark"/></svg>${r.points != null ? r.points : 0}</span>
       </button>`).join("") + `</div>`;
  }

  async function renderGlobal() {
    const body = $("#compete-body"); body.innerHTML = loading;
    try {
      const rows = await O.globalBoard();
      if (rows.length) showBoardRows(body, rows, renderGlobal);
      else body.innerHTML = `<p class="empty">No players yet — be the first to start a streak!</p>`;
    } catch (e) { body.innerHTML = `<p class="empty">Couldn't load the leaderboard.<br><small>${esc(e && e.message || e)}</small></p>`; }
  }

  async function renderLeagues() {
    const body = $("#compete-body");
    body.innerHTML = `
      <div class="league-actions">
        <input class="field" id="lg-name" maxlength="40" placeholder="New league name" />
        <button class="btn btn-primary" id="lg-create">Create</button>
      </div>
      <div class="league-actions">
        <input class="field" id="lg-code" maxlength="6" placeholder="Invite code" style="text-transform:uppercase" />
        <button class="btn btn-ghost" id="lg-join">Join</button>
      </div>
      <div id="lg-list" class="lg-list">${loading}</div>`;
    $("#lg-create").onclick = async () => {
      const n = $("#lg-name").value.trim(); if (!n) return toast("Name your league", true);
      try { const r = await O.createLeague(n); toast("Created — code " + r.code); renderLeagues(); }
      catch { toast("Couldn't create league", true); }
    };
    $("#lg-join").onclick = async () => {
      const c = $("#lg-code").value.trim(); if (!c) return toast("Enter an invite code", true);
      const r = await O.joinLeague(c).catch(() => ({ error: "network" }));
      if (r.error) return toast(r.error === "not_found" ? "No league with that code" : "Couldn't join", true);
      toast("Joined " + (r.name || "league")); renderLeagues();
    };
    try {
      const leagues = await O.myLeagues();
      const list = $("#lg-list");
      list.innerHTML = leagues.length ? leagues.map((l) =>
        `<button class="league-item" data-id="${l.id}" data-name="${esc(l.name)}" data-owner="${l.owner ? 1 : ""}">
           <span class="li-name">${esc(l.name)}</span>
           <span class="li-meta">${l.members} player${l.members === 1 ? "" : "s"} · <b>${esc(l.code)}</b></span>
         </button>`).join("")
        : `<p class="empty">No leagues yet. Create one and share the code with friends.</p>`;
      list.querySelectorAll(".league-item").forEach((b) =>
        b.onclick = () => renderLeagueDetail(b.dataset.id, b.dataset.name, !!b.dataset.owner));
    } catch (e) { $("#lg-list").innerHTML = `<p class="empty">Couldn't load your leagues.<br><small>${esc(e && e.message || e)}</small></p>`; }
  }

  function gridCard(r) {
    const cls = { G: "g", Y: "y", X: "x" };
    const rows = (r.patterns || []).map((p, i) => {
      const word = (r.guesses && r.guesses[i]) || "";
      return `<div class="mini-row">` +
        p.split("").map((c, j) => `<span class="mini-cell ${cls[c] || "x"}">${esc((word[j] || "").toUpperCase())}</span>`).join("") +
        `</div>`;
    }).join("");
    return `<div class="grid-card${O.profile && r.username === O.profile.username ? " me" : ""}">
        <div class="grid-head"><span>${esc(r.username)}</span><span class="grid-res">${r.solved ? r.tries + "/6" : "X/6"}</span></div>
        <div class="mini-grid">${rows}</div>
      </div>`;
  }

  async function renderLeagueDetail(id, name, owner) {
    const body = $("#compete-body");
    body.innerHTML = `
      <button class="link-back" id="lg-back">← Leagues</button>
      <h3 class="detail-title">${esc(name)}</h3>
      <div class="seg"><button class="seg-btn on" id="d-board">Standings</button><button class="seg-btn" id="d-grids">Grids</button><button class="seg-btn" id="d-manage">Manage</button></div>
      <div id="detail-body">${loading}</div>`;
    $("#lg-back").onclick = () => renderLeagues();
    const bBtn = $("#d-board"), gBtn = $("#d-grids"), mBtn = $("#d-manage"), db = $("#detail-body");
    const pick = (btn) => [bBtn, gBtn, mBtn].forEach((b) => b.classList.toggle("on", b === btn));
    const showBoard = async () => {
      pick(bBtn); db.innerHTML = loading;
      try { const rows = await O.leagueBoard(id); if (rows.length) showBoardRows(db, rows, () => renderLeagueDetail(id, name, owner)); else db.innerHTML = `<p class="empty">No members yet.</p>`; }
      catch (e) { db.innerHTML = `<p class="empty">Couldn't load standings.<br><small>${esc(e && e.message || e)}</small></p>`; }
    };
    const showGrids = async () => {
      pick(gBtn); db.innerHTML = loading;
      try {
        const rows = await O.leagueGrids(id, localDate());
        db.innerHTML = rows.length ? rows.map(gridCard).join("")
          : `<p class="empty">🔒 Finish today's Zozdle to reveal everyone's grids.</p>`;
      } catch (e) { db.innerHTML = `<p class="empty">Couldn't load grids.<br><small>${esc(e && e.message || e)}</small></p>`; }
    };
    const showManage = async () => {
      pick(mBtn); db.innerHTML = loading;
      let others = [];
      if (owner) try { others = (await O.leagueBoard(id)).map((r) => r.username).filter((u) => !O.profile || u !== O.profile.username); } catch {}
      if (!mBtn.classList.contains("on")) return;
      db.innerHTML =
        others.map((u) => `<div class="member"><span class="lb-name">${esc(u)}</span><button class="mini-btn" data-remove="${esc(u)}">Remove</button></div>`).join("") +
        (others.length ? `<p>Removing someone changes the invite code.</p>` : "") +
        `<div class="btn-row"><button class="btn btn-ghost" id="d-leave">Leave league</button>` +
        (owner ? `<button class="btn btn-danger" id="d-delete">Delete league</button>` : "") + `</div>`;
      db.querySelectorAll("[data-remove]").forEach((b) => tapTwice(b, "Tap again", async () => {
        const r = await O.removeMember(id, b.dataset.remove);
        if (!r.code) return toast("Couldn't remove them", true);
        await showManage(); toast(`Removed. New invite code: ${r.code}`);
      }));
      const out = (msg) => { renderLeagues(); toast(msg); };
      tapTwice($("#d-leave"), "Tap again to leave", async () => (await O.leaveLeague(id)).ok ? out("You left " + name) : toast("Couldn't leave", true));
      if (owner) tapTwice($("#d-delete"), "Tap again to delete for everyone", async () => (await O.deleteLeague(id)).ok ? out("League deleted") : toast("Couldn't delete it", true));
    };
    mBtn.onclick = showManage;
    bBtn.onclick = showBoard; gBtn.onclick = showGrids;
    showBoard();
  }


  function wire() {
    const a = $("#btn-account"); if (a) a.onclick = openAccount;
    const c = $("#btn-compete"); if (c) c.onclick = openCompete;
    const tg = $("#tab-global"); if (tg) tg.onclick = () => showTab("global");
    const tl = $("#tab-leagues"); if (tl) tl.onclick = () => showTab("leagues");
    updateTopbar();
    showSeasonChip();
    O.seasonsReady.then(showSeasonChip);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wire);
  else wire();
})();
