/* fame-pin.js — double vérification par PIN (2e facteur)
 * Module client partagé des 6 applications Fame Software + 4 portails (v1.1.0).
 *
 * v1.1.0 (2026-12-03, demande Steve 23:18 EST) : boîte flottante de
 * vérification des 2 PIN — la saisie des PIN 1 + PIN 2 se fait dans une
 * modale centrée (position fixed, mobile) qui s'ouvre sur demande
 * (bouton flottant, bouton de la section, ou automatiquement quand une
 * action sensible exige les PIN via elevate()). La modale réutilise la
 * logique de vérification existante (mêmes appels /api/pin/verify, mêmes
 * sessions, mêmes verrouillages) : elle recopie ses 8 cases dans les
 * groupes v1/v2 de la section puis appelle verifyPins() — aucune
 * réécriture de la sécurité, aucun endpoint changé, aucun PIN affiché
 * en clair. La section reste le point d'entrée et affiche les mêmes
 * messages ; la modale les reflète (statut + compte à rebours de
 * verrouillage).
 *
 * Modèle retenu (spécification Steve 2026-12-03 18:16 EST, implémentée
 * côté serveur en v1.3.19 — code local ~/workspace/fame-server/src/index.js,
 * lignes ~3778-4460, lu le 2026-12-03 ~18:40 EST ; live toujours v1.3.15) :
 *   - PREMIER FACTEUR : compte email + mot de passe (POST /api/accounts/create,
 *     POST /api/accounts/login -> session 15 min, en-tête X-Login-Session).
 *   - DEUXIÈME FACTEUR : DEUX PIN différents de 4 chiffres exactement
 *     (PIN 1 puis PIN 2, dans l'ordre, soumis ensemble ; jamais deux fois
 *     le même — refusé côté serveur 400 pin_must_differ) OU empreinte
 *     digitale enregistrée (WebAuthn v1.3.15 — LIMITE v1.3.19 : l'empreinte
 *     n'est pas encore branchée sur les comptes email, seulement sur les
 *     comptes WB1 / 'admin' ; le chemin PIN 1 + PIN 2, lui, est complet).
 *   - PORTÉE : tous les comptes clients (rôle 'client'), owner / Steve
 *     (rôle 'owner') et VIP (rôle 'vip'). Rôle 'client' : inscription
 *     libre ; 'owner' / 'vip' : créés par l'admin (X-Admin-Token).
 *
 * Contrat serveur VÉRIFIÉ sur le code local v1.3.19 (pas sur le live,
 * qui est en v1.3.15 et ne connaît pas ces routes) :
 *   POST /api/accounts/create {email, password, role?} -> 201
 *       {account_id, email, role, pin_set:false, message}
 *   POST /api/accounts/login  {email, password} -> 200
 *       {token, account_id, email, role, pin_set, expires_at,
 *        expires_in_seconds:900, message} (session 15 min)
 *   POST /api/pin/set    {email, pin1, pin2, current_pin1?, current_pin2?}
 *       + X-Login-Session (propre session) ou X-Admin-Token
 *       -> 201 (création) / 200 (modification)
 *       {pin_set, pin1_set, pin2_set, email, role, created, message}
 *   POST /api/pin/verify {email, pin1, pin2} + X-Login-Session (propre
 *       session seulement — le jeton admin ne vérifie pas les PIN d'autrui)
 *       -> 200 {token, account_id, email, role, expires_at,
 *       expires_in_seconds:900, bound_to:'login-session', message}
 *       (jeton de session élevée 15 min, en-tête X-Pin-Session, lié à la
 *       session de connexion : il tombe avec elle)
 *   POST /api/pin/reset  {email} + X-Admin-Token (admin seul)
 *       -> 200 {reset:true, email, role, message}
 *   GET  /api/pin/status?email=... + X-Login-Session ou X-Admin-Token
 *       -> 200 {email, role, pin_set, pin1_set, pin2_set, locked,
 *       locked_until, failed_attempts}
 * Verrouillage (compteur PARTAGÉ connexion + PIN, par compte) : 5 échecs
 * -> 5 min, 7 -> 15 min, 10 et plus -> 60 min ; pendant le verrouillage,
 * 429 account_locked (en-tête retry-after). Un succès remet le compteur
 * à zéro. Plafond global : 30 appels / IP / 10 min.
 * Erreurs : invalid_email / invalid_password (mot de passe >= 8 car.) /
 * invalid_pin (chaque PIN exactement 4 chiffres) / pin_must_differ /
 * invalid_current_pin / invalid_credentials (401 générique, sans dire
 * si le courriel existe) / account_not_found (404) / pin_not_found (404)
 * / account_exists (409) / account_locked (429).
 *
 * Écarts avec le design v2 (design-pin.md § 10, contrat « proposé ») :
 * le client suit le SERVEUR, pas la proposition — /api/auth/* n'existe
 * pas (c'est /api/accounts/*), pas de /api/pin/step-up (la vérification
 * émet directement la session élevée 15 min), pas de DELETE /api/pin,
 * pas de /api/pin/reset/begin|finish (réinitialisation admin directe),
 * pas de /api/pin/unlock, pas de règles anti-PIN-faibles côté serveur
 * (seuls « 4 chiffres » et « PIN 1 ≠ PIN 2 » sont imposés), pas de
 * champs pin*_confirm côté serveur (la confirmation est vérifiée côté
 * client avant l'envoi). Voir implementation-client-pin.md § 2.
 *
 * Sécurité côté client (principe absolu) : aucun mot de passe ni PIN
 * n'est stocké, journalisé ni renvoyé — seuls les jetons de session
 * (15 min) vivent en sessionStorage. Les PIN / mots de passe ne vivent
 * qu'en mémoire le temps de l'envoi, puis les variables et les champs
 * sont effacés. Transmission en HTTPS, corps JSON uniquement, jamais
 * dans l'URL. Les PIN ne sont jamais affichés en clair (type=password,
 * masquage immédiat, pas d'aperçu fugace).
 *
 * Utilisation : charger ce fichier APRES assets/fame-webauthn.js (ou
 * seul sur les portails), puis :
 *   <script>window.FamePin && FamePin.init({app:"wb1"});</script>
 * La section #fame-pin est toujours affichée (jamais de formulaire
 * mort) : sans compte, elle propose la création de compte (email +
 * mot de passe) ; sans serveur PIN (live v1.3.15), elle l'indique
 * clairement et désactive les envois.
 */
(function (global) {
  "use strict";

  var PRIMARY = "https://fame-server.thastevefame.workers.dev";
  var LOGIN_KEY = "fame-pin-login-token";
  var LOGIN_EMAIL_KEY = "fame-pin-login-email";
  var LOGIN_EXP_KEY = "fame-pin-login-expires";
  var STEPUP_KEY = "fame-pin-stepup-token";
  var STEPUP_EXP_KEY = "fame-pin-stepup-expires";
  var DEFAULT_TIMEOUT_MS = 10000;

  /* ---------- i18n : français par défaut, anglais si <html lang="en"> ---------- */
  var STR = {
    fr: {
      checking: "Vérification de la disponibilité de la double vérification…",
      notEnabled: "La double vérification par PIN n'est pas encore activée sur le serveur (version en ligne antérieure à la v1.3.19). Vos comptes et votre connexion actuelle restent disponibles — réessayez après la mise à jour du serveur.",
      serverUnreachable: "Impossible de joindre le serveur. Vérifiez votre connexion, puis réessayez.",
      retry: "Réessayer",
      loggedInAs: "Connecté : ",
      logout: "Se déconnecter",
      invalidEmail: "Indiquez un courriel valide.",
      passwordShort: "Le mot de passe doit contenir au moins 8 caractères.",
      passwordMismatch: "La confirmation du mot de passe ne correspond pas.",
      pinIncomplete: "Saisissez les 4 chiffres de chaque PIN.",
      pin1ConfirmMismatch: "La confirmation du PIN 1 ne correspond pas à la première saisie.",
      pin2ConfirmMismatch: "La confirmation du PIN 2 ne correspond pas à la première saisie.",
      pinsMustDiffer: "Les deux PIN doivent être différents : le PIN 1 et le PIN 2 ne peuvent pas être identiques.",
      currentPinsRequired: "Des PIN existent déjà : indiquez vos PIN actuels (PIN 1 et PIN 2) pour les modifier.",
      accountCreated: "Compte créé. Connectez-vous, puis définissez vos deux PIN.",
      accountExists: "Un compte existe déjà pour ce courriel — connectez-vous.",
      loginOkNoPin: "Connexion réussie. Définissez vos deux PIN (PIN 1 puis PIN 2, différents) avant toute action sensible.",
      loginOkPin: "Connexion réussie. Vérifiez vos deux PIN pour les actions sensibles.",
      loginFail: "Courriel ou mot de passe incorrect.",
      pinsSet: "PIN 1 et PIN 2 définis (différents). Double vérification active.",
      pinsChanged: "PIN 1 et PIN 2 modifiés (PIN 1 ≠ PIN 2).",
      pinVerified: "PIN 1 et PIN 2 vérifiés (double vérification réussie). Session élevée : 15 minutes.",
      pinWrong: "PIN incorrect.",
      pinWrongAttempts: "PIN incorrect. Essai(s) restant(s) avant verrouillage : ",
      resetOk: "PIN réinitialisés (PIN 1 et PIN 2 supprimés). Le titulaire peut redéfinir ses PIN après connexion.",
      resetNeedsAdmin: "Seul l'administrateur (Steve) peut réinitialiser les PIN. Contactez-le par votre canal habituel : il réinitialisera vos PIN, puis vous pourrez en définir de nouveaux après connexion.",
      lockedUntil: "Compte verrouillé jusqu'à ",
      lockedRetryIn: "Réessayez dans ",
      loggedOut: "Déconnecté. Votre session de connexion et votre session élevée sont fermées sur cet appareil.",
      elevatePrompt: "Vérifiez vos deux PIN pour autoriser cette action sensible.",
      elevateOk: "Vérification réussie — l'action sensible peut continuer.",
      elevateCancelled: "Vérification annulée : l'action sensible n'a pas été autorisée.",
      networkError: "Impossible de joindre le serveur. Vérifiez votre connexion et réessayez.",
      genericError: "Une erreur est survenue. Réessayez.",
      showToken: "Afficher le jeton",
      hideToken: "Masquer le jeton",
      modalTitle: "Vérifiez vos deux PIN",
      modalNote: "Saisissez votre PIN 1 puis votre PIN 2 (4 chiffres chacun). Après 5 échecs, le compte est verrouillé 5 minutes.",
      modalVerify: "Vérifier mes PIN",
      modalClose: "Fermer",
      openFloating: "Ouvrir la boîte de vérification",
      floatingVerify: "Vérifier mes PIN"
    },
    en: {
      checking: "Checking whether two-factor PIN verification is available…",
      notEnabled: "Two-factor PIN verification is not enabled on the server yet (live version is older than v1.3.19). Your accounts and current login still work — please try again after the server update.",
      serverUnreachable: "Cannot reach the server. Check your connection, then try again.",
      retry: "Try again",
      loggedInAs: "Signed in as: ",
      logout: "Sign out",
      invalidEmail: "Enter a valid email address.",
      passwordShort: "The password must be at least 8 characters long.",
      passwordMismatch: "The password confirmation does not match.",
      pinIncomplete: "Enter all 4 digits of each PIN.",
      pin1ConfirmMismatch: "The PIN 1 confirmation does not match the first entry.",
      pin2ConfirmMismatch: "The PIN 2 confirmation does not match the first entry.",
      pinsMustDiffer: "The two PINs must be different: PIN 1 and PIN 2 cannot be identical.",
      currentPinsRequired: "PINs already exist: enter your current PINs (PIN 1 and PIN 2) to change them.",
      accountCreated: "Account created. Sign in, then set your two PINs.",
      accountExists: "An account already exists for this email — please sign in.",
      loginOkNoPin: "Signed in. Set your two PINs (PIN 1 then PIN 2, different) before any sensitive action.",
      loginOkPin: "Signed in. Verify your two PINs for sensitive actions.",
      loginFail: "Incorrect email or password.",
      pinsSet: "PIN 1 and PIN 2 set (different). Two-factor verification is active.",
      pinsChanged: "PIN 1 and PIN 2 changed (PIN 1 ≠ PIN 2).",
      pinVerified: "PIN 1 and PIN 2 verified (two-factor verification passed). Elevated session: 15 minutes.",
      pinWrong: "Incorrect PIN.",
      pinWrongAttempts: "Incorrect PIN. Attempts left before lockout: ",
      resetOk: "PINs reset (PIN 1 and PIN 2 deleted). The account holder can set new PINs after signing in.",
      resetNeedsAdmin: "Only the administrator (Steve) can reset PINs. Contact him through your usual channel: he will reset your PINs, then you can set new ones after signing in.",
      lockedUntil: "Account locked until ",
      lockedRetryIn: "Try again in ",
      loggedOut: "Signed out. Your login session and elevated session are closed on this device.",
      elevatePrompt: "Verify your two PINs to allow this sensitive action.",
      elevateOk: "Verification passed — the sensitive action may proceed.",
      elevateCancelled: "Verification cancelled: the sensitive action was not allowed.",
      networkError: "Cannot reach the server. Check your connection and try again.",
      genericError: "An error occurred. Please try again.",
      showToken: "Show token",
      hideToken: "Hide token",
      modalTitle: "Verify your two PINs",
      modalNote: "Enter your PIN 1 then your PIN 2 (4 digits each). After 5 failures, the account is locked for 5 minutes.",
      modalVerify: "Verify my PINs",
      modalClose: "Close",
      openFloating: "Open the verification box",
      floatingVerify: "Verify my PINs"
    }
  };
  function lang() {
    try {
      return (document.documentElement && document.documentElement.lang === "en") ? "en" : "fr";
    } catch (e) { return "fr"; }
  }
  function t(key) { return (STR[lang()] && STR[lang()][key]) || STR.fr[key] || key; }

  /* ---------- utilitaires ---------- */
  function trim(s) { return String(s == null ? "" : s).replace(/^\s+|\s+$/g, ""); }
  function isEmail(s) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s); }
  function isPin(s) { return /^\d{4}$/.test(s); }
  function store(key, value) {
    try {
      if (value) sessionStorage.setItem(key, value);
      else sessionStorage.removeItem(key);
    } catch (e) { /* stockage indisponible : mémoire seulement */ }
    mem[key] = value || "";
  }
  var mem = {};
  function readStored(key) {
    if (mem[key]) return mem[key];
    try { return sessionStorage.getItem(key) || ""; } catch (e) { return ""; }
  }
  function wipe(value) { return ""; } // les secrets ne sont jamais conservés

  /* ---------- appels serveur (via Fame.fetchRaw quand dispo, comme WebAuthn) ---------- */
  function api(path, opts) {
    opts = opts || {};
    var headers = { "Content-Type": "application/json" };
    var auth = authHeaders();
    for (var k in auth) headers[k] = auth[k];
    if (opts.headers) for (var k2 in opts.headers) headers[k2] = opts.headers[k2];
    var body = opts.body != null ? JSON.stringify(opts.body) : undefined;
    if (global.Fame && typeof global.Fame.fetchRaw === "function") {
      return global.Fame.fetchRaw(path, {
        method: opts.method || "GET",
        headers: headers,
        body: body,
        timeoutMs: opts.timeoutMs || DEFAULT_TIMEOUT_MS
      }).then(function (out) { return out.response; });
    }
    var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, opts.timeoutMs || DEFAULT_TIMEOUT_MS) : null;
    return fetch(PRIMARY + path, {
      method: opts.method || "GET",
      headers: headers,
      body: body,
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (r) { if (timer) clearTimeout(timer); return r; });
  }
  function apiJSON(path, opts) {
    return api(path, opts).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (data) {
        return { status: r.status, ok: r.ok, data: data, headers: r.headers };
      });
    });
  }
  function serverError(res, fallback) {
    var e = new Error((res.data && (res.data.message || res.data.error)) || fallback);
    e.status = res.status;
    e.code = res.data && res.data.error;
    if (res.data && res.data.message) e.serverMessage = res.data.message;
    if (res.data) {
      if (res.data.locked_until) e.lockedUntil = res.data.locked_until;
      if (typeof res.data.failed_attempts === "number") e.failedAttempts = res.data.failed_attempts;
    }
    return e;
  }
  function errMessage(err, context) {
    if (err && err.serverMessage) return err.serverMessage;
    if (err && err.status === 404) {
      return "La double vérification par PIN n'est pas encore activée sur le serveur. Réessayez après la mise à jour du serveur.";
    }
    if (err && err.status === 429) {
      return "Trop de tentatives échouées : le compte est verrouillé. Réessayez plus tard.";
    }
    if (err && err.status) {
      return "Le serveur a répondu par une erreur (HTTP " + err.status + "). Réessayez dans un instant.";
    }
    if (err && (err.name === "TypeError" || err.message === "network")) {
      return t("networkError");
    }
    if (err && err.message) return err.message;
    return t("genericError") + " (" + (context || "PIN") + ")";
  }

  /* ---------- sessions (jetons seulement, jamais de secret) ---------- */
  var externalAuth = null;
  function setExternalAuth(a) {
    externalAuth = a || null;
    refreshResetVisibility();
  }
  function authHeaders() {
    var h = {};
    var lt = readStored(LOGIN_KEY);
    if (lt) h["X-Login-Session"] = lt;
    var st = readStored(STEPUP_KEY);
    if (st) h["X-Pin-Session"] = st;
    if (externalAuth && externalAuth.adminToken) h["X-Admin-Token"] = externalAuth.adminToken;
    return h;
  }
  function getEmail() { return readStored(LOGIN_EMAIL_KEY); }
  function isLoggedIn() {
    var exp = Number(readStored(LOGIN_EXP_KEY) || 0);
    if (readStored(LOGIN_KEY) && (!exp || Date.now() < exp)) return true;
    if (readStored(LOGIN_KEY) && exp && Date.now() >= exp) logoutLocal();
    return false;
  }
  function isElevated() {
    var exp = Number(readStored(STEPUP_EXP_KEY) || 0);
    if (readStored(STEPUP_KEY) && (!exp || Date.now() < exp)) return true;
    if (readStored(STEPUP_KEY) && exp && Date.now() >= exp) {
      store(STEPUP_KEY, ""); store(STEPUP_EXP_KEY, "");
    }
    return false;
  }
  function logoutLocal() {
    store(LOGIN_KEY, ""); store(LOGIN_EMAIL_KEY, ""); store(LOGIN_EXP_KEY, "");
    store(STEPUP_KEY, ""); store(STEPUP_EXP_KEY, "");
  }

  /* ---------- état ---------- */
  var cfg = { app: "", portal: false };
  var els = {};
  var enabled = null; // null = en cours de vérification, true/false ensuite
  var pinSet = false;
  var lockedUntil = null;
  var elevateResolver = null;
  var countdownTimer = null;

  /* ---------- boîte flottante (v1.1.0) ---------- */
  var modalEls = null;      // {overlay, dialog, status, verifyBtn, closeBtn, trigger}
  var modalOpen = false;
  var modalFromElevate = false;
  var modalVerifying = false;

  function setModalStatus(msg, isError) {
    if (modalEls && modalEls.status) {
      modalEls.status.textContent = msg || "";
      modalEls.status.className = "fame-pin-status" + (isError ? " error" : "");
    }
  }

  function setStatus(msg, isError) {
    if (els.status) {
      els.status.textContent = msg || "";
      els.status.className = "fame-pin-status" + (isError ? " error" : "");
    }
    // La boîte flottante reflète exactement les messages de la section.
    if (modalEls) setModalStatus(msg, isError);
    if (modalOpen && msg === t("pinVerified")) {
      // Vérification réussie (par la boîte ou par la section) : la
      // boîte se referme, la session élevée est active.
      modalVerifying = false;
      closeModal(false);
    } else if (modalOpen && modalVerifying && isError) {
      // Échec de vérification : on vide les cases de la boîte et on
      // remet le focus au début, comme la section le fait (v1).
      modalVerifying = false;
      clearGroup("mv1"); clearGroup("mv2");
      focusFirstBox("mv1");
    }
  }
  function setBusy(busy) {
    [els.createAccountBtn, els.loginBtn, els.setBtn, els.verifyBtn, els.resetBtn, els.elevateBtn].forEach(function (b) {
      if (b) b.disabled = !!busy || enabled === false;
    });
    if (modalEls && modalEls.verifyBtn) modalEls.verifyBtn.disabled = !!busy || enabled === false || !!lockedUntil;
  }

  /* ---------- groupes de 4 cases PIN ---------- */
  function groupInputs(name) {
    var group = document.querySelector('[data-fame-pin-group="' + name + '"]');
    if (!group) return [];
    var inputs = group.querySelectorAll("input.fame-pin-box");
    var out = [];
    for (var i = 0; i < inputs.length; i++) out.push(inputs[i]);
    return out;
  }
  function readGroup(name) {
    var v = "";
    groupInputs(name).forEach(function (inp) { v += inp.value; });
    return v;
  }
  function clearGroup(name) {
    groupInputs(name).forEach(function (inp) { inp.value = ""; });
  }
  function clearPanelGroups(panel) {
    if (!panel) return;
    var groups = panel.querySelectorAll("[data-fame-pin-group]");
    for (var i = 0; i < groups.length; i++) {
      clearGroup(groups[i].getAttribute("data-fame-pin-group"));
    }
  }
  function focusFirstBox(name) {
    var inputs = groupInputs(name);
    if (inputs.length) inputs[0].focus();
  }
  function wireGroup(name) {
    var inputs = groupInputs(name);
    inputs.forEach(function (inp, idx) {
      inp.addEventListener("input", function () {
        var v = inp.value.replace(/\D/g, "");
        inp.value = v.slice(-1);
        if (v && idx + 1 < inputs.length) inputs[idx + 1].focus();
      });
      inp.addEventListener("keydown", function (ev) {
        if (ev.key === "Backspace" && !inp.value && idx > 0) {
          ev.preventDefault();
          inputs[idx - 1].focus();
          inputs[idx - 1].value = "";
        }
        if (ev.key === "ArrowLeft" && idx > 0) inputs[idx - 1].focus();
        if (ev.key === "ArrowRight" && idx + 1 < inputs.length) inputs[idx + 1].focus();
      });
      inp.addEventListener("paste", function (ev) {
        var text = "";
        try { text = (ev.clipboardData || window.clipboardData).getData("text") || ""; } catch (e) { text = ""; }
        var digits = text.replace(/\D/g, "");
        if (!digits) return;
        ev.preventDefault();
        // Coller 4 chiffres remplit le groupe ; coller 8 chiffres remplit
        // les deux groupes du panneau (PIN 1 puis PIN 2).
        var panel = inp.closest("[data-fame-pin-panel]");
        if (digits.length >= 8 && panel) {
          var groups = panel.querySelectorAll("[data-fame-pin-group]");
          var g1 = groups[0] ? groupInputs(groups[0].getAttribute("data-fame-pin-group")) : [];
          var g2 = groups[1] ? groupInputs(groups[1].getAttribute("data-fame-pin-group")) : [];
          for (var i = 0; i < 4; i++) {
            if (g1[i]) g1[i].value = digits[i] || "";
            if (g2[i]) g2[i].value = digits[i + 4] || "";
          }
          if (g2[3]) g2[3].focus();
          return;
        }
        for (var j = 0; j < inputs.length; j++) inputs[j].value = digits[j] || "";
        var last = Math.min(digits.length, inputs.length) - 1;
        if (inputs[last]) inputs[last].focus();
      });
      inp.addEventListener("focus", function () { inp.select(); });
    });
  }
  function wireKeypad(containerId, panelEl) {
    var container = document.getElementById(containerId);
    if (!container || !panelEl) return;
    var keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "C", "0", "⌫"];
    keys.forEach(function (key) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "fame-pin-key";
      btn.textContent = key;
      btn.setAttribute("aria-label", key === "⌫" ? "Effacer un chiffre" : key === "C" ? "Tout effacer" : "Chiffre " + key);
      btn.addEventListener("click", function () {
        var boxes = panelEl.querySelectorAll("input.fame-pin-box");
        if (key === "C") { clearPanelGroups(panelEl); focusFirstBoxInPanel(panelEl); return; }
        if (key === "⌫") {
          for (var i = boxes.length - 1; i >= 0; i--) {
            if (boxes[i].value) { boxes[i].value = ""; boxes[i].focus(); return; }
          }
          return;
        }
        var active = document.activeElement;
        var target = null;
        if (active && active.classList && active.classList.contains("fame-pin-box") && panelEl.contains(active)) {
          target = active;
        } else {
          for (var j = 0; j < boxes.length; j++) {
            if (!boxes[j].value) { target = boxes[j]; break; }
          }
        }
        if (!target) return;
        target.value = key;
        var all = Array.prototype.slice.call(boxes);
        var idx = all.indexOf(target);
        if (idx >= 0 && idx + 1 < all.length) all[idx + 1].focus();
      });
      container.appendChild(btn);
    });
  }
  function focusFirstBoxInPanel(panel) {
    if (!panel) return;
    var first = panel.querySelector("input.fame-pin-box");
    if (first) first.focus();
  }

  /* ---------- verrouillage : compte à rebours ---------- */
  function showLock(lockedUntilIso) {
    lockedUntil = lockedUntilIso || null;
    if (els.lockedPanel) els.lockedPanel.hidden = !lockedUntil;
    if (els.verifyPanel && lockedUntil) els.verifyPanel.hidden = true;
    if (els.createPanel && lockedUntil) els.createPanel.hidden = true;
    // La boîte flottante reste affichable pendant le verrouillage :
    // son bouton de vérification est désactivé et son statut affiche
    // le même compte à rebours que la section.
    if (modalEls && modalEls.verifyBtn) modalEls.verifyBtn.disabled = !!lockedUntil;
    startCountdown();
  }
  function hideLock() {
    lockedUntil = null;
    if (els.lockedPanel) els.lockedPanel.hidden = true;
    if (modalEls && modalEls.verifyBtn) modalEls.verifyBtn.disabled = false;
    stopCountdown();
  }
  function startCountdown() {
    stopCountdown();
    var tick = function () {
      if (!lockedUntil || !els.countdown) { stopCountdown(); return; }
      var ms = new Date(lockedUntil).getTime() - Date.now();
      if (ms <= 0) {
        stopCountdown();
        hideLock();
        setStatus("");
        refreshStatus();
        return;
      }
      var total = Math.ceil(ms / 1000);
      var min = Math.floor(total / 60);
      var sec = total % 60;
      els.countdown.textContent = (min > 0 ? min + " min " : "") + sec + " s";
      // Même compte à rebours dans la boîte flottante, quand elle est ouverte.
      if (modalOpen) {
        var until = "";
        try { until = new Date(lockedUntil).toLocaleTimeString(lang() === "en" ? "en-CA" : "fr-CA", { hour: "2-digit", minute: "2-digit" }); } catch (e) { until = ""; }
        setModalStatus(t("lockedUntil") + until + " — " + t("lockedRetryIn") + els.countdown.textContent + ".", true);
      }
    };
    tick();
    countdownTimer = setInterval(tick, 1000);
  }
  function stopCountdown() {
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
  }

  /* ---------- affichage selon l'état ---------- */
  function refreshUI() {
    var loggedIn = isLoggedIn();
    if (els.serverNote) els.serverNote.hidden = enabled !== false;
    if (els.accountPanel) els.accountPanel.hidden = loggedIn || enabled === false;
    if (els.formsPanel) els.formsPanel.hidden = !loggedIn;
    if (els.loggedInLine) {
      els.loggedInLine.hidden = !loggedIn;
      if (loggedIn && els.currentEmail) els.currentEmail.textContent = getEmail();
    }
    if (loggedIn) {
      if (els.createPanel) els.createPanel.hidden = pinSet || !!lockedUntil;
      if (els.currentPinsBlock) els.currentPinsBlock.hidden = !pinSet;
      if (els.verifyPanel) els.verifyPanel.hidden = !pinSet || !!lockedUntil;
      if (els.elevateBlock) els.elevateBlock.hidden = !pinSet;
    }
    refreshResetVisibility();
    setBusy(false);
    refreshTrigger();
  }
  function refreshResetVisibility() {
    var admin = !!(externalAuth && externalAuth.adminToken);
    if (els.resetAdminBlock) els.resetAdminBlock.hidden = !admin;
    if (els.resetHint) els.resetHint.hidden = admin;
  }

  /* ---------- flux : compte ---------- */
  function createAccount() {
    var email = trim(els.emailNew ? els.emailNew.value : "");
    var password = els.passwordNew ? els.passwordNew.value : "";
    var confirm = els.passwordConfirm ? els.passwordConfirm.value : "";
    if (!isEmail(email)) { setStatus(t("invalidEmail"), true); if (els.emailNew) els.emailNew.focus(); return; }
    if (password.length < 8) { setStatus(t("passwordShort"), true); if (els.passwordNew) els.passwordNew.focus(); return; }
    if (password !== confirm) { setStatus(t("passwordMismatch"), true); if (els.passwordConfirm) els.passwordConfirm.focus(); return; }
    setBusy(true);
    setStatus("");
    apiJSON("/api/accounts/create", { method: "POST", body: { email: email, password: password } })
      .then(function (res) {
        password = wipe(password); confirm = wipe(confirm);
        if (els.passwordNew) els.passwordNew.value = "";
        if (els.passwordConfirm) els.passwordConfirm.value = "";
        if (!res.ok || !res.data) throw serverError(res, "Création du compte impossible.");
        setStatus(t("accountCreated"));
        if (els.email) els.email.value = email;
        if (els.password) els.password.focus();
      })
      .catch(function (err) {
        password = wipe(password); confirm = wipe(confirm);
        if (els.passwordNew) els.passwordNew.value = "";
        if (els.passwordConfirm) els.passwordConfirm.value = "";
        if (err && err.status === 409) setStatus(t("accountExists"), true);
        else if (err && err.code === "invalid_password") setStatus(t("passwordShort"), true);
        else if (err && err.code === "invalid_email") setStatus(t("invalidEmail"), true);
        else setStatus(errMessage(err, "création de compte"), true);
      })
      .then(function () { setBusy(false); });
  }

  function login() {
    var email = trim(els.email ? els.email.value : "");
    var password = els.password ? els.password.value : "";
    if (!isEmail(email)) { setStatus(t("invalidEmail"), true); if (els.email) els.email.focus(); return; }
    if (!password) { setStatus(t("loginFail"), true); if (els.password) els.password.focus(); return; }
    setBusy(true);
    setStatus("");
    apiJSON("/api/accounts/login", { method: "POST", body: { email: email, password: password } })
      .then(function (res) {
        password = wipe(password);
        if (els.password) els.password.value = "";
        if (!res.ok || !res.data) throw serverError(res, "Connexion impossible.");
        var token = res.data.token || "";
        if (!token) throw new Error("Le serveur n'a pas renvoyé de jeton de session.");
        store(LOGIN_KEY, token);
        store(LOGIN_EMAIL_KEY, res.data.email || email);
        var exp = res.data.expires_at ? new Date(res.data.expires_at).getTime() : Date.now() + 15 * 60 * 1000;
        store(LOGIN_EXP_KEY, String(exp));
        store(STEPUP_KEY, ""); store(STEPUP_EXP_KEY, "");
        pinSet = !!res.data.pin_set;
        hideLock();
        setStatus(pinSet ? t("loginOkPin") : t("loginOkNoPin"));
        refreshUI();
        if (!pinSet) focusFirstBox("new1");
        else refreshStatus();
        try {
          document.dispatchEvent(new CustomEvent("fame-pin:login", {
            detail: { app: cfg.app, email: res.data.email || email, role: res.data.role || null, pin_set: pinSet }
          }));
        } catch (e) { /* anciens navigateurs */ }
      })
      .catch(function (err) {
        password = wipe(password);
        if (els.password) els.password.value = "";
        if (err && err.status === 429) {
          if (err.lockedUntil) showLock(err.lockedUntil);
          setStatus(errMessage(err, "connexion"), true);
        } else if (err && err.status === 401) {
          /* Le serveur renvoie 401 (et non 429) sur l'échec qui
             DÉCLENCHE le verrouillage, avec locked_until : l'écran
             de verrouillage doit apparaître dès cet échec. */
          if (err.lockedUntil) { showLock(err.lockedUntil); setStatus(errMessage(err, "connexion"), true); }
          else setStatus(t("loginFail"), true);
        } else setStatus(errMessage(err, "connexion"), true);
      })
      .then(function () { setBusy(false); });
  }

  function logout() {
    if (modalOpen) closeModal(false);
    logoutLocal();
    pinSet = false;
    hideLock();
    if (els.resetPanel) els.resetPanel.hidden = true;
    clearPanelGroups(els.createPanel);
    clearPanelGroups(els.verifyPanel);
    setStatus(t("loggedOut"));
    refreshUI();
    try {
      document.dispatchEvent(new CustomEvent("fame-pin:logout", { detail: { app: cfg.app } }));
    } catch (e) { /* anciens navigateurs */ }
  }

  /* ---------- flux : PIN ---------- */
  function setPins() {
    var email = getEmail();
    if (!email) { setStatus(t("loginFail"), true); return; }
    var pin1 = readGroup("new1");
    var pin1c = readGroup("new1c");
    var pin2 = readGroup("new2");
    var pin2c = readGroup("new2c");
    if (!isPin(pin1) || !isPin(pin1c) || !isPin(pin2) || !isPin(pin2c)) {
      setStatus(t("pinIncomplete"), true);
      return;
    }
    if (pin1 !== pin1c) { setStatus(t("pin1ConfirmMismatch"), true); clearGroup("new1c"); focusFirstBox("new1c"); return; }
    if (pin2 !== pin2c) { setStatus(t("pin2ConfirmMismatch"), true); clearGroup("new2c"); focusFirstBox("new2c"); return; }
    if (pin1 === pin2) { setStatus(t("pinsMustDiffer"), true); clearGroup("new2"); clearGroup("new2c"); focusFirstBox("new2"); return; }
    var body = { email: email, pin1: pin1, pin2: pin2 };
    var changing = pinSet;
    if (changing) {
      var cur1 = readGroup("cur1");
      var cur2 = readGroup("cur2");
      if (!isPin(cur1) || !isPin(cur2)) { setStatus(t("currentPinsRequired"), true); return; }
      body.current_pin1 = cur1;
      body.current_pin2 = cur2;
    }
    setBusy(true);
    setStatus("");
    apiJSON("/api/pin/set", { method: "POST", body: body })
      .then(function (res) {
        pin1 = wipe(pin1); pin1c = wipe(pin1c); pin2 = wipe(pin2); pin2c = wipe(pin2c);
        body.current_pin1 = body.current_pin1 ? wipe(body.current_pin1) : undefined;
        body.current_pin2 = body.current_pin2 ? wipe(body.current_pin2) : undefined;
        clearPanelGroups(els.createPanel);
        if (!res.ok || !res.data) throw serverError(res, "Définition des PIN impossible.");
        var created = res.data.created !== false && !changing;
        pinSet = true;
        hideLock();
        setStatus(created ? t("pinsSet") : t("pinsChanged"));
        refreshUI();
        focusFirstBox("v1");
        try {
          document.dispatchEvent(new CustomEvent("fame-pin:pins-set", {
            detail: { app: cfg.app, email: email, created: created }
          }));
        } catch (e) { /* anciens navigateurs */ }
      })
      .catch(function (err) {
        pin1 = wipe(pin1); pin1c = wipe(pin1c); pin2 = wipe(pin2); pin2c = wipe(pin2c);
        if (err && err.lockedUntil) showLock(err.lockedUntil);
        if (err && err.code === "pin_must_differ") setStatus(t("pinsMustDiffer"), true);
        else if (err && err.code === "invalid_pin") setStatus(t("pinIncomplete"), true);
        else if (err && err.code === "invalid_current_pin") setStatus("Les PIN actuels sont incorrects.", true);
        else if (err && err.code === "invalid_request") setStatus(t("currentPinsRequired"), true);
        else if (err && err.status === 429 && err.lockedUntil) { setStatus(errMessage(err, "définition des PIN"), true); }
        else setStatus(errMessage(err, "définition des PIN"), true);
        clearPanelGroups(els.createPanel);
      })
      .then(function () { setBusy(false); });
  }

  function verifyPins() {
    var email = getEmail();
    if (!email) { setStatus(t("loginFail"), true); return; }
    var pin1 = readGroup("v1");
    var pin2 = readGroup("v2");
    if (!isPin(pin1) || !isPin(pin2)) {
      setStatus(t("pinIncomplete"), true);
      return;
    }
    setBusy(true);
    setStatus("");
    apiJSON("/api/pin/verify", { method: "POST", body: { email: email, pin1: pin1, pin2: pin2 } })
      .then(function (res) {
        pin1 = wipe(pin1); pin2 = wipe(pin2);
        clearPanelGroups(els.verifyPanel);
        if (!res.ok || !res.data) throw serverError(res, "Vérification des PIN impossible.");
        var token = res.data.token || "";
        if (!token) throw new Error("Le serveur n'a pas renvoyé de jeton de session élevée.");
        store(STEPUP_KEY, token);
        var exp = res.data.expires_at ? new Date(res.data.expires_at).getTime() : Date.now() + 15 * 60 * 1000;
        store(STEPUP_EXP_KEY, String(exp));
        hideLock();
        setStatus(t("pinVerified"));
        if (elevateResolver) {
          var resolve = elevateResolver;
          elevateResolver = null;
          if (els.verifyCancel) els.verifyCancel.hidden = true;
          resolve(true);
        }
        try {
          document.dispatchEvent(new CustomEvent("fame-pin:verified", {
            detail: { app: cfg.app, email: email, role: res.data.role || null, expires_at: res.data.expires_at || null }
          }));
        } catch (e) { /* anciens navigateurs */ }
      })
      .catch(function (err) {
        pin1 = wipe(pin1); pin2 = wipe(pin2);
        clearPanelGroups(els.verifyPanel);
        focusFirstBox("v1");
        if (err && err.status === 429) {
          if (err.lockedUntil) showLock(err.lockedUntil);
          setStatus(errMessage(err, "vérification des PIN"), true);
        } else if (err && err.status === 401) {
          /* 401 avec locked_until = l'échec qui DÉCLENCHE le
             verrouillage (le 429 ne vient qu'aux tentatives suivantes). */
          if (err.lockedUntil) {
            showLock(err.lockedUntil);
            setStatus(errMessage(err, "vérification des PIN"), true);
          } else if (typeof err.failedAttempts === "number") {
            var remaining = Math.max(0, 5 - err.failedAttempts);
            setStatus(t("pinWrong") + (remaining > 0 ? " " + t("pinWrongAttempts") + remaining + "." : ""), true);
          } else {
            setStatus(t("pinWrong"), true);
          }
        } else if (err && err.status === 404) {
          pinSet = false;
          refreshUI();
          setStatus("Aucun PIN défini pour ce compte : définissez vos deux PIN d'abord.", true);
          focusFirstBox("new1");
        } else {
          setStatus(errMessage(err, "vérification des PIN"), true);
        }
      })
      .then(function () { setBusy(false); });
  }

  function resetPins() {
    var email = trim(els.resetEmail && els.resetEmail.value ? els.resetEmail.value : getEmail());
    if (!isEmail(email)) { setStatus(t("invalidEmail"), true); if (els.resetEmail) els.resetEmail.focus(); return; }
    setBusy(true);
    setStatus("");
    apiJSON("/api/pin/reset", { method: "POST", body: { email: email } })
      .then(function (res) {
        if (!res.ok || !res.data) throw serverError(res, "Réinitialisation impossible.");
        setStatus(t("resetOk"));
        pinSet = false;
        refreshUI();
      })
      .catch(function (err) {
        if (err && err.status === 404) setStatus("Aucun PIN défini pour ce compte : rien à réinitialiser.", true);
        else setStatus(errMessage(err, "réinitialisation"), true);
      })
      .then(function () { setBusy(false); });
  }

  function refreshStatus() {
    var email = getEmail();
    if (!email || !isLoggedIn()) return;
    apiJSON("/api/pin/status?email=" + encodeURIComponent(email), { method: "GET" })
      .then(function (res) {
        if (!res.ok || !res.data) {
          if (res.status === 401) { logoutLocal(); pinSet = false; refreshUI(); setStatus(t("loginFail"), true); }
          else if (res.status === 404) { pinSet = false; refreshUI(); }
          return;
        }
        pinSet = !!res.data.pin_set;
        if (res.data.locked && res.data.locked_until) showLock(res.data.locked_until);
        else hideLock();
        refreshUI();
      })
      .catch(function () { /* état indisponible : on garde l'état local */ });
  }

  /* ---------- élévation (step-up) pour une action sensible ---------- */
  function elevate(actionLabel) {
    if (!isLoggedIn()) {
      setStatus(t("loginFail"), true);
      return Promise.resolve(false);
    }
    if (!pinSet) {
      setStatus("Définissez d'abord vos deux PIN.", true);
      focusFirstBox("new1");
      return Promise.resolve(false);
    }
    if (isElevated()) return Promise.resolve(true);
    setStatus(t("elevatePrompt"));
    if (els.verifyPanel) els.verifyPanel.hidden = false;
    if (els.verifyCancel) els.verifyCancel.hidden = false;
    focusFirstBox("v1");
    // v1.1.0 : la boîte flottante s'ouvre d'elle-même quand une action
    // sensible exige les PIN (la section reste visible en repli).
    openModal(true);
    return new Promise(function (resolve) {
      elevateResolver = resolve;
    });
  }
  function cancelElevate() {
    if (elevateResolver) {
      var resolve = elevateResolver;
      elevateResolver = null;
      if (els.verifyCancel) els.verifyCancel.hidden = true;
      setStatus(t("elevateCancelled"), true);
      resolve(false);
    }
  }

  /* ---------- disponibilité serveur (sonde /api/health) ---------- */
  function probeServer() {
    setStatus(t("checking"));
    apiJSON("/api/health", { method: "GET" })
      .then(function (res) {
        if (res.ok && res.data && res.data.pin_enabled === true) {
          enabled = true;
          setStatus("");
        } else if (res.ok && res.data && typeof res.data.version === "string") {
          enabled = false;
          setStatus(t("notEnabled"), true);
        } else {
          enabled = false;
          setStatus(t("serverUnreachable"), true);
        }
        refreshUI();
        if (enabled && isLoggedIn()) refreshStatus();
      })
      .catch(function () {
        enabled = false;
        setStatus(t("serverUnreachable"), true);
        refreshUI();
      });
  }

  /* ---------- boîte flottante de vérification des 2 PIN (v1.1.0) ---------- */
  function modalBoxHTML(label, n) {
    var boxes = "";
    for (var i = 1; i <= 4; i++) {
      boxes += '<input class="fame-pin-box" type="password" inputmode="numeric" autocomplete="off" autocorrect="off" maxlength="1" pattern="[0-9]*" aria-label="' + label + ", chiffre " + i + ' sur 4">';
    }
    return '<p class="fame-pin-group-label">' + label + '</p>' +
      '<div class="fame-pin-group" role="group" aria-label="' + label + '" data-fame-pin-group="mv' + n + '">' + boxes + "</div>";
  }

  function applyModalLabels() {
    if (!modalEls) return;
    var title = document.getElementById("fame-pin-modal-title");
    if (title) title.textContent = t("modalTitle");
    var note = modalEls.dialog ? modalEls.dialog.querySelector(".fame-pin-note") : null;
    if (note) note.textContent = t("modalNote");
    if (modalEls.verifyBtn) modalEls.verifyBtn.textContent = t("modalVerify");
    if (modalEls.closeBtn) modalEls.closeBtn.textContent = t("modalClose");
    if (modalEls.trigger) modalEls.trigger.textContent = t("floatingVerify");
    if (modalEls.sectionBtn) modalEls.sectionBtn.textContent = t("openFloating");
  }

  function refreshTrigger() {
    if (!modalEls || !modalEls.trigger) return;
    modalEls.trigger.hidden = modalOpen || !isLoggedIn() || !pinSet || enabled === false;
  }

  function buildModal() {
    if (modalEls || !document.body) return;
    // CSS de la boîte (couleurs explicites : fond blanc, texte noir —
    // lisible sur les applis sombres comme claires, et sur mobile).
    if (!document.getElementById("fame-pin-modal-style")) {
      var style = document.createElement("style");
      style.id = "fame-pin-modal-style";
      style.textContent =
        "#fame-pin-modal-overlay{position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:9990;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box}" +
        "#fame-pin-modal-overlay[hidden]{display:none!important}" +
        ".fame-pin-modal{background:#fff;color:#111;border-radius:16px;max-width:360px;width:100%;padding:20px;box-sizing:border-box;box-shadow:0 12px 40px rgba(0,0,0,.35);max-height:calc(100vh - 32px);overflow-y:auto}" +
        ".fame-pin-modal h3{margin:0 0 6px;font-size:1.05rem}" +
        ".fame-pin-modal .fame-pin-note{margin:0 0 12px}" +
        ".fame-pin-modal .fame-pin-status{margin:10px 0 0}" +
        ".fame-pin-modal .fame-pin-status.error{color:#b3261e}" +
        ".fame-pin-modal-actions{display:flex;gap:8px;margin-top:14px;flex-wrap:wrap}" +
        "#fame-pin-modal-open{position:fixed;right:16px;bottom:16px;z-index:9980;padding:12px 18px;border-radius:999px;border:1px solid #111;background:#111;color:#fff;font:inherit;font-weight:700;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.3)}" +
        "#fame-pin-modal-open[hidden]{display:none!important}";
      document.head.appendChild(style);
    }
    var overlay = document.createElement("div");
    overlay.id = "fame-pin-modal-overlay";
    overlay.hidden = true;
    overlay.innerHTML =
      '<div class="fame-pin-modal" role="dialog" aria-modal="true" aria-labelledby="fame-pin-modal-title" data-fame-pin-panel="modal">' +
      '<h3 id="fame-pin-modal-title">' + t("modalTitle") + "</h3>" +
      '<p class="fame-pin-note">' + t("modalNote") + "</p>" +
      modalBoxHTML("PIN 1", 1) +
      modalBoxHTML("PIN 2", 2) +
      '<p class="fame-pin-status" id="fame-pin-modal-status" aria-live="polite"></p>' +
      '<div class="fame-pin-modal-actions">' +
      '<button class="fame-pin-btn fame-pin-btn-primary" type="button" id="fame-pin-modal-verify-btn">' + t("modalVerify") + "</button>" +
      '<button class="fame-pin-btn" type="button" id="fame-pin-modal-close-btn">' + t("modalClose") + "</button>" +
      "</div></div>";
    document.body.appendChild(overlay);
    var trigger = document.createElement("button");
    trigger.id = "fame-pin-modal-open";
    trigger.type = "button";
    trigger.hidden = true;
    trigger.textContent = t("floatingVerify");
    trigger.addEventListener("click", function () { openModal(false); });
    document.body.appendChild(trigger);
    modalEls = {
      overlay: overlay,
      dialog: overlay.firstElementChild || overlay.firstChild,
      status: document.getElementById("fame-pin-modal-status"),
      verifyBtn: document.getElementById("fame-pin-modal-verify-btn"),
      closeBtn: document.getElementById("fame-pin-modal-close-btn"),
      trigger: trigger,
      sectionBtn: null
    };
    wireGroup("mv1");
    wireGroup("mv2");
    modalEls.verifyBtn.addEventListener("click", modalVerify);
    modalEls.closeBtn.addEventListener("click", function () { closeModal(true); });
    overlay.addEventListener("click", function (ev) {
      if (ev.target === overlay) closeModal(true);
    });
    document.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape" && modalOpen) closeModal(true);
    });
    if (els.status) setModalStatus(els.status.textContent, els.status.className.indexOf("error") >= 0);
  }

  function openModal(fromElevate) {
    if (!modalEls) return false;
    if (!isLoggedIn()) { setStatus(t("loginFail"), true); return false; }
    if (!pinSet) {
      setStatus("Définissez d'abord vos deux PIN.", true);
      return false;
    }
    applyModalLabels();
    modalFromElevate = !!fromElevate;
    modalVerifying = false;
    clearGroup("mv1"); clearGroup("mv2");
    if (els.status) setModalStatus(els.status.textContent, els.status.className.indexOf("error") >= 0);
    modalEls.overlay.hidden = false;
    modalOpen = true;
    if (modalEls.trigger) modalEls.trigger.hidden = true;
    if (modalEls.verifyBtn) modalEls.verifyBtn.disabled = !!lockedUntil;
    focusFirstBox("mv1");
    return true;
  }

  function closeModal(cancel) {
    if (!modalEls || !modalOpen) return;
    modalOpen = false;
    modalVerifying = false;
    clearGroup("mv1"); clearGroup("mv2");
    setModalStatus("");
    modalEls.overlay.hidden = true;
    refreshTrigger();
    if (cancel && elevateResolver) cancelElevate();
  }

  function modalVerify() {
    if (!modalEls || !modalOpen) return;
    var pin1 = readGroup("mv1");
    var pin2 = readGroup("mv2");
    if (!isPin(pin1) || !isPin(pin2)) {
      setModalStatus(t("pinIncomplete"), true);
      var boxes = groupInputs("mv1").concat(groupInputs("mv2"));
      for (var i = 0; i < boxes.length; i++) {
        if (!boxes[i].value) { boxes[i].focus(); return; }
      }
      focusFirstBox("mv1");
      return;
    }
    // La boîte pilote la section : on recopie ses 8 chiffres dans les
    // groupes v1/v2 puis on appelle la vérification existante — mêmes
    // appels, mêmes sessions, mêmes verrouillages.
    var v1 = groupInputs("v1");
    var v2 = groupInputs("v2");
    if (v1.length < 4 || v2.length < 4) {
      setModalStatus(t("genericError"), true);
      return;
    }
    for (var j = 0; j < 4; j++) {
      v1[j].value = pin1.charAt(j);
      v2[j].value = pin2.charAt(j);
    }
    pin1 = wipe(pin1); pin2 = wipe(pin2);
    modalVerifying = true;
    verifyPins();
  }

  /* ---------- jeton WB1 : proposition masqué par défaut (staging) ----------
     Le bouton #wb1-token-toggle (ajouté dans wb1/index.html) bascule le
     champ jeton entre masqué et visible. La révélation gardée par
     re-vérification PIN (design § 12) attend le pont comptes email <->
     dossiers WB1, absent de v1.3.19 : en attendant, la bascule simple
     est la proposition en staging, à valider par Steve (D7). */
  function wireWb1TokenToggle() {
    var toggle = document.getElementById("wb1-token-toggle");
    var tokenInput = document.getElementById("wb1-token");
    if (!toggle || !tokenInput) return;
    toggle.addEventListener("click", function () {
      var shown = tokenInput.type === "text";
      tokenInput.type = shown ? "password" : "text";
      toggle.setAttribute("aria-pressed", shown ? "false" : "true");
      toggle.textContent = shown ? t("showToken") : t("hideToken");
      tokenInput.focus();
    });
  }

  /* ---------- montage ---------- */
  function init(options) {
    cfg = {
      app: (options && options.app) || "",
      portal: !!(options && options.portal)
    };
    var section = document.getElementById("fame-pin");
    if (!section) return;
    els = {
      status: document.getElementById("fame-pin-status"),
      serverNote: document.getElementById("fame-pin-server-note"),
      serverRetry: document.getElementById("fame-pin-server-retry"),
      accountPanel: document.getElementById("fame-pin-account"),
      formsPanel: document.getElementById("fame-pin-forms"),
      loggedInLine: document.getElementById("fame-pin-logged-in"),
      currentEmail: document.getElementById("fame-pin-current-email"),
      emailNew: document.getElementById("fame-pin-email-new"),
      passwordNew: document.getElementById("fame-pin-password-new"),
      passwordConfirm: document.getElementById("fame-pin-password-confirm"),
      createAccountBtn: document.getElementById("fame-pin-create-account-btn"),
      email: document.getElementById("fame-pin-email"),
      password: document.getElementById("fame-pin-password"),
      loginBtn: document.getElementById("fame-pin-login-btn"),
      logoutBtn: document.getElementById("fame-pin-logout-btn"),
      createPanel: document.getElementById("fame-pin-create"),
      currentPinsBlock: document.getElementById("fame-pin-current-pins"),
      setBtn: document.getElementById("fame-pin-set-btn"),
      verifyPanel: document.getElementById("fame-pin-verify"),
      verifyBtn: document.getElementById("fame-pin-verify-btn"),
      verifyCancel: document.getElementById("fame-pin-verify-cancel"),
      forgotBtn: document.getElementById("fame-pin-forgot-btn"),
      lockedPanel: document.getElementById("fame-pin-locked"),
      countdown: document.getElementById("fame-pin-countdown"),
      resetPanel: document.getElementById("fame-pin-reset"),
      resetAdminBlock: document.getElementById("fame-pin-reset-admin"),
      resetHint: document.getElementById("fame-pin-reset-hint"),
      resetEmail: document.getElementById("fame-pin-reset-email"),
      resetBtn: document.getElementById("fame-pin-reset-btn"),
      elevateBlock: document.getElementById("fame-pin-elevate"),
      elevateBtn: document.getElementById("fame-pin-elevate-btn")
    };
    ["new1", "new1c", "new2", "new2c", "cur1", "cur2", "v1", "v2"].forEach(wireGroup);
    wireKeypad("fame-pin-keypad-create", els.createPanel);
    wireKeypad("fame-pin-keypad-verify", els.verifyPanel);
    // v1.1.0 : boîte flottante + bouton d'ouverture dans la section.
    buildModal();
    if (els.verifyPanel && modalEls && !document.getElementById("fame-pin-open-modal-btn")) {
      var openBtn = document.createElement("button");
      openBtn.id = "fame-pin-open-modal-btn";
      openBtn.type = "button";
      openBtn.className = "fame-pin-btn";
      openBtn.textContent = t("openFloating");
      openBtn.addEventListener("click", function () { openModal(false); });
      var actions = els.verifyPanel.querySelector(".fame-pin-actions");
      if (actions) actions.appendChild(openBtn);
      else els.verifyPanel.appendChild(openBtn);
      modalEls.sectionBtn = openBtn;
    }
    if (els.createAccountBtn) els.createAccountBtn.addEventListener("click", createAccount);
    if (els.loginBtn) els.loginBtn.addEventListener("click", login);
    if (els.logoutBtn) els.logoutBtn.addEventListener("click", logout);
    if (els.setBtn) els.setBtn.addEventListener("click", setPins);
    if (els.verifyBtn) els.verifyBtn.addEventListener("click", verifyPins);
    if (els.verifyCancel) els.verifyCancel.addEventListener("click", cancelElevate);
    if (els.resetBtn) els.resetBtn.addEventListener("click", resetPins);
    if (els.forgotBtn) els.forgotBtn.addEventListener("click", function () {
      if (els.resetPanel) els.resetPanel.hidden = false;
      if (els.resetHint) setStatus(t("resetNeedsAdmin"));
      if (els.resetEmail && getEmail()) els.resetEmail.value = getEmail();
      if (els.resetPanel) els.resetPanel.scrollIntoView({ block: "nearest" });
    });
    if (els.elevateBtn) els.elevateBtn.addEventListener("click", function () {
      elevate("action sensible").then(function (ok) {
        if (ok) setStatus(t("elevateOk"));
      });
    });
    if (els.serverRetry) els.serverRetry.addEventListener("click", function () {
      enabled = null;
      probeServer();
    });
    if (els.password) els.password.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter") { ev.preventDefault(); login(); }
    });
    if (els.passwordNew) els.passwordNew.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter") { ev.preventDefault(); createAccount(); }
    });
    wireWb1TokenToggle();
    if (!isLoggedIn()) { logoutLocal(); }
    refreshUI();
    probeServer();
  }

  global.FamePin = {
    version: "1.1.0",
    init: init,
    openPinBox: openModal,
    closePinBox: closeModal,
    createAccount: createAccount,
    login: login,
    logout: logout,
    setPins: setPins,
    verifyPins: verifyPins,
    resetPins: resetPins,
    refreshStatus: refreshStatus,
    elevate: elevate,
    setExternalAuth: setExternalAuth,
    getEmail: getEmail,
    isLoggedIn: isLoggedIn,
    isElevated: isElevated,
    getStepUpToken: function () { return isElevated() ? readStored(STEPUP_KEY) : ""; },
    authHeaders: authHeaders
  };
})(window);
