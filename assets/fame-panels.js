/* fame-panels.js — panneaux partagés des 4 portails Fame Software (v1.0).
 *
 * COPIE CANONIQUE : ~/workspace/fame-qa/fame-panels.js
 * Déployée telle quelle dans assets/ de chaque portail :
 *   thefamecorporation, r3rproduction, famesoftware, stevefame.
 * Les 4 copies doivent rester IDENTIQUES — toute correction se fait ici,
 * puis se recopie dans les 4 dépôts.
 *
 * 1. Panneau OMEGA AI (#omega-ai) : question -> POST /api/omega/ask sur le
 *    serveur PRINCIPAL uniquement (un POST ne bascule jamais sur le secours,
 *    comme dans fame-core.js). En cas d'erreur (quota gratuit épuisé -> 502,
 *    serveur injoignable, délai dépassé) : « OMEGA AI momentanément
 *    indisponible » — AUCUNE réponse n'est jamais inventée.
 * 2. Panneau Multi-connecteurs (#connecteurs) : état en direct du serveur
 *    (GET /api/health, /api/omega/capabilities, /api/apps/status) avec repli
 *    principal -> secours (les GET peuvent basculer). Vérifié quand la
 *    section devient visible, puis toutes les 60 s tant qu'elle est visible,
 *    ou sur clic du bouton « Vérifier ». Aucun appel au chargement de la page.
 * 3. Groupe « Écosystème » : liens statiques dans le HTML, rien ici.
 *
 * Aucune donnée simulée, aucun faux statut : tout état affiché vient du
 * serveur ou est marqué indisponible.
 */
(function () {
  "use strict";

  var SERVER = "https://fame-server.thastevefame.workers.dev";
  var BACKUP = "https://fame-server-backup.thastevefame.workers.dev";
  var TIMEOUT_MS = 8000;

  function lang() { return document.documentElement.lang === "en" ? "en" : "fr"; }
  function t(fr, en) { return lang() === "en" ? en : fr; }
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function nowTime() {
    try { return new Date().toLocaleTimeString(lang() === "en" ? "en-CA" : "fr-CA"); }
    catch (e) { return new Date().toISOString().slice(11, 19); }
  }

  function timedFetch(url, opts) {
    opts = opts || {};
    var ctrl = null, timer = null;
    try {
      if (typeof AbortController !== "undefined") {
        ctrl = new AbortController();
        timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, TIMEOUT_MS);
      }
    } catch (e) { ctrl = null; }
    var o = { signal: ctrl ? ctrl.signal : undefined, method: opts.method || "GET" };
    if (opts.body != null) o.body = opts.body;
    if (opts.headers) o.headers = opts.headers;
    return fetch(url, o).then(function (r) {
      if (timer) clearTimeout(timer);
      var ct = "";
      try { ct = r.headers.get("content-type") || ""; } catch (e) {}
      if (ct.indexOf("application/json") === -1) {
        return { ok: false, status: r.status, data: null, notJson: true };
      }
      return r.json().catch(function () { return null; }).then(function (d) {
        return { ok: r.ok, status: r.status, data: d, notJson: false };
      });
    }).catch(function (e) {
      if (timer) clearTimeout(timer);
      return { ok: false, status: 0, data: null, networkError: true };
    });
  }

  /* GET JSON avec repli principal -> secours. Renvoie {data, server} ou null. */
  function fetchServerJSON(path) {
    return timedFetch(SERVER + path).then(function (r) {
      if (r.ok && r.data) return { data: r.data, server: "principal" };
      return timedFetch(BACKUP + path).then(function (r2) {
        if (r2.ok && r2.data) return { data: r2.data, server: "secours" };
        return null;
      });
    });
  }

  /* Extrait la réponse texte d'une réponse /api/omega/ask (même logique que
     pickAnswer dans omega-console.js). */
  function pickAnswer(e) {
    if (!e) return null;
    if (typeof e === "string") return { text: e, sources: [] };
    var fields = ["answer", "text", "response", "reply", "content", "output", "result", "message"];
    for (var i = 0; i < fields.length; i++) {
      var v = e[fields[i]];
      if (typeof v === "string" && v.trim()) {
        var s = e.sources || e.citations || e.links || [];
        return { text: v, sources: Array.isArray(s) ? s : [] };
      }
      if (v && typeof v === "object") {
        var inner = pickAnswer(v);
        if (inner) return inner;
      }
    }
    if (e.data) return pickAnswer(e.data);
    return null;
  }
  function isInvalidFormat(d) {
    return !!(d && typeof d.error === "string" && d.error.indexOf("invalid_") === 0);
  }

  /* ---------------- 1. Panneau OMEGA AI ---------------- */
  var form = $("fp-ask-form"), qInput = $("fp-ask-q"), qBtn = $("fp-ask-btn"), qOut = $("fp-ask-out");
  if (form && qInput && qBtn && qOut) {
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var q = qInput.value.replace(/^\s+|\s+$/g, "");
      if (!q) return;
      qBtn.disabled = true; qInput.disabled = true;
      qOut.innerHTML = "<p><i>" + esc(t("OMEGA AI réfléchit…", "OMEGA AI is thinking…")) + "</i></p>";
      var shapes = [{ prompt: q }, { messages: [{ role: "user", content: q }] }];
      var lastStatus = 0, lastError = "";
      function tryShape(i) {
        if (i >= shapes.length) {
          var msg = t("OMEGA AI momentanément indisponible", "OMEGA AI momentarily unavailable");
          if (lastError) msg += " — " + lastError;
          else if (lastStatus) msg += " (HTTP " + lastStatus + ")";
          msg += ". " + t("Réessaie plus tard.", "Please try again later.");
          qOut.innerHTML = "<p><b>" + esc(msg) + "</b></p>";
          qBtn.disabled = false; qInput.disabled = false;
          return;
        }
        timedFetch(SERVER + "/api/omega/ask", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(shapes[i])
        }).then(function (r) {
          if (r.networkError) { /* réseau coupé : inutile d'essayer l'autre forme */
            lastStatus = 0; lastError = t("serveur injoignable", "server unreachable");
            return tryShape(shapes.length);
          }
          lastStatus = r.status;
          if (r.data && typeof r.data.error === "string" && r.data.error) lastError = r.data.error;
          if (r.ok && !isInvalidFormat(r.data)) {
            var a = pickAnswer(r.data);
            if (a) {
              var html = "<p>" + esc(a.text).replace(/\n/g, "<br>") + "</p>";
              if (a.sources.length) {
                html += "<p><small>" + esc(t("Sources : ", "Sources: ")) + a.sources.map(function (s) {
                  var url = typeof s === "string" ? s : (s && (s.url || s.href)) || "";
                  var label = (s && typeof s === "object" && (s.label || s.title)) || url;
                  if (!url || url.indexOf("http") !== 0) return esc(label || "");
                  return '<a href="' + esc(url) + '" target="_blank" rel="noopener">' + esc(label) + "</a>";
                }).join(" · ") + "</small></p>";
              }
              qOut.innerHTML = html;
              qBtn.disabled = false; qInput.disabled = false;
              return;
            }
          }
          tryShape(i + 1); /* autre forme de requête */
        });
      }
      tryShape(0);
    });
  }

  /* ---------------- 2. Panneau Multi-connecteurs ---------------- */
  var grid = $("fp-mc-grid"), meta = $("fp-mc-meta"), refreshBtn = $("fp-mc-refresh"), section = $("connecteurs");
  var mcTimer = null, mcCheckedOnce = false;

  function badge(text, kind) {
    var bg = "#374151";
    if (kind === "ok") bg = "#15803d";
    else if (kind === "bad") bg = "#b91c1c";
    else if (kind === "warn") bg = "#92400e";
    return '<span style="display:inline-block;padding:2px 10px;border-radius:999px;background:' + bg +
      ';color:#fff;font-size:.85em;font-weight:700;white-space:nowrap">' + esc(text) + "</span>";
  }
  function row(name, badgeHtml, detail) {
    return '<div style="display:flex;flex-wrap:wrap;gap:6px 12px;align-items:baseline;padding:8px 0;border-bottom:1px solid rgba(128,128,128,.35)">' +
      "<span style=\"font-weight:700\">" + esc(name) + "</span>" + badgeHtml +
      (detail ? '<span style="opacity:.85">' + esc(detail) + "</span>" : "") + "</div>";
  }

  function checkConnectors() {
    if (!grid) return;
    grid.innerHTML = "<p><i>" + esc(t("Vérification de l'état…", "Checking status…")) + "</i></p>";
    Promise.all([
      fetchServerJSON("/api/health"),
      fetchServerJSON("/api/omega/capabilities"),
      fetchServerJSON("/api/apps/status")
    ]).then(function (r) {
      var health = r[0], caps = r[1], apps = r[2];
      var html = "";
      var usedServer = (health && health.server) || (caps && caps.server) || (apps && apps.server) || null;
      if (health) {
        var h = health.data || {};
        var ver = h.version ? " · v" + h.version : "";
        html += row(t("Serveur Cloudflare (principal)", "Cloudflare server (primary)"),
          badge(t("En ligne", "Online"), "ok"),
          (h.status || "ok") + ver + (h.paypal_configured === false ? " · PayPal : " + t("non configuré sur le secours", "not configured on backup") : ""));
      } else {
        html += row(t("Serveur Cloudflare", "Cloudflare server"),
          badge(t("Injoignable", "Unreachable"), "bad"),
          t("Ni le principal ni le secours n'ont répondu.", "Neither primary nor backup answered."));
      }
      if (caps) {
        var c = caps.data.capabilities || caps.data;
        var names = c && typeof c === "object" ? Object.keys(c) : [];
        var live = names.filter(function (n) { return c[n] === "live" || (c[n] && c[n].status === "live"); }).length;
        html += row(t("Capacités OMEGA AI", "OMEGA AI capabilities"),
          badge(names.length ? (live + " / " + names.length + " " + t("en direct", "live")) : t("Indisponible", "Unavailable"),
            names.length ? (live === names.length ? "ok" : "warn") : "bad"),
          names.length ? names.join(" · ") : t("Aucune capacité lue.", "No capability read."));
      } else {
        html += row(t("Capacités OMEGA AI", "OMEGA AI capabilities"),
          badge(t("Indisponible", "Unavailable"), "bad"),
          t("Non lues sur le serveur.", "Not read from the server."));
      }
      if (apps) {
        var a = apps.data || {};
        var list = Array.isArray(a.apps) ? a.apps : (Array.isArray(a.applications) ? a.applications : null);
        if (list) {
          list.forEach(function (app) {
            var name = app.name || app.id || "?";
            var online = app.online === true || app.status === "online" || app.status === "ok";
            var ms = app.ms != null ? app.ms : (app.response_ms != null ? app.response_ms : (app.responseMs != null ? app.responseMs : null));
            html += row(name, badge(online ? t("En ligne", "Online") : t("Hors ligne", "Offline"), online ? "ok" : "bad"),
              (ms != null ? ms + " ms" : "") + (app.error ? " · " + app.error : ""));
          });
        } else if (a.online_count != null || a.total != null) {
          html += row(t("Applications", "Applications"),
            badge((a.online_count != null ? a.online_count : "?") + " / " + (a.total != null ? a.total : "6") + " " + t("en ligne", "online"),
              a.online_count === a.total ? "ok" : "warn"),
            t("Détail par application non renvoyé par le serveur.", "Per-app detail not returned by the server."));
        } else {
          html += row(t("Applications", "Applications"), badge(t("Indisponible", "Unavailable"), "bad"),
            t("État non renvoyé par le serveur.", "Status not returned by the server."));
        }
      } else {
        html += row(t("Applications", "Applications"), badge(t("Indisponible", "Unavailable"), "bad"),
          t("Non lues sur /api/apps/status.", "Not read from /api/apps/status."));
      }
      grid.innerHTML = html;
      if (meta) {
        meta.textContent = t("Dernière vérification : ", "Last check: ") + nowTime() +
          (usedServer ? " — " + t("serveur ", "server ") + usedServer : "") +
          " · " + t("Tout état affiché vient du serveur ; rien n'est simulé.", "Every status shown comes from the server; nothing is simulated.");
      }
    });
  }

  if (grid && section) {
    if (refreshBtn) refreshBtn.addEventListener("click", checkConnectors);
    if ("IntersectionObserver" in window) {
      var obs = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (en.isIntersecting) {
            if (!mcCheckedOnce) { mcCheckedOnce = true; checkConnectors(); }
            if (!mcTimer) mcTimer = setInterval(checkConnectors, 60000);
          } else if (mcTimer) { clearInterval(mcTimer); mcTimer = null; }
        });
      });
      obs.observe(section);
    } else {
      checkConnectors(); /* très vieux navigateur : une vérification au chargement */
    }
  } else if (grid) {
    if (refreshBtn) refreshBtn.addEventListener("click", checkConnectors);
    checkConnectors();
  }
})();
