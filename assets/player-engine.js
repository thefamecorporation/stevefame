/* ============================================================================
   Lecteur 45 tours — moteur audio du portail Steve Fame
   ----------------------------------------------------------------------------
   Rôle : lire les MP3 remasterisés de la discographie, en écoute gratuite,
   dans l'ordre chronologique de la playlist. Le TÉLÉCHARGEMENT reste payant
   (0,50 $ CA) : ce script ne touche à aucun bouton .mini-dl, à aucun prix
   et à aucun gestionnaire existant du site.

   Intégration (agent intégration) :
     1. Copier ce fichier dans assets/ du dépôt stevefame, puis ajouter
        avant </body> :  <script src="assets/player-engine.js" defer></script>
     2. Copier la playlist dans assets/lecteur-playlist.json (chemin par
        défaut ci-dessous), OU définir avant le script :
        window.LECTEUR_PLAYLIST_URL = 'assets/lecteur-playlist.json';
        OU fournir les données directement :
        window.LECTEUR_PLAYLIST = { "titres": [ ... ] };
     3. La section #lecteur (DOM livré par l'agent design) doit exister ;
        sans elle, ce script ne fait rien et ne plante pas.

   Données attendues (playlist.json) :
     { "genere_le": "...", "total": N, "jouables": N, "non_jouables": N,
       "titres": [{ "titre", "album", "annee", "date_album", "pochette",
                    "mid", "mp3_url", "jouable", "ecoute_url",
                    "ecoute_label", "audit" }] }
   Seuls les titres jouables, avec une mp3_url du Worker, entrent dans la
   file. L'élément <audio> ne reçoit JAMAIS d'autre src (jamais YouTube,
   Audiomack, SoundCloud ni QQ Music en src audio).

   Conventions du site reprises ici : var / fonctions déclarées, IIFE,
   isEn() quand elle existe, chaînage de showSection / setLang comme les
   autres scripts, règle « un seul son à la fois ».

   Appel par titre (exigence Steve 2026-12-03) : window.Lecteur45Tours
   .chargerTitreParMid(mid) et .jouerTitreParIndexPlaylist(index)
   affichent la section lecteur AVANT de lancer la lecture (le chaînage
   showSection met en pause : l'ordre inverse couperait la lecture).
   Entrée par URL : ?titre=<titre ou mid>, ?mid=<mid> ou #lecteur-<mid>
   (le ?titre= accepte le NOM du titre — insensible à la casse, aux
   accents et aux espaces — ou un mid) ; autoplay tentée, titre chargé
   en pause si le navigateur la bloque.
   Voir le contrat : fame-qa/lecteur-45-tours/contrat-appel-par-titre.md

   Lecture aléatoire automatique (exigence Steve 2026-12-03 18:42) :
   chaque cycle = toute la file des jouables, mélangée (Fisher-Yates),
   chaque titre exactement une fois par cycle, enchaînement automatique
   (ended) ; nouveau mélange seulement à la fin du cycle, avec règle
   de jonction (le premier titre du nouveau cycle n'est jamais le
   dernier joué du précédent). Précédent / Suivant parcourent l'ordre
   mélangé du cycle. Un titre choisi explicitement (clic, Écouter,
   jouerTitre) est retiré du reste du cycle s'il y était. Le compteur
   affiche la position dans le cycle (Titre X / N) et #lecteur-mode
   le mode « Lecture aléatoire automatique ». #lecteur-etat affiche
   « En lecture » pendant la lecture, « En pause » sinon.
   Titres jumeaux (même chanson sur deux albums, même mid / même
   mp3_url) : la file garde les deux entrées (compteur = 279 titres),
   mais quand l'une joue, l'autre est retirée du reste du cycle —
   la même chanson ne s'entend jamais deux fois dans un cycle.
   ========================================================================== */
(function () {

  /* --- Constantes -------------------------------------------------------- */
  var URL_WORKER_MP3 = 'https://fame-server.thastevefame.workers.dev/mp3/';
  var URL_PLAYLIST_DEFAUT = 'assets/lecteur-playlist.json';
  var SEUIL_RETOUR_DEBUT_S = 3; /* « Précédent » : au-delà de 3 s, on
                                   revient au début du titre en cours. */
  var SYMBOLE_LECTURE = '\u25B6'; /* ▶ */
  var SYMBOLE_PAUSE = '\u275A\u275A'; /* ❚❚ */

  /* --- État -------------------------------------------------------------- */
  var file = [];            /* file de lecture : titres jouables uniquement */
  var totalPlaylist = 0;    /* nombre de titres dans la playlist complète */
  var playlistComplete = []; /* playlist complète (jouables + non jouables),
                                indexée comme playlist.json, pour la
                                résolution par mid / par index playlist */
  var midEnAttente = null;   /* demande mise en file avant le chargement
                                de la playlist (entrée par URL ou appel
                                précoce) : valeur brute (mid ou titre),
                                traitée dans appliquerPlaylist dès que les
                                données arrivent */
  var resteCycle = [];      /* file indices (positions dans « file ») pas
                                encore joués dans le cycle en cours, dans
                                l'ordre mélangé ; chaque titre y entre
                                exactement une fois par cycle */
  var historiqueCycle = []; /* file indices joués dans le cycle en cours,
                                dans l'ordre, le titre en cours en dernier
                                (navigation Précédent) */
  var dernierJoue = -1;     /* file index du dernier titre démarré
                                (règle de jonction entre cycles) */
  var indexCourant = -1;    /* position dans « file » (-1 = rien chargé) */
  var titresEnEchec = {};   /* mid -> true : titres dont le MP3 n'a pas chargé */
  var echecsConsecutifs = 0;
  var messageTemporaireTimer = null;

  /* --- Références DOM (toutes optionnelles : le moteur survit à un DOM
         partiel, il se contente d'ignorer l'élément absent) ---------------- */
  var section = null, audio = null, vinyle = null;
  var btnPrev = null, btnPlay = null, btnNext = null;
  var imgPochette = null, elTitre = null, elAlbum = null;
  var barre = null, barreRemplissage = null, elTemps = null;
  var inputVolume = null, liste = null, elCompte = null, elMode = null,
    elEtat = null;

  /* --- Petits outils ------------------------------------------------------ */
  function estEn() {
    if (typeof isEn === 'function') return isEn();
    return (document.documentElement.lang || 'fr') === 'en';
  }

  function texte(fr, en) { return estEn() ? en : fr; }

  /* Formate une durée en secondes en « m:ss ». Sans durée connue, on
     n'invente rien : « –:–– » pour le total, « 0:00 » pour l'écoulé. */
  function formaterDuree(secondes, inconnu) {
    if (!isFinite(secondes) || secondes == null || secondes < 0) {
      return inconnu || '0:00';
    }
    var s = Math.floor(secondes);
    var minutes = Math.floor(s / 60);
    var reste = s % 60;
    return minutes + ':' + (reste < 10 ? '0' : '') + reste;
  }

  function estUrlWorkerMp3(url) {
    return typeof url === 'string' &&
      url.indexOf(URL_WORKER_MP3) === 0 &&
      url.slice(URL_WORKER_MP3.length).length > 0;
  }

  /* --- Construction de la file ------------------------------------------- */
  /* Ne garde que les titres jouables avec une vraie URL Worker, dans
     l'ordre de la playlist. UNE entrée par titre de la discographie :
     un même mid présent sur deux albums (même chanson, même mp3_url)
     garde ses deux entrées — le compteur compte 279 titres. La
     non-répétition est assurée autrement : quand l'une des deux
     entrées joue, l'autre est retirée du reste du cycle
     (retirerJumeauxDuReste), donc la même chanson ne s'entend
     jamais deux fois dans un cycle. */
  function construireFile(donnees) {
    var titres = (donnees && donnees.titres) || [];
    var resultat = [];
    var i, t;
    totalPlaylist = titres.length;
    for (i = 0; i < titres.length; i++) {
      t = titres[i];
      if (!t || t.jouable !== true) continue;
      if (!estUrlWorkerMp3(t.mp3_url)) continue;
      /* On garde l'index d'origine : la liste HTML utilise data-index
         sur la playlist complète, pas sur la file. */
      t._indexPlaylist = i;
      resultat.push(t);
    }
    return resultat;
  }

  function titreParMid(mid) {
    var i;
    for (i = 0; i < file.length; i++) {
      if (file[i].mid === mid) return i;
    }
    return -1;
  }

  /* Index (0-based) d'un titre dans la playlist complète, première
     occurrence ; -1 si le mid est absent de la playlist. (Certains mids
     existent en double dans la playlist : la file n'en garde que le
     premier, comme construireFile.) */
  function indexPlaylistParMid(mid) {
    var i;
    for (i = 0; i < playlistComplete.length; i++) {
      if (playlistComplete[i] && playlistComplete[i].mid === mid) return i;
    }
    return -1;
  }

  /* Normalisation d'un nom de titre pour la recherche par titre :
     insensible à la casse, aux accents et aux espaces superflus. */
  function normaliserTitre(s) {
    var n = String(s || '');
    if (n.normalize) n = n.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return n.toLowerCase().replace(/\s+/g, ' ').replace(/^ | $/g, '');
  }

  /* Index dans la file du premier titre jouable dont le nom correspond
     (après normalisation) ; -1 si absent. */
  function titreParTitre(nom) {
    var cible = normaliserTitre(nom);
    var i;
    if (!cible) return -1;
    for (i = 0; i < file.length; i++) {
      if (normaliserTitre(file[i].titre) === cible) return i;
    }
    return -1;
  }

  /* Index dans la playlist complète du premier titre dont le nom
     correspond (après normalisation) ; -1 si absent. */
  function indexPlaylistParTitre(nom) {
    var cible = normaliserTitre(nom);
    var i;
    if (!cible) return -1;
    for (i = 0; i < playlistComplete.length; i++) {
      var t = playlistComplete[i];
      if (t && normaliserTitre(t.titre) === cible) return i;
    }
    return -1;
  }

  /* La valeur (mid ou titre) correspond-elle à un titre connu de la
     playlist, jouable ou non ? (Pour l'entrée par URL mise en file.) */
  function demandeConnue(valeur) {
    if (typeof valeur !== 'string' || !valeur) return false;
    return titreParMid(valeur) !== -1 || titreParTitre(valeur) !== -1 ||
      indexPlaylistParMid(valeur) !== -1 ||
      indexPlaylistParTitre(valeur) !== -1;
  }

  /* Titre présent mais non jouable : section lecteur + ligne surlignée
     + message neutre, sans lancer de lecture. */
  function signalerNonJouable(indexPlaylist) {
    afficherSectionLecteur();
    surlignerLigneParIndexPlaylist(indexPlaylist);
    afficherMessageTemporaire(texte(
      'Ce titre n’est pas encore disponible en écoute gratuite dans le lecteur — utilisez son lien « Écouter » externe.',
      'This track is not yet available for free listening in the player — use its external “Listen” link.'));
  }

  /* 'jouable' | 'non-jouable' | 'inconnu' | 'en-attente' (playlist pas
     encore chargée : on ne peut pas décider). */
  function statutParMid(mid) {
    if (!playlistComplete.length && !file.length) return 'en-attente';
    if (titreParMid(mid) !== -1) return 'jouable';
    if (indexPlaylistParMid(mid) !== -1) return 'non-jouable';
    return 'inconnu';
  }

  /* Affiche la section lecteur. ORDRE CRITIQUE : showSection est
     chaînée (pause du lecteur au changement de section, arrêt des
     mini-lecteurs et des vidéos officielles) — on l'appelle TOUJOURS
     AVANT de charger / lancer un titre, jamais après, sinon le
     chaînage couperait la lecture qui vient de démarrer. Le chaînage
     est synchrone : une fois showSection revenue, plus rien ne met
     le lecteur en pause. */
  function afficherSectionLecteur() {
    if (typeof window.showSection === 'function') {
      try { window.showSection('lecteur'); } catch (e) {}
    }
  }

  /* Surligne la ligne d'un titre non jouable (par son index dans la
     playlist complète) sans toucher à l'audio. */
  function surlignerLigneParIndexPlaylist(indexPlaylist) {
    if (!liste) return;
    var lignes = liste.querySelectorAll('.lecteur-piste');
    var i;
    for (i = 0; i < lignes.length; i++) {
      var ligne = lignes[i];
      var estCible = String(ligne.getAttribute('data-index')) ===
        String(indexPlaylist);
      ligne.classList.toggle('en-cours', estCible);
      if (estCible) ligne.setAttribute('aria-current', 'true');
      else ligne.removeAttribute('aria-current');
    }
  }

  /* --- Affichage ---------------------------------------------------------- */
  function afficherTitreCourant() {
    var t = file[indexCourant];
    if (!t) return;
    if (elTitre) elTitre.textContent = t.titre || '';
    if (elAlbum) {
      var album = t.album || '';
      if (t.annee) album += ' (' + t.annee + ')';
      elAlbum.textContent = album;
    }
    if (imgPochette) {
      if (t.pochette) {
        imgPochette.src = t.pochette;
        imgPochette.alt = (t.titre || '') + ' — ' + (t.album || '');
        imgPochette.style.display = '';
      } else {
        /* Aucune pochette fournie : on masque l'image plutôt que
           d'inventer une pochette. */
        imgPochette.removeAttribute('src');
        imgPochette.alt = '';
        imgPochette.style.display = 'none';
      }
    }
  }

  /* Ligne de mode (#lecteur-mode, ajoutée au HTML). */
  function afficherMode() {
    if (!elMode) return;
    elMode.textContent = texte(
      'Lecture aléatoire automatique',
      'Automatic shuffle play');
  }

  /* Libellé d'état (#lecteur-etat) : « En lecture » pendant la
     lecture, « En pause » seulement quand le lecteur est réellement
     en pause. Appelé à chaque changement d'état de lecture, jamais
     depuis le texte statique du HTML. */
  function mettreAJourEtat(enLecture) {
    if (!elEtat) return;
    elEtat.textContent = enLecture ?
      texte('En lecture', 'Playing') :
      texte('En pause', 'Paused');
  }

  function rafraichirCompteur() {
    afficherMode();
    if (!elCompte) return;
    if (!file.length) {
      elCompte.textContent = texte(
        'Aucun titre à écouter pour le moment.',
        'No tracks to listen to right now.');
      return;
    }
    /* Position dans le cycle : titres consommés = file moins reste.
       Rien chargé = 0 ; titre en cours = déjà retiré du reste. */
    var positionCycle = indexCourant < 0 ? 0 :
      (file.length - resteCycle.length);
    var position = texte('Titre ', 'Track ') + positionCycle +
      texte(' sur ', ' of ') + file.length + ' — ';
    elCompte.textContent = position +
      file.length + texte(' titre(s) jouable(s) sur ', ' playable track(s) out of ') +
      totalPlaylist + texte(' au total.', ' in total.');
  }

  /* Message neutre affiché quelques secondes dans le compteur, puis
     retour au compteur normal. Sert aux échecs de lecture. */
  function afficherMessageTemporaire(message) {
    if (!elCompte) return;
    if (messageTemporaireTimer) clearTimeout(messageTemporaireTimer);
    elCompte.textContent = message;
    messageTemporaireTimer = setTimeout(function () {
      messageTemporaireTimer = null;
      rafraichirCompteur();
    }, 4000);
  }

  function afficherTemps() {
    if (!elTemps || !audio) return;
    elTemps.textContent =
      formaterDuree(audio.currentTime || 0) + ' / ' +
      formaterDuree(audio.duration, '–:––');
    if (barreRemplissage && isFinite(audio.duration) && audio.duration > 0) {
      barreRemplissage.style.width =
        Math.min(100, (audio.currentTime / audio.duration) * 100) + '%';
    } else if (barreRemplissage) {
      barreRemplissage.style.width = '0%';
    }
  }

  function mettreAJourBoutonLecture(enLecture) {
    if (btnPlay) {
      btnPlay.textContent = enLecture ? SYMBOLE_PAUSE : SYMBOLE_LECTURE;
      btnPlay.setAttribute('aria-label', enLecture ?
        texte('Pause', 'Pause') : texte('Lecture', 'Play'));
    }
    if (vinyle) vinyle.classList.toggle('playing', !!enLecture);
    mettreAJourEtat(enLecture);
  }

  /* Surligne la ligne en cours dans la liste (classe + aria-current). */
  function surlignerLigneEnCours() {
    if (!liste) return;
    var lignes = liste.querySelectorAll('.lecteur-piste');
    var t = file[indexCourant];
    var i;
    for (i = 0; i < lignes.length; i++) {
      var ligne = lignes[i];
      var estCourante = !!t &&
        (String(ligne.getAttribute('data-index')) === String(t._indexPlaylist) ||
         (t.mid && ligne.getAttribute('data-mid') === t.mid));
      ligne.classList.toggle('en-cours', estCourante);
      if (estCourante) ligne.setAttribute('aria-current', 'true');
      else ligne.removeAttribute('aria-current');
    }
  }

  /* --- Lecture ------------------------------------------------------------ */
  /* Charge un titre de la file (sans forcément le lancer) puis, si
     « lancer » est vrai, démarre la lecture. */
  function chargerTitre(indexFile, lancer) {
    if (!audio || indexFile < 0 || indexFile >= file.length) return false;
    var t = file[indexFile];
    indexCourant = indexFile;
    /* Sécurité : <audio> ne reçoit que des URL du Worker. */
    if (!estUrlWorkerMp3(t.mp3_url)) return false;
    if (audio.getAttribute('src') !== t.mp3_url) {
      audio.src = t.mp3_url;
      try { audio.load(); } catch (e) { /* certains navigateurs refusent
        load() sans geste : la lecture reste possible au clic suivant */ }
    }
    afficherTitreCourant();
    surlignerLigneEnCours();
    rafraichirCompteur();
    afficherTemps();
    if (lancer) lancerLecture();
    return true;
  }

  /* --- Appel par titre ----------------------------------------------------- */
  /* Entrée d'appel pour les boutons « Écouter » de la discographie (et
     de la section R3R) : le mid est le champ « mid » de playlist.json
     (mid QQ de 14 caractères, ou clé slug comme 'diviser').
     - JOUABLE : showSection('lecteur') PUIS charger + lancer, true.
     - NON JOUABLE mais présent : showSection + ligne surlignée
       (.en-cours), sans lancer de lecture, false — l'appelant garde
       alors le lien Écouter externe.
     - INCONNU : ne rien faire (ni section, ni surlignage), false.
     - Playlist pas encore chargée : mise en file (midEnAttente),
       traitée dans appliquerPlaylist ; retour false en attendant. */
  function chargerTitreParMid(mid) {
    if (typeof mid !== 'string' || !mid) return false;
    var statut = statutParMid(mid);
    if (statut === 'en-attente') {
      midEnAttente = mid;
      return false;
    }
    if (statut === 'inconnu') return false;
    if (statut === 'jouable') {
      afficherSectionLecteur();
      return choisirTitre(titreParMid(mid));
    }
    signalerNonJouable(indexPlaylistParMid(mid));
    return false;
  }

  /* Même contrat que chargerTitreParMid, mais par NOM de titre
     (insensible à la casse, aux accents et aux espaces). Pour les
     boutons et liens qui n'ont que le nom, pas le mid. */
  function chargerTitreParTitre(nom) {
    if (typeof nom !== 'string' || !nom) return false;
    if (!playlistComplete.length && !file.length) {
      midEnAttente = nom;
      return false;
    }
    var f = titreParTitre(nom);
    if (f !== -1) {
      afficherSectionLecteur();
      return choisirTitre(f);
    }
    var p = indexPlaylistParTitre(nom);
    if (p !== -1) {
      signalerNonJouable(p);
      return false;
    }
    return false;
  }

  /* Entrée par URL (?titre=, ?mid=, #lecteur-) : la valeur est lue
     d'abord comme un mid, puis comme un nom de titre. Même contrat
     que chargerTitreParMid (jouable → lecture ; non jouable →
     section + surlignage + message ; inconnu → rien). */
  function chargerTitreDemande(valeur) {
    if (typeof valeur !== 'string' || !valeur) return false;
    if (!playlistComplete.length && !file.length) {
      midEnAttente = valeur;
      return false;
    }
    var f = titreParMid(valeur);
    if (f !== -1) {
      afficherSectionLecteur();
      return choisirTitre(f);
    }
    f = titreParTitre(valeur);
    if (f !== -1) {
      afficherSectionLecteur();
      return choisirTitre(f);
    }
    var p = indexPlaylistParMid(valeur);
    if (p !== -1) {
      signalerNonJouable(p);
      return false;
    }
    p = indexPlaylistParTitre(valeur);
    if (p !== -1) {
      signalerNonJouable(p);
      return false;
    }
    return false;
  }

  /* Index 0–534 dans playlist.json (pas dans la file des jouables) :
     c'est la seule adresse des 23 titres à mid null (dont 3 jouables,
     adressés par leur clé slug en mp3_url, ex. fugeela-remix.mp3).
     Même contrat de retour que chargerTitreParMid. */
  function jouerTitreParIndexPlaylist(index) {
    if (typeof index !== 'number' || isNaN(index) ||
        index < 0 || index >= playlistComplete.length) return false;
    var t = playlistComplete[index];
    if (!t) return false;
    if (t.mid) return chargerTitreParMid(t.mid);
    var i;
    for (i = 0; i < file.length; i++) {
      if (file[i]._indexPlaylist === index) {
        afficherSectionLecteur();
        return choisirTitre(i);
      }
    }
    signalerNonJouable(index);
    return false;
  }

  /* --- Cycle aléatoire ----------------------------------------------------- */
  /* Fisher-Yates : mélange en place, chaque permutation équiprobable. */
  function melangerFisherYates(tableau) {
    var i, j, tmp;
    for (i = tableau.length - 1; i > 0; i--) {
      j = Math.floor(Math.random() * (i + 1));
      tmp = tableau[i]; tableau[i] = tableau[j]; tableau[j] = tmp;
    }
    return tableau;
  }

  /* Nouveau cycle : toute la file mélangée, chaque titre une fois.
     Jonction : le premier titre du nouveau cycle n'est jamais le
     dernier joué du cycle précédent — si c'est le cas, on l'échange
     avec la 2e position. (File d'un seul titre : répétition
     inévitable, aucun échange possible.) */
  function demarrerNouveauCycle() {
    var tous = [];
    var i;
    for (i = 0; i < file.length; i++) tous.push(i);
    melangerFisherYates(tous);
    if (dernierJoue !== -1 && tous.length > 1 && tous[0] === dernierJoue) {
      var tmp = tous[0]; tous[0] = tous[1]; tous[1] = tmp;
    }
    resteCycle = tous;
    historiqueCycle = [];
  }

  /* Retire du reste du cycle les autres entrées du même titre (même
     mp3_url — même chanson sur deux albums) : la même chanson ne
     s'entend jamais deux fois dans un cycle, même si la discographie
     la liste deux fois. */
  function retirerJumeauxDuReste(indexFile) {
    var t = file[indexFile];
    var i;
    if (!t || !t.mp3_url) return;
    for (i = resteCycle.length - 1; i >= 0; i--) {
      if (resteCycle[i] === indexFile) continue;
      var autre = file[resteCycle[i]];
      if (autre && autre.mp3_url === t.mp3_url) resteCycle.splice(i, 1);
    }
  }

  /* Démarre un titre dans le cadre du cycle (avance normale ou choix
     explicite déjà retiré du reste) : historique + dernier joué, puis
     chargement / lecture. */
  function jouerTitreCycle(indexFile, lancer) {
    dernierJoue = indexFile;
    historiqueCycle.push(indexFile);
    retirerJumeauxDuReste(indexFile);
    return chargerTitre(indexFile, lancer);
  }

  /* Choix explicite d'un titre (clic sur une ligne, bouton Écouter,
     jouerTitre, chargerTitreParMid) : le titre est marqué CONSOMMÉ —
     retiré du reste du cycle s'il y était, pour ne pas être réentendu
     plus tard dans le même cycle. S'il a déjà été joué dans ce cycle,
     il joue quand même sur demande, sans être réinséré dans le reste :
     après sa fin, la lecture reprend l'ordre mélangé restant. */
  function choisirTitre(indexFile) {
    if (indexFile < 0 || indexFile >= file.length) return false;
    var p = resteCycle.indexOf(indexFile);
    if (p !== -1) resteCycle.splice(p, 1);
    return jouerTitreCycle(indexFile, true);
  }

  function lancerLecture() {
    if (!audio || indexCourant < 0) return;
    /* Règle du site « un seul son à la fois » : arrêter les autres
       lecteurs (mini-lecteurs, vidéos officielles) avant de jouer. On
       ne touche à aucun bouton : on ne fait que mettre en pause. */
    if (typeof stopActivePlayer === 'function') {
      try { stopActivePlayer(); } catch (e) {}
    }
    if (typeof muteAllOfficialVideos === 'function') {
      try { muteAllOfficialVideos(); } catch (e) {}
    }
    var dlBox = document.getElementById('dl-list');
    if (dlBox) {
      dlBox.querySelectorAll('audio').forEach(function (a) {
        if (a !== audio) { try { a.pause(); } catch (e) {} }
      });
    }
    var promesse = null;
    try { promesse = audio.play(); } catch (e) { promesse = null; }
    if (promesse && promesse.catch) {
      /* Refus de lecture (ex. politique d'autoplay) : ce n'est pas une
         erreur de fichier, on revient simplement à l'état pause sans
         avancer au titre suivant. */
      promesse.catch(function () { mettreAJourBoutonLecture(false); });
    }
  }

  function basculerLecturePause() {
    if (!audio || !file.length) return;
    if (indexCourant < 0) {
      /* Rien chargé : on démarre le cycle par son premier titre. */
      if (!resteCycle.length) demarrerNouveauCycle();
      if (resteCycle.length) jouerTitreCycle(resteCycle.shift(), true);
      return;
    }
    if (audio.paused) lancerLecture();
    else { try { audio.pause(); } catch (e) {} }
  }

  function titrePrecedent() {
    if (!audio || !file.length || indexCourant < 0) return;
    if (audio.currentTime > SEUIL_RETOUR_DEBUT_S) {
      /* Déjà bien avancé : on revient au début du titre en cours. */
      try { audio.currentTime = 0; } catch (e) {}
      afficherTemps();
      return;
    }
    /* Titre précédent du cycle (historique). Le titre interrompu,
       pas terminé, retourne en tête du reste : il sera rejoué plus
       tard dans le cycle, sans doublon. Au début du cycle (ou sans
       historique) : retour au début du titre en cours. */
    if (historiqueCycle.length >= 2) {
      var courant = historiqueCycle.pop();
      resteCycle.unshift(courant);
      var precedent = historiqueCycle[historiqueCycle.length - 1];
      dernierJoue = precedent;
      chargerTitre(precedent, true);
      return;
    }
    try { audio.currentTime = 0; } catch (e) {}
    afficherTemps();
  }

  function titreSuivant(lancementAuto) {
    if (!audio || !file.length) return;
    /* Rien chargé : on démarre le cycle par son premier titre. */
    if (indexCourant < 0) {
      if (!resteCycle.length) demarrerNouveauCycle();
      if (resteCycle.length) jouerTitreCycle(resteCycle.shift(), true);
      return;
    }
    /* Fin du cycle : nouveau mélange (règle de jonction) et on
       continue — la lecture ne s'arrête plus en fin de file. */
    if (!resteCycle.length) demarrerNouveauCycle();
    if (resteCycle.length) {
      jouerTitreCycle(resteCycle.shift(), lancementAuto !== false);
    }
  }

  /* Fin de file : arrêt propre — pause, retour à 0:00, vinyle immobile,
     titre affiché conservé. */
  function arreterFinDeFile() {
    if (!audio) return;
    try { audio.pause(); } catch (e) {}
    try { audio.currentTime = 0; } catch (e) {}
    mettreAJourBoutonLecture(false);
    afficherTemps();
  }

  /* --- Robustesse : titres en échec --------------------------------------- */
  /* Clé d'un titre en échec : son mid, ou son mp3_url pour les titres à
     mid null (3 jouables à clé slug) — sinon un titre sans mid ne
     serait jamais exclu des reprises après erreur. */
  function cleTitreEnEchec(t) {
    if (!t) return 'idx:?';
    if (t.mid) return t.mid;
    if (t.mp3_url) return t.mp3_url;
    return 'idx:' + t._indexPlaylist;
  }

  function marquerTitreEnEchec(t) {
    if (!t) return;
    titresEnEchec[cleTitreEnEchec(t)] = true;
    if (liste && t.mid) {
      var ligne = liste.querySelector('.lecteur-piste[data-mid="' + t.mid + '"]');
      if (ligne) ligne.classList.add('en-erreur');
    }
    if (liste) {
      var ligneIndex = liste.querySelector(
        '.lecteur-piste[data-index="' + t._indexPlaylist + '"]');
      if (ligneIndex) ligneIndex.classList.add('en-erreur');
    }
  }

  /* Passe au prochain titre lisible de l'ordre mélangé restant (en
     sautant les titres en échec) ; cycle épuisé = nouveau mélange,
     puis on réessaie une fois. S'il n'y en a plus, arrêt propre +
     message neutre. */
  function passerAuTitreSuivantApresEchec() {
    echecsConsecutifs++;
    if (echecsConsecutifs >= file.length) {
      arreterFinDeFile();
      afficherMessageTemporaire(texte(
        'Lecture impossible pour le moment.',
        'Playback unavailable right now.'));
      return;
    }
    var essais = 0;
    while (essais < 2) {
      essais++;
      while (resteCycle.length) {
        var suivant = resteCycle.shift();
        if (!titresEnEchec[cleTitreEnEchec(file[suivant])]) {
          jouerTitreCycle(suivant, true);
          return;
        }
      }
      demarrerNouveauCycle();
    }
    arreterFinDeFile();
    afficherMessageTemporaire(texte(
      'Lecture impossible pour le moment.',
      'Playback unavailable right now.'));
  }

  function gererErreurAudio() {
    var t = file[indexCourant];
    if (!t || !audio || !audio.getAttribute('src')) return;
    /* Ignorer une erreur sans src (audio jamais chargé) : rien à passer. */
    marquerTitreEnEchec(t);
    afficherMessageTemporaire(texte(
      'Ce titre n’a pas pu être lu, passage au suivant…',
      'This track could not be played, moving to the next one…'));
    passerAuTitreSuivantApresEchec();
  }

  /* --- Recherche dans la file depuis un clic sur la liste ------------------ */
  /* La ligne porte data-index (index dans la playlist complète) et,
     si le design l'a prévu, data-mid. Le mid gagne : il survit à tout
     réordonnancement de la liste. */
  function indexFileDepuisLigne(ligne) {
    if (!ligne) return -1;
    var mid = ligne.getAttribute('data-mid');
    if (mid) {
      var parMid = titreParMid(mid);
      if (parMid !== -1) return parMid;
    }
    var idx = parseInt(ligne.getAttribute('data-index'), 10);
    if (isNaN(idx)) return -1;
    var i;
    for (i = 0; i < file.length; i++) {
      if (file[i]._indexPlaylist === idx) return i;
    }
    /* Dernier recours : data-index vu comme position dans la file
       (si le design a numéroté les lignes jouables de 0 à N). */
    if (idx >= 0 && idx < file.length) return idx;
    return -1;
  }

  /* --- Branchement des événements ----------------------------------------- */
  function brancherEvenements() {
    if (btnPlay) btnPlay.addEventListener('click', basculerLecturePause);
    if (btnPrev) btnPrev.addEventListener('click', function () { titrePrecedent(); });
    if (btnNext) btnNext.addEventListener('click', function () { titreSuivant(true); });

    if (liste) {
      liste.addEventListener('click', function (e) {
        var ligne = e.target.closest
          ? e.target.closest('.lecteur-piste')
          : null;
        if (!ligne || !liste.contains(ligne)) return;
        /* Un lien ou un bouton dans la ligne garde son comportement
           normal (ex. lien « Écouter » externe) : on ne le détourne pas. */
        if (e.target.closest && e.target.closest('a, button')) return;
        if (ligne.classList.contains('non-jouable')) return;
        var idx = indexFileDepuisLigne(ligne);
        if (idx !== -1) choisirTitre(idx);
      });
    }

    if (barre) {
      if (!barre.hasAttribute('tabindex')) barre.setAttribute('tabindex', '0');
      if (!barre.hasAttribute('role')) barre.setAttribute('role', 'slider');
      barre.addEventListener('click', function (e) {
        if (!audio || !isFinite(audio.duration) || audio.duration <= 0) return;
        var rect = barre.getBoundingClientRect();
        if (!rect || rect.width <= 0) return;
        var ratio = (e.clientX - rect.left) / rect.width;
        ratio = Math.max(0, Math.min(1, ratio));
        try { audio.currentTime = ratio * audio.duration; } catch (err) {}
        afficherTemps();
      });
    }

    if (inputVolume) {
      /* Le volume initial vient du DOM (attribut value, 0 à 1). */
      var v0 = parseFloat(inputVolume.value);
      if (audio && isFinite(v0)) audio.volume = Math.max(0, Math.min(1, v0));
      inputVolume.addEventListener('input', function () {
        if (!audio) return;
        var v = parseFloat(inputVolume.value);
        if (isFinite(v)) audio.volume = Math.max(0, Math.min(1, v));
      });
    }

    if (audio) {
      audio.addEventListener('play', function () { mettreAJourBoutonLecture(true); });
      audio.addEventListener('pause', function () { mettreAJourBoutonLecture(false); });
      audio.addEventListener('timeupdate', afficherTemps);
      audio.addEventListener('loadedmetadata', afficherTemps);
      audio.addEventListener('durationchange', afficherTemps);
      audio.addEventListener('playing', function () { echecsConsecutifs = 0; });
      audio.addEventListener('ended', function () { titreSuivant(true); });
      audio.addEventListener('error', gererErreurAudio);
    }

    /* Pause du lecteur quand un autre <audio> de la page démarre
       (règle « un seul son à la fois », comme la liste de téléchargement).
       L'événement « play » ne remonte pas : on l'écoute en capture. */
    document.addEventListener('play', function (e) {
      if (!audio || e.target === audio) return;
      if (!audio.paused) { try { audio.pause(); } catch (err) {} }
    }, true);

    /* Changement de section : arrêter le lecteur, comme les autres
       lecteurs du site (chaînage, sans redéfinir showSection). */
    if (typeof window.showSection === 'function') {
      var _showSection = window.showSection;
      window.showSection = function (id) {
        if (audio && !audio.paused) { try { audio.pause(); } catch (e) {} }
        _showSection(id);
      };
    }

    /* Bascule FR/EN : rafraîchir les textes dynamiques du lecteur. */
    if (typeof setLang === 'function') {
      var _setLang = setLang;
      setLang = function (l) {
        _setLang(l);
        rafraichirCompteur();
        afficherTemps();
        /* _setLang remet le libellé d'état sur son texte statique :
           on réapplique l'état réel (lecture ou pause). */
        mettreAJourBoutonLecture(!!(audio && !audio.paused));
      };
    }
  }

  /* --- Chargement de la playlist ------------------------------------------ */
  /* Ordre des sources : données déjà en page, puis URL configurée
     (attribut data-playlist de la section, ou window.LECTEUR_PLAYLIST_URL),
     puis chemin par défaut. En cas d'échec partout : message neutre, pas
     de plantage, commandes désactivées. */
  function chargerPlaylist() {
    if (window.LECTEUR_PLAYLIST && window.LECTEUR_PLAYLIST.titres) {
      appliquerPlaylist(window.LECTEUR_PLAYLIST);
      return;
    }
    if (typeof fetch !== 'function') { appliquerPlaylist(null); return; }
    var urls = [];
    var u;
    if (section && section.getAttribute('data-playlist')) {
      urls.push(section.getAttribute('data-playlist'));
    }
    if (window.LECTEUR_PLAYLIST_URL) urls.push(window.LECTEUR_PLAYLIST_URL);
    urls.push(URL_PLAYLIST_DEFAUT);
    var essais = [];
    for (var i = 0; i < urls.length; i++) {
      if (urls[i] && essais.indexOf(urls[i]) === -1) essais.push(urls[i]);
    }
    var rang = 0;
    function essayerSuivant() {
      if (rang >= essais.length) { appliquerPlaylist(null); return; }
      u = essais[rang++];
      fetch(u).then(function (reponse) {
        if (!reponse.ok) throw new Error('playlist introuvable : ' + u);
        return reponse.json();
      }).then(function (donnees) {
        if (!donnees || !donnees.titres) throw new Error('playlist sans titres');
        appliquerPlaylist(donnees);
      }).catch(function () { essayerSuivant(); });
    }
    essayerSuivant();
  }

  /* --- Mise en place ------------------------------------------------------- */
  function desactiverCommandes() {
    [btnPrev, btnPlay, btnNext].forEach(function (b) {
      if (b) b.disabled = true;
    });
    if (inputVolume) inputVolume.disabled = true;
  }

  function appliquerPlaylist(donnees) {
    playlistComplete = (donnees && donnees.titres) || [];
    file = construireFile(donnees);
    indexCourant = -1;
    if (!file.length) {
      /* Playlist vide ou absente : message neutre, commandes
         désactivées, lecteur inutilisable mais page intacte. */
      rafraichirCompteur();
      desactiverCommandes();
      mettreAJourBoutonLecture(false);
      if (elTemps) elTemps.textContent = '0:00 / –:––';
      if (barreRemplissage) barreRemplissage.style.width = '0%';
      return;
    }
    /* Le cycle démarre au chargement : toute la file mélangée. */
    demarrerNouveauCycle();
    rafraichirCompteur();
    /* Titre demandé avant le chargement de la playlist (entrée par URL
       ou appel précoce) : on le traite maintenant ; inconnu = on
       l'ignore et on continue le chargement normal (premier titre
       du cycle pré-chargé). Non jouable = section + message déjà
       affichés, sans pré-chargement. */
    if (midEnAttente) {
      var demande = midEnAttente;
      midEnAttente = null;
      if (chargerTitreDemande(demande)) return;
      if (demandeConnue(demande)) return;
    }
    /* Pré-chargement du premier titre du cycle (métadonnées seulement,
       sans lecture) pour afficher sa durée totale dès l'arrivée. */
    if (resteCycle.length) jouerTitreCycle(resteCycle.shift(), false);
  }

  /* --- Entrée par URL ------------------------------------------------------ */
  /* ?titre=<titre ou mid>, ?mid=<mid> ou #lecteur-<mid> (lien depuis
     une autre page, ex. portail R3R). La valeur est lue d'abord comme
     un mid, puis comme un nom de titre. La playlist se charge en
     asynchrone : si elle n'est pas encore là, la demande est mise en
     file (midEnAttente) et appliquerPlaylist la traite à l'arrivée.
     Autoplay : on tente la lecture ; si le navigateur la bloque (pas
     de geste utilisateur), le titre reste CHARGÉ et en pause (vinyle
     prêt, l'utilisateur appuie sur lecture) — jamais un autre titre
     à la place, jamais de plantage (lancerLecture avale déjà le
     refus de play()). */
  function valeurDepuisUrl() {
    var q = null;
    try {
      if (typeof URLSearchParams === 'function') {
        var params = new URLSearchParams(window.location.search || '');
        q = params.get('titre') || params.get('mid');
      } else {
        var m = (window.location.search || '')
          .match(/[?&](?:titre|mid)=([^&#]*)/);
        if (m) q = decodeURIComponent(m[1]);
      }
      if (q && q.indexOf('lecteur-') === 0) q = q.slice('lecteur-'.length);
      if (q) return q;
      var h = (window.location.hash || '').replace(/^#/, '');
      if (h.indexOf('lecteur-') === 0) {
        var mh = h.slice('lecteur-'.length);
        if (mh) return decodeURIComponent(mh);
      }
    } catch (e) {}
    return null;
  }

  function traiterEntreeUrl() {
    var valeur = valeurDepuisUrl();
    if (!valeur) return;
    chargerTitreDemande(valeur);
  }

  function initialiser() {
    section = document.getElementById('lecteur');
    if (!section) return; /* section absente : rien à faire, sans erreur */
    audio = document.getElementById('lecteur-audio');
    vinyle = document.getElementById('lecteur-vinyle');
    btnPrev = document.getElementById('lecteur-prev');
    btnPlay = document.getElementById('lecteur-play');
    btnNext = document.getElementById('lecteur-next');
    imgPochette = document.getElementById('lecteur-pochette');
    elTitre = document.getElementById('lecteur-titre');
    elAlbum = document.getElementById('lecteur-album');
    barre = document.getElementById('lecteur-progress');
    barreRemplissage = document.getElementById('lecteur-progress-barre');
    elTemps = document.getElementById('lecteur-temps');
    inputVolume = document.getElementById('lecteur-volume');
    liste = document.getElementById('lecteur-liste');
    elCompte = document.getElementById('lecteur-compte');
    elMode = document.getElementById('lecteur-mode');
    elEtat = document.getElementById('lecteur-etat');
    if (!audio) return; /* sans <audio>, pas de lecteur possible */
    brancherEvenements();
    /* État initial explicite : bouton ▶, vinyle immobile, « En pause ». */
    mettreAJourBoutonLecture(false);
    chargerPlaylist();
    traiterEntreeUrl();
  }

  /* API publique (pour l'agent intégration et les tests) : */
  window.Lecteur45Tours = {
    initialiser: initialiser,
    appliquerPlaylist: appliquerPlaylist,
    jouerTitre: function (indexFile) { return choisirTitre(indexFile); },
    chargerTitreParMid: chargerTitreParMid,
    chargerTitreParTitre: chargerTitreParTitre,
    jouerTitreParIndexPlaylist: jouerTitreParIndexPlaylist,
    basculerLecturePause: basculerLecturePause,
    titrePrecedent: titrePrecedent,
    titreSuivant: function () { titreSuivant(true); },
    etat: function () {
      var t = file[indexCourant];
      return {
        position: indexCourant + 1,
        jouables: file.length,
        total: totalPlaylist,
        titreCourant: t ? t.titre : null,
        albumCourant: t ? t.album : null,
        enLecture: !!(audio && !audio.paused),
        aleatoire: true,
        positionCycle: indexCourant < 0 ? 0 : (file.length - resteCycle.length),
        restantsCycle: resteCycle.length,
        titresEnEchec: Object.keys(titresEnEchec)
      };
    }
  };

  /* Démarrage : immédiat si le DOM est prêt, sinon à DOMContentLoaded.
     Le script est prévu pour être chargé avec « defer » en fin de page. */
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialiser);
  } else {
    initialiser();
  }

})();
