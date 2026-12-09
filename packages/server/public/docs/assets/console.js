/**
 * The control-surface console: renders the endpoint strips and fires real test requests at the
 * server named in the Base URL field.
 *
 * One page per bus. A page declares which one it is with `<body data-bus="action">`; the index
 * declares none and lists them all. Everything else — the rail, the strips, the deep-link
 * redirect — is derived from window.BUSES (assets/buses.js), so a new endpoint appears on the
 * right page by being added to that list and nowhere else.
 */
(function () {
  "use strict";

  const BUSES = window.BUSES;
  let fieldSeq = 0; // ids that tie each form label to its control

  // --- Field types ---------------------------------------------------------
  // t: "path" | "text" | "textarea" | "select" | "json" (parsed before it is sent)
  const M = {
    read: "read", write: "write", mutate: "mutate", drop: "drop"
  };


  const $ = (s, r) => (r || document).querySelector(s);
  const el = (tag, cls, txt) => { const n = document.createElement(tag); if (cls) n.className = cls; if (txt != null) n.textContent = txt; return n; };
  const methodClass = (m) => m === "GET" ? M.read : m === "DELETE" ? M.drop : m === "PUT" || m === "PATCH" ? M.mutate : m === "SSE" ? M.read : m === "WS" ? M.mutate : M.write;

  const baseInput = $("#base");
  const savedBase = localStorage.getItem("api.base");
  baseInput.value = savedBase || window.location.origin;
  baseInput.addEventListener("change", () => localStorage.setItem("api.base", baseInput.value.trim()));

  const baseURL = () => baseInput.value.trim().replace(/\/+$/, "");

  // --- JSON syntax highlight ----------------------------------------------
  function highlight(obj) {
    const json = JSON.stringify(obj, null, 2);
    return json.replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/("(\\.|[^"\\])*")(\s*:)?|\b(true|false)\b|\bnull\b|-?\d+(\.\d+)?([eE][+-]?\d+)?/g,
        (mtch, str, _e, colon, bool) => {
          if (str) return colon ? '<span class="tok-key">' + str + '</span>' + colon : '<span class="tok-str">' + str + '</span>';
          if (bool) return '<span class="tok-bool">' + mtch + '</span>';
          if (mtch === "null") return '<span class="tok-null">null</span>';
          return '<span class="tok-num">' + mtch + '</span>';
        });
  }

  // --- Build request from an endpoint's inputs -----------------------------
  function buildBody(ep, strip) {
    if (ep.raw) {
      const raw = $(".raw-body", strip).value.trim();
      if (!raw) return { ok: false, err: "The request body is empty: write the JSON to send (its shape is above it)." };
      try { return { ok: true, body: JSON.parse(raw) }; }
      catch (e) { return { ok: false, err: "Body is not valid JSON: " + e.message }; }
    }
    if (!ep.body) return { ok: true, body: undefined };
    const out = {};
    for (const f of ep.body) {
      const node = $('[data-k="' + f.k + '"]', strip);
      let v = node.value;
      if (f.t === "select") {
        // "" is "(choose)" on a required select and "(omit)" otherwise; "(toggle)" means omit.
        if (v === "" && f.req) return { ok: false, err: "Choose a " + f.k };
        if (v === "" || v === "(toggle)") continue;
        // A select whose options spell JSON values (keepStream: true) sends the value, not a string.
        if (f.json) { out[f.k] = JSON.parse(v); continue; }
      }
      v = v.trim ? v.trim() : v;
      if (v === "") { if (f.req) return { ok: false, err: f.k + " is required" }; continue; }
      if (f.t === "json") {
        try { out[f.k] = JSON.parse(v); }
        catch (e) { return { ok: false, err: f.k + " is not valid JSON: " + e.message }; }
        continue;
      }
      out[f.k] = v;
    }
    // A field that only applies while another is blank (keepStream, once a key is named) is left out.
    for (const f of ep.body) if (f.dropIf && out[f.dropIf] !== undefined) delete out[f.k];
    return { ok: true, body: out };
  }

  function resolvePath(ep, strip) {
    let p = ep.path;
    if (ep.pathParams) {
      for (const pp of ep.pathParams) {
        const v = $('[data-p="' + pp.k + '"]', strip).value.trim();
        if (!v) return { ok: false, err: ":" + pp.k + " is required" };
        p = p.replace(":" + pp.k, encodeURIComponent(v));
      }
    }
    return { ok: true, path: p };
  }

  // --- Ask before a change -------------------------------------------------
  // One plain line under the Send button, Cancel focused: Enter or Escape on it sends nothing.
  // Resolves true only on "Send it".
  function askFirst(strip, changes) {
    const actions = $(".strip__actions", strip);
    const take = $(".take", strip);
    const old = $(".confirm", strip);
    if (old) old.remove();
    return new Promise((resolve) => {
      const box = el("div", "confirm");
      box.setAttribute("role", "group");
      box.setAttribute("aria-label", "Confirm the request");
      const text = el("p", "confirm__text", "This changes the live app: " + changes + ". Send it?");
      text.id = strip.id + "-confirm";
      box.setAttribute("aria-describedby", text.id);
      const cancel = el("button", "btn btn--outline btn--sm confirm__cancel", "Cancel"); cancel.type = "button";
      const send = el("button", "btn btn--primary btn--sm confirm__send", "Send it"); send.type = "button";
      box.appendChild(text);
      const row = el("div", "confirm__buttons");
      row.appendChild(cancel); row.appendChild(send);
      box.appendChild(row);
      actions.after(box);
      take.disabled = true;
      const done = (yes) => {
        box.remove();
        take.disabled = false;
        if (!yes) take.focus();
        resolve(yes);
      };
      cancel.addEventListener("click", () => done(false));
      send.addEventListener("click", () => done(true));
      box.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); done(false); } });
      cancel.focus();
    });
  }

  // --- Fire one request ----------------------------------------------------
  async function fire(ep, strip) {
    const mon = $(".monitor", strip);
    const take = $(".take", strip);
    const pr = resolvePath(ep, strip);
    if (!pr.ok) return showLocalError(mon, pr.err);
    const bb = buildBody(ep, strip);
    if (!bb.ok) return showLocalError(mon, bb.err);
    // `changes` may depend on what is sent (a function of the body: the key a write binds). Any
    // write whose body asks for public says so in words, so a test stream is never made public by
    // a press that did not say "public".
    const body = bb.body || {};
    const changes =
      typeof ep.changes === "function"
        ? ep.changes(body)
        : ep.changes && ep.changes + (body.privacyStatus === "public" ? ", and makes it public" : "");
    if (changes && !(await askFirst(strip, changes))) return;

    const path = pr.path;
    const method = ep.m === "SSE" ? "GET" : ep.m;
    const headers = {};
    if (bb.body !== undefined) headers["Content-Type"] = "application/json";

    take.disabled = true;
    const eta = $(".take__eta", strip); eta.textContent = "Sending…";
    const t0 = performance.now();
    try {
      const res = await fetch(baseURL() + path, {
        method, headers,
        body: bb.body !== undefined ? JSON.stringify(bb.body) : undefined,
      });
      const ms = Math.round(performance.now() - t0);
      const text = await res.text();
      let parsed; try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
      showResponse(mon, res.status, res.statusText, ms, parsed, path, method);
    } catch (e) {
      const ms = Math.round(performance.now() - t0);
      showResponse(mon, 0, "network error", ms, { error: String(e && e.message || e),
        hint: "Is the server reachable at " + baseURL() + "? A cross-origin base URL will be blocked by CORS." }, path, method);
    } finally {
      take.disabled = false; eta.textContent = "";
      refreshTally();
    }
  }

  function statusKind(code) { return code >= 200 && code < 300 ? "ok" : code >= 400 && code < 500 ? "warn" : "err"; }

  function showResponse(mon, code, statusText, ms, body, path, method) {
    mon.classList.add("is-live");
    const kind = code === 0 ? "err" : statusKind(code);
    const label = code === 0 ? "No response" : (code + " " + statusText).trim();
    mon.querySelector(".status").className = "status status--" + kind;
    mon.querySelector(".status").textContent = label;
    mon.querySelector(".meta").innerHTML =
      '<b>' + method + '</b> ' + path + ' &nbsp;·&nbsp; <b>' + ms + '</b> ms';
    mon.querySelector("pre").innerHTML = typeof body === "string" ? escapeHtml(body) : highlight(body);
  }
  function showLocalError(mon, msg) {
    mon.classList.add("is-live");
    mon.querySelector(".status").className = "status status--warn";
    mon.querySelector(".status").textContent = "Not sent";
    mon.querySelector(".meta").innerHTML = "Fix the request below";
    mon.querySelector("pre").innerHTML = escapeHtml(msg);
  }
  function escapeHtml(s) { return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;"); }

  // --- SSE connect/disconnect ---------------------------------------------
  function toggleSSE(ep, strip, btn) {
    const mon = $(".monitor", strip);
    if (strip._es) { strip._es.close(); strip._es = null; btn.textContent = "Connect"; btn.classList.add("take--read");
      const st = mon.querySelector(".status"); st.className = "status status--warn"; st.textContent = "Disconnected"; return; }
    const path = ep.path;
    const url = baseURL() + path;
    mon.classList.add("is-live");
    const frames = [];
    const st = mon.querySelector(".status"); st.className = "status status--ok"; st.textContent = "Connected";
    mon.querySelector(".meta").innerHTML = '<b>SSE</b> ' + path;
    mon.querySelector("pre").textContent = "Waiting for frames…";
    let es;
    try { es = new EventSource(url); } catch (e) { return showLocalError(mon, String(e)); }
    strip._es = es;
    btn.textContent = "Disconnect"; btn.classList.remove("take--read");
    es.addEventListener("state", (e) => {
      let d; try { d = JSON.parse(e.data); } catch { d = e.data; }
      frames.unshift(d); if (frames.length > 8) frames.pop();
      mon.querySelector(".meta").innerHTML = '<b>SSE</b> ' + path + ' &nbsp;·&nbsp; <b>' + frames.length + '</b> frame(s), newest first';
      mon.querySelector("pre").innerHTML = frames.map(highlight).join("\n\n");
    });
    es.addEventListener("error", () => {
      st.className = "status status--err"; st.textContent = "Stream error";
    });
  }

  // --- WebSocket connect/disconnect ---------------------------------------
  function toggleWS(ep, strip, btn) {
    const mon = $(".monitor", strip);
    const st = mon.querySelector(".status");
    if (strip._ws) { strip._ws.close(); strip._ws = null; btn.textContent = "Connect"; btn.classList.add("take--read");
      st.className = "status status--warn"; st.textContent = "Disconnected"; return; }
    const path = ep.path;
    const url = baseURL().replace(/^http/, "ws") + path;
    mon.classList.add("is-live");
    const frames = [];
    st.className = "status status--warn"; st.textContent = "Connecting…";
    mon.querySelector(".meta").innerHTML = '<b>WS</b> ' + path;
    mon.querySelector("pre").textContent = "Waiting for frames…";
    let ws;
    try { ws = new WebSocket(url); } catch (e) { return showLocalError(mon, String(e)); }
    strip._ws = ws;
    btn.textContent = "Disconnect"; btn.classList.remove("take--read");
    ws.addEventListener("open", () => { st.className = "status status--ok"; st.textContent = "Connected"; });
    ws.addEventListener("message", (e) => {
      let d; try { d = JSON.parse(e.data); } catch { d = e.data; }
      frames.unshift(d); if (frames.length > 8) frames.pop();
      mon.querySelector(".meta").innerHTML = '<b>WS</b> ' + path + ' &nbsp;·&nbsp; <b>' + frames.length + '</b> frame(s), newest first';
      mon.querySelector("pre").innerHTML = frames.map(highlight).join("\n\n");
    });
    ws.addEventListener("error", () => { st.className = "status status--err"; st.textContent = "Socket error"; });
    ws.addEventListener("close", () => {
      if (!strip._ws) return; // deliberate disconnect already handled
      strip._ws = null; btn.textContent = "Connect"; btn.classList.add("take--read");
      st.className = "status status--warn"; st.textContent = "Disconnected";
    });
  }

  // --- Deep links ----------------------------------------------------------
  // The console used to be one page, so every endpoint anchor (`/docs#post-api-action-preset`)
  // pointed at it. Those links — and the ones in the guide — must still land on the endpoint,
  // which now lives on its bus page. The owner is looked up in the data, never in a hand-kept map.
  function busOwning(anchor) {
    return BUSES.filter((b) => b.id === anchor || b.endpoints.some((ep) => slug(ep) === anchor))[0];
  }

  function followAnchor() {
    const anchor = location.hash.slice(1);
    if (!anchor) return;
    const here = document.getElementById(anchor);
    // An endpoint on this page: open it, so the link lands on its form rather than a closed strip.
    if (here) { if (here.openStrip) here.openStrip(); return; }
    const owner = busOwning(anchor);
    if (owner && owner.id !== pageBus) location.replace("./" + owner.id + ".html#" + anchor);
  }

  // --- Render --------------------------------------------------------------
  // `<body data-bus="action">` renders that bus alone; the index declares no bus and lists them.
  const pageBus = document.body.dataset.bus || null;
  const rail = $("#rail"), buses = $("#buses");

  followAnchor();
  window.addEventListener("hashchange", followAnchor);

  for (const bus of BUSES) {
    const isPage = bus.id === pageBus;

    // Rail group. A link to the bus's page, and under it endpoints: on a bus page its own (in-page
    // links); on the index, every bus's, each linking to its place on its bus page. Other buses
    // stay one link each on a bus page, so the rail is a full index without crowding the page.
    const rg = el("div", "side-group rail__grp");
    const list = el("ul", "side-list");
    const item = el("li");
    const heading = el("a", "side-link rail__bus", bus.name);
    heading.href = "./" + bus.id + ".html";
    if (isPage) { heading.classList.add("is-on"); heading.setAttribute("aria-current", "page"); }
    item.appendChild(heading);
    if (isPage || !pageBus) {
      const sub = el("ul", "side-sub");
      for (const ep of bus.endpoints) {
        const li = el("li");
        const a = el("a", "side-link rail__ep");
        a.href = (isPage ? "" : "./" + bus.id + ".html") + "#" + slug(ep);
        a.appendChild(el("span", "jack jack--sm jack--" + methodClass(ep.m), ep.m));
        a.appendChild(el("span", "rail__path", ep.path.replace("/api/", "").replace(/^dashboard\//, "…/")));
        li.appendChild(a);
        sub.appendChild(li);
      }
      item.appendChild(sub);
    }
    list.appendChild(item);
    rg.appendChild(list);
    rail.appendChild(rg);

    if (!isPage) continue;

    // Bus section — only the page's own bus gets rendered as testable strips.
    const sec = el("section", "bus"); sec.id = bus.id;
    const head = el("div", "bus__head card");
    const titles = el("div", "bus__titles");
    titles.appendChild(el("h2", "card__title", bus.name));
    // From the bus's own `auth` field: the dashboard buses sit behind the session guard (issue
    // 044); the Companion-facing ones take a device token where the deployment requires one, and
    // nothing on a desktop or LAN install without accounts.
    const guarded = bus.auth === "session";
    titles.appendChild(el(
      "span",
      "badge badge--outline bus__auth " + (guarded ? "is-token" : "is-open"),
      guarded ? "Sign-in or device token" : "Device token where required",
    ));
    head.appendChild(titles);
    const desc = el("p", "card__desc bus__desc"); desc.innerHTML = bus.desc; head.appendChild(desc);
    sec.appendChild(head);

    for (const ep of bus.endpoints) sec.appendChild(renderStrip(ep));
    buses.appendChild(sec);
  }

  // The index is a router: a card per bus, with its endpoint count, linking to its page.
  if (!pageBus) {
    buses.appendChild(el("p", "intro",
      "Every route Companion and the dashboard call, grouped by what they do. Open a group to read " +
      "an endpoint and send a real request to this server from the form under it."));
    const grid = el("div", "buscards");
    for (const bus of BUSES) {
      const card = el("a", "buscard card");
      card.href = "./" + bus.id + ".html";
      card.appendChild(el("h2", "card__title", bus.name));
      const d = el("p", "card__desc bus__desc"); d.innerHTML = bus.desc; card.appendChild(d);
      card.appendChild(el("span", "badge badge--secondary", bus.endpoints.length + " endpoints"));
      grid.appendChild(card);
    }
    buses.appendChild(grid);
  }

  function slug(ep) { return (ep.m + ep.path).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g,""); }

  function renderStrip(ep) {
    const mc = methodClass(ep.m);
    const strip = el("div", "strip strip--" + mc); strip.id = slug(ep);

    const h = el("h3", "strip__h");
    const head = el("button", "strip__head");
    head.type = "button";
    head.setAttribute("aria-expanded", "false");
    head.setAttribute("aria-controls", strip.id + "-body");
    head.appendChild(el("span", "jack jack--" + mc, ep.m));
    const path = el("span", "path");
    path.innerHTML = ep.path.replace(/:(\w+)/g, '<b>:$1</b>');
    head.appendChild(path);
    head.appendChild(el("span", "strip__spacer"));
    const costLabel = ep.cost === "live" ? "Costs quota" : ep.cost === "cached" ? "Cached · free" : "Local · free";
    head.appendChild(el("span", "badge cost cost--" + ep.cost, costLabel));
    const caret = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    caret.setAttribute("class", "i caret");
    caret.setAttribute("viewBox", "0 0 24 24");
    caret.setAttribute("aria-hidden", "true");
    caret.innerHTML = '<path d="m6 9 6 6 6-6"/>';
    head.appendChild(caret);
    const setOpen = (open) => {
      strip.classList.toggle("is-open", open);
      head.setAttribute("aria-expanded", String(open));
    };
    strip.openStrip = () => setOpen(true);
    head.addEventListener("click", () => setOpen(!strip.classList.contains("is-open")));
    h.appendChild(head);
    strip.appendChild(h);

    const body = el("div", "strip__body");
    body.id = strip.id + "-body";
    const desc = el("p", "strip__desc"); desc.innerHTML = ep.desc || ""; body.appendChild(desc);
    if (ep.resp) {
      body.appendChild(el("p", "strip__label", "Answers with"));
      body.appendChild(el("pre", "strip__resp", ep.resp));
    }

    // path params
    if (ep.pathParams || ep.body || ep.raw) {
      const params = el("div", "params");
      if (ep.pathParams) for (const pp of ep.pathParams) params.appendChild(paramField(pp, true));
      if (ep.body) for (const f of ep.body) params.appendChild(paramField(f, false));
      if (ep.raw) {
        const wrap = el("div", "param");
        const lab = el("div", "param__label");
        lab.appendChild(mkLabel("Request body", strip.id + "-raw"));
        lab.appendChild(el("span", "param__opt", "JSON"));
        wrap.appendChild(lab);
        // The shape is an example to read, not a value to send: the box starts empty.
        const hintId = strip.id + "-raw-hint";
        const hint = el("div", "param__hint"); hint.id = hintId;
        if (ep.raw.hint) hint.appendChild(el("span", null, ep.raw.hint + " "));
        if (ep.raw.shape) { hint.appendChild(el("span", null, "For example:")); hint.appendChild(el("pre", "param__shape", ep.raw.shape)); }
        wrap.appendChild(hint);
        const ta = el("textarea", "textarea raw-body"); ta.value = ""; ta.spellcheck = false;
        ta.id = strip.id + "-raw";
        ta.setAttribute("aria-describedby", hintId);
        wrap.appendChild(ta);
        params.appendChild(wrap);
      }
      body.appendChild(params);
    }

    // actions
    const actions = el("div", "strip__actions");
    const take = el("button", "btn btn--primary take" + (mc === "read" ? " take--read" : ""));
    take.type = "button";
    take.appendChild(document.createTextNode(ep.sse || ep.ws ? "Connect" : "Send request"));
    actions.appendChild(take);
    const eta = el("span", "take__eta"); eta.setAttribute("aria-live", "polite"); actions.appendChild(eta);
    body.appendChild(actions);

    // monitor
    const mon = el("div", "monitor");
    const bar = el("div", "monitor__bar");
    const statusLine = el("span", "status", "");
    statusLine.setAttribute("aria-live", "polite");
    bar.appendChild(statusLine);
    bar.appendChild(el("span", "meta", ""));
    mon.appendChild(bar);
    mon.appendChild(el("pre"));
    body.appendChild(mon);

    strip.appendChild(body);
    if (ep.open || location.hash === "#" + strip.id) setOpen(true);

    if (ep.sse) take.addEventListener("click", () => toggleSSE(ep, strip, take));
    else if (ep.ws) take.addEventListener("click", () => toggleWS(ep, strip, take));
    else take.addEventListener("click", () => fire(ep, strip));
    return strip;
  }


  function mkLabel(text, id) { const l = el("label"); l.textContent = text; if (id) l.htmlFor = id; return l; }
  function paramField(f, isPath) {
    const id = "f" + (++fieldSeq);
    const wrap = el("div", "param");
    const lab = el("div", "param__label");
    lab.appendChild(mkLabel(isPath ? ":" + f.k : f.k, id));
    lab.appendChild(el("span", f.req ? "param__req" : "param__opt", f.req ? "Required" : "Optional"));
    wrap.appendChild(lab);
    if (f.hint) { const hint = el("span", "param__hint", f.hint); hint.id = id + "-hint"; wrap.appendChild(hint); }
    let input;
    if (!isPath && f.t === "select") {
      input = el("select", "select");
      // A required select starts on "(choose)", so its first option is never sent by default.
      const opts = f.req && f.opts[0] !== "" ? [""].concat(f.opts) : f.opts;
      // `labels` names an option in words when its value alone would not say what it does.
      const named = (o) => (f.labels && f.labels[o] != null ? f.labels[o] : o === "" ? (f.req ? "(choose)" : "(omit)") : o);
      for (const o of opts) { const opt = el("option", null, named(o)); opt.value = o; input.appendChild(opt); }
    } else if (!isPath && f.t === "textarea") {
      input = el("textarea", "textarea"); input.spellcheck = false; input.dir = "auto";
    } else {
      input = el("input", "input"); input.spellcheck = false; input.autocomplete = "off";
      if (f.t !== "json") input.dir = "auto";
    }
    input.id = id;
    if (f.hint) input.setAttribute("aria-describedby", id + "-hint");
    if (isPath) input.setAttribute("data-p", f.k); else input.setAttribute("data-k", f.k);
    wrap.appendChild(input);
    return wrap;
  }

  // --- Live tally ----------------------------------------------------------
  function setLamp(id, state, value) {
    const lamp = $("#" + id);
    const wide = lamp.classList.contains("lamp--wide");
    lamp.className = "lamp" + (wide ? " lamp--wide" : "") + (state ? " is-" + state : "");
    if (value != null) $("#v-" + id.replace("lamp-","")).textContent = value;
  }
  // The bar's on-air badge, as the dashboard's: LIVE in the live red, IDLE otherwise.
  // Written only on a change: it is a live region, and the poll runs every 5 s.
  let tallyShown = "";
  function setTally(kind, word) {
    const t = $("#tally");
    if (!t || tallyShown === kind + "|" + word) return;
    tallyShown = kind + "|" + word;
    t.className = "badge " + (kind === "live" ? "badge--live" : "badge--muted");
    $("#tally-word").textContent = word;
  }
  const HEALTH = { ok: "Healthy", degraded: "Degraded", offline: "Offline", auth_error: "Auth error" };
  const fmt = (n) => Number(n).toLocaleString("en-US");

  async function refreshTally() {
    try {
      const res = await fetch(baseURL() + "/api/dashboard/state");
      if (!res.ok) throw new Error(String(res.status));
      const s = await res.json();
      const live = s.status && s.status.isLive;
      setLamp("lamp-air", live ? "on" : "off", live ? "LIVE" : "Idle");
      $("#v-air").classList.toggle("is-live", !!live);
      setTally(live ? "live" : "idle", live ? "LIVE" : "IDLE");
      const h = s.health;
      setLamp("lamp-health", h === "ok" ? "ok" : h === "auth_error" ? "err" : "warn", HEALTH[h] || h || "Unknown");
      setLamp("lamp-busy", s.busy ? "busy" : "off", s.busy ? "Processing" : "Ready");
      const title = s.status && s.status.title;
      setLamp("lamp-title", title ? "ok" : "off", title || (s.status && s.status.noTarget ? "No broadcast" : "—"));
      if (s.quota) {
        const pct = s.quota.limit ? Math.round((s.quota.used / s.quota.limit) * 100) : 0;
        setLamp("lamp-quota", pct >= 90 ? "err" : pct >= 75 ? "warn" : "ok",
          fmt(s.quota.used) + " / " + fmt(s.quota.limit));
      }
    } catch (e) {
      const signIn = e && e.message === "401";
      setLamp("lamp-health", signIn ? "warn" : "err", signIn ? "Sign in on the dashboard to read" : "No contact");
      setLamp("lamp-air", "off", "—");
      $("#v-air").classList.remove("is-live");
      setTally("idle", signIn ? "Not signed in" : "No contact");
    }
  }

  // The bar's Status button shows or hides the Status panel below the wide layout.
  const statusToggle = $("[data-status-toggle]");
  if (statusToggle) {
    statusToggle.addEventListener("click", () => {
      const open = document.documentElement.dataset.status !== "open";
      if (open) document.documentElement.dataset.status = "open";
      else delete document.documentElement.dataset.status;
      statusToggle.setAttribute("aria-expanded", String(open));
      if (open) $("#status-title").scrollIntoView({ block: "nearest" });
    });
  }

  $("#ping").addEventListener("click", refreshTally);
  baseInput.addEventListener("change", refreshTally);
  refreshTally();
  setInterval(refreshTally, 5000);
})();