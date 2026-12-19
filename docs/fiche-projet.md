# Fiche projet — Appli de séparation de pistes et de bootlegs

25 nov. 2026 · Thomas · nom du projet : **Chimère** (dépôt `chimere`)

## Objet et périmètre

Une application web statique, hébergée sur GitHub Pages, qui sépare un morceau en pistes (voix, batterie, basse, reste) puis permet de mixer plusieurs morceaux entre eux pour produire des bootlegs. Tout le traitement se fait dans le navigateur : aucun fichier audio n'est envoyé à un serveur.

- **Usage** : domestique, un seul utilisateur, sans compte ni base de données.
- **Hébergement** : dépôt public sur github.io. Le code est public ; les morceaux et les pistes restent sur la machine de l'utilisateur.
- **Nom** : **Chimère** (dépôt et identifiants : `chimere`). Comme la créature faite de morceaux d'animaux, un bootleg est fait de morceaux de chansons. Le logo doit être propre au projet (piste : une silhouette faite de formes d'onde aux couleurs des pistes).
- **Hors périmètre** : partage en ligne des créations, bibliothèque de morceaux hébergée, collaboration, application mobile native.

Conséquence structurante : GitHub Pages ne sert que des fichiers statiques. La séparation repose donc sur un modèle exécuté côté client (ONNX Runtime Web avec WebGPU, repli WebAssembly), et non sur un serveur Python.

## Fonctionnalités par version

Le MVP sépare et fait écouter ; la V2 ajoute le mixage multi-morceaux ; la V3 ajoute l'édition fine. Chaque version doit être utilisable seule.

### MVP — Séparer et écouter

- [x] Import par glisser-déposer (MP3, WAV, FLAC, M4A) et décodage via Web Audio, rééchantillonné à 44,1 kHz
- [x] Séparation en 4 pistes (voix, batterie, basse, reste) avec barre de progression, dans un Web Worker
- [x] Lecteur multipiste : forme d'onde, lecture synchronisée, solo / muet / volume par piste
- [x] Export de chaque piste en WAV, et d'un « instrumental » (tout sauf la voix)
- [x] Cache local des pistes (IndexedDB, en int16) pour ne pas recalculer un morceau déjà séparé ; `navigator.storage.persist()`
- [x] Détection WebGPU et message clair si le navigateur passe en mode lent (WASM)

### V2 — Mixer plusieurs morceaux

- [ ] Bibliothèque locale des morceaux séparés (liste, recherche, suppression)
- [x] Analyse automatique : tempo (BPM), tonalité, notation Camelot pour repérer les tonalités compatibles
- [x] Projet de mashup : une timeline où l'on place des pistes issues de morceaux différents (ex. voix de A sur instrumental de B)
- [x] Calage du tempo (time-stretch) et transposition (pitch-shift) par piste, sans changer l'autre paramètre — pré-calculés dans un Worker à chaque changement, puis lus comme des buffers ordinaires
- [x] Grille de mesures et magnétisme sur les temps ; décalage manuel fin
- [x] Volume, panoramique, fondus d'entrée et de sortie par clip
- [x] Export du mix en WAV (rendu hors temps réel)
- [ ] Export MP3 (option, non fait)
- [x] Sauvegarde du projet (JSON + références aux pistes en cache), réouverture

### V3 — Édition fine

- [x] Annuler / rétablir, sélection multiple, raccourcis clavier
- [x] Découpe, duplication et boucle de clips
- [x] Fusion de clips et figeage d'une sélection ou d'une ligne en audio
- [x] Automation simple du volume et filtre passe-haut / passe-bas (effet de transition DJ), formes de fondu, limiteur
- [ ] Modèle 6 pistes (ajout guitare et piano) en option
- [x] Application installable hors ligne (PWA)

## Architecture technique

Une seule page en JavaScript vanilla (modules ES, Vite pour le build), qui confie le calcul lourd à des Web Workers et le son à la Web Audio API.

Le modèle est le seul élément téléchargé ; les morceaux et les pistes ne quittent jamais la machine.

Versions et licences vérifiées le 25 nov. 2026 (registre npm, cartes Hugging Face).

| Fonction | Brique | Version | Licence | Remarque |
|---|---|---|---|---|
| Inférence | onnxruntime-web | 1.31.1 | MIT | Contient WebGPU (JSEP) et WASM |
| Modèle | HTDemucs 4 pistes, `timcsy/demucs-web-onnx`, fichier `htdemucs_embedded.onnx` | commit `92e33df6` | Code demucs-web MIT ; poids Demucs MIT (licence non indiquée sur le dépôt Hugging Face) | 181 Mo, fp32. Entrées : forme d'onde + spectrogramme ; sorties : branche temporelle + branche fréquentielle. Fenêtre fixe de 343 980 échantillons (7,8 s) |
| STFT / iSTFT | demucs-web (npm) | 1.0.2 | MIT | Fonctions `prepareModelInput`, `standaloneMask`, `standaloneIspec` |
| Écartés | `StemSplitio/htdemucs-onnx` (forme d'onde seule, 166 Mo) | commit `d54ed9eb` | MIT | Ne se charge pas dans onnxruntime-web 1.31 (`std::bad_alloc`, en fp16 comme en fp32) |
| Alternative WebGPU | `monteslu/htdemucs-web-onnx` (21 morceaux, précision mixte) | — | MIT | À essayer si le modèle retenu est trop lent ou échoue en WebGPU |
| Isolation cross-origin et hors ligne | Service worker maison (`src/sw.js`) | — | — | Ajoute COOP/COEP (pour SharedArrayBuffer sur GitHub Pages, méthode de coi-serviceworker 0.1.7, MIT, utilisé jusqu'à l'étape 7.1) et met l'application en cache. Un seul service worker par portée : les deux rôles sont réunis |
| Build | Vite | 8.3.8 | MIT | Node ^20.19 ou ≥ 22.12 |
| Tempo et tonalité | Code maison (`src/analysis.js`) | — | — | Retenu à l'étape 4 : aucune dépendance, ne lie pas la licence du dépôt. essentia.js 0.1.3 (AGPL-3.0) a servi d'arbitre lors des tests, sans être livré |
| Time-stretch / pitch | signalsmith-stretch | 1.3.2 | MIT | Retenu à l'étape 5.2 : rendu hors temps réel dans un OfflineAudioContext (≈ 30× le temps réel). Écartés : rubberband-wasm 3.3.0 (texte GPL v2 sans « ou ultérieure », compatibilité AGPL douteuse), @echogarden/rubberband-wasm (GPL-2.0-only, incompatible), rubberband-web (2022, non maintenu) |
| Police | Inter (variable), @fontsource-variable/inter | 5.3.0 | OFL-1.1 | Auto-hébergée, chiffres tabulaires |
| Formes d'onde | wavesurfer.js | 8.1.1 | BSD-3-Clause | Ou rendu canvas maison pour la timeline |
| Lecture et mixage | Web Audio API | natif | — | Rendu final via OfflineAudioContext |
| Export | WAV maison ; MP3 via lamejs 1.2.1 ou @breezystack/lamejs 1.2.7 | — | LGPL-3.0 | WAV d'abord, MP3 en option |
| Stockage | idb-keyval 6.3.0 + Cache API pour le modèle | — | Apache-2.0 / natif | Le modèle n'est téléchargé qu'une fois |

**Licence du dépôt** : **AGPL-3.0 ou ultérieure**, choisie le 25 nov. 2026 (fichier `LICENSE`). Toutes les briques du tableau sont compatibles ; Rubber Band (GPL) est donc utilisable pour le time-stretch.

### Points techniques à traiter dès le départ

1. **Taille du modèle** : GitHub refuse les fichiers de plus de 100 Mo et Pages n'est pas fait pour servir de gros binaires. Le modèle (181 Mo) est chargé depuis Hugging Face (CORS vérifié : `access-control-allow-origin: *` sur le CDN), à une révision figée, puis mis en cache via la Cache API. Les fichiers joints aux releases GitHub ne renvoient pas d'en-têtes CORS : ils ne sont pas utilisables.
2. **Isolation cross-origin** : le WASM multithread exige SharedArrayBuffer, donc les en-têtes COOP/COEP, que GitHub Pages ne permet pas de définir. Contournement : coi-serviceworker (rechargement de la page à la première visite). Le chemin WebGPU n'en dépend pas.
   **Constat du 25 nov. 2026** : l'isolation fonctionne, mais ONNX Runtime en WASM multithread se bloque à la création de session dès qu'il tourne dans un Worker (Chromium 156, y compris en mode `proxy` d'ORT). Le mode WASM tourne donc sur 1 thread par défaut (environ ×3,7 le temps réel, soit environ 15 min pour 4 min de musique) ; `?threads=N` permet de réessayer sur d'autres navigateurs. Dans la page principale, 8 threads ne font que doubler la vitesse et figent l'interface. Le WebGPU devient donc indispensable pour un usage confortable.
   **Constat du 25 nov. 2026 (WebGPU)** : sur la machine cible (GTX 1060, pilote NVIDIA 580, Ubuntu, Wayland), la session WebGPU renvoyait des pistes entièrement nulles, sans erreur, d'où une voix presque absente. Cause : Chrome lancé avec `--use-angle=vulkan --ozone-platform=wayland` (réglages faits pour la vidéo), combinaison que Chrome déclare incompatible. Lancé sans ces options, WebGPU donne le même résultat que WASM (écart < 1 % par piste). Parades gardées : chaque fenêtre est contrôlée (la somme des pistes doit redonner l'entrée) et un échec relance la séparation en WASM ; le prologue de normalisation du graphe est forcé sur CPU (méthode de `monteslu/htdemucs-web-onnx`, sans effet prouvé ici) ; Réglages → *Diagnostic WebGPU* compare les deux modes.
3. **Mémoire** : un morceau de 4 minutes en 44,1 kHz stéréo fait environ 85 Mo en float32, et 4 pistes en font 4 fois plus. Le modèle travaille par fenêtres de 7,8 s avec recouvrement de 25 % et fondu triangulaire ; stocker les pistes en int16.
4. **Fréquence d'échantillonnage** : le modèle attend du 44,1 kHz ; décoder via un `OfflineAudioContext` à 44 100 Hz.
5. **WebGPU sous Linux** : activé tardivement par défaut dans Chrome ; tester sur la machine cible dès l'étape 1. Firefox et Safari ont livré WebGPU en 2025.

## Design

L'interface reprend les codes des applis de streaming musical (thème sombre, barre latérale, lecteur en pied de page, cartes arrondies), avec une identité propre : ni logo, ni nom, ni couleurs de marque d'un service existant, puisque le site est public.

- **Structure** : barre latérale gauche (Bibliothèque, Séparer, Mashups, Réglages) ; zone centrale ; lecteur fixe en bas, avec lecture/pause, position, volume général.
- **Couleurs** : fond quasi noir, surfaces gris anthracite en deux niveaux, texte blanc cassé et gris moyen ; une seule couleur d'accent vive, choisie pour le projet, réservée aux actions et à l'élément en cours de lecture.
- **Pistes** : une couleur fixe par type de piste (voix, batterie, basse, reste), reprise partout : formes d'onde, pastilles, clips de la timeline.
- **Typographie** : une sans-serif géométrique libre (Inter, Manrope ou Plus Jakarta Sans), auto-hébergée, titres en gras, chiffres tabulaires pour BPM et minutage.
- **Composants** : cartes de morceau à coins arrondis (pochette ou dégradé généré, titre, BPM, tonalité) ; boutons ronds pour la lecture ; puces pour les tonalités compatibles.
- **Vue Mashup** : timeline horizontale pleine largeur, une piste par ligne, en-tête de piste à gauche (nom, solo, muet, volume), règle des mesures en haut.

## Contraintes, risques et points juridiques

| Risque | Effet | Parade |
|---|---|---|
| Navigateur sans WebGPU | Séparation en WASM beaucoup plus lente | Afficher une estimation de durée ; indiquer les navigateurs compatibles |
| Mémoire saturée sur un long morceau | Onglet qui plante | Traitement par fenêtres, libération des buffers, limite de durée affichée |
| Détection BPM ou tonalité erronée | Calage faux (demi ou double tempo) | Valeur modifiable à la main, boutons ×2 et ÷2, tap tempo |
| Artefacts de time-stretch sur la voix | Son métallique au-delà de quelques pourcents | Indiquer l'écart de tempo ; préréglages de qualité du calage (Signalsmith) ; Rubber Band écarté pour sa licence |
| Synchronisation de la lecture | Dérive entre pistes | Tout programmer sur l'horloge AudioContext, jamais sur setTimeout |
| Licence AGPL d'essentia.js | Contamine la licence du dépôt | Publier le projet sous AGPL, ou remplacer la brique |

### Points juridiques

- L'outil est neutre : le code public ne contient ni ne diffuse aucune œuvre, et le traitement reste local.
- Les pistes séparées et les bootlegs restent des reproductions et des adaptations d'œuvres protégées. La copie privée (CPI, art. L122-5) couvre les reproductions faites à partir d'une **source licite** et réservées à l'usage privé ; l'application aux transformations est discutée, mais le risque pratique d'un usage strictement privé est nul. Publier un mix suppose des autorisations.
- L'outil s'applique aux fichiers que l'utilisateur possède légitimement. Capturer un flux de streaming n'est pas une source licite, et contourner une mesure technique de protection est sanctionné (CPI, art. L335-3-1).
- Ne pas livrer de morceau sous droits dans le dépôt : utiliser un titre sous licence libre (Creative Commons) pour les tests et la démo.
- Pas de cookie ni de mesure d'audience. Le seul tiers contacté est Hugging Face, au téléchargement du modèle (qui voit donc l'adresse IP) ; le mentionner dans le README. Polices auto-hébergées.

## Plan de travail

Sept étapes, chacune livrée et testée à l'oreille avant la suivante.

1. **Preuve de faisabilité** : page minimale qui charge le modèle depuis Hugging Face, sépare un extrait de 30 s et joue la voix seule ; déployée sur GitHub Pages pour vérifier WebGPU, coi-serviceworker et les temps de calcul. Comparer à l'oreille avec Demucs natif sur le même extrait.
   *Validée le 25 nov. 2026* : déployée sur GitHub Pages ; WebGPU (GTX 1060, Chrome sans options de lancement) donne le même résultat que WASM ; sur un extrait de 30 s, les pistes de Chimère sont identiques à celles de Demucs natif (≥ 58 dB par piste) et sonnent pareil. Les artefacts restants sont ceux du modèle `htdemucs`.
2. **Squelette et design** : layout sombre (barre latérale, zone centrale, lecteur bas), variables CSS, routage simple entre les vues.
   *Fait le 25 nov. 2026* : routage par ancre (`#/separer`…), lecteur bas (lecture/pause, position, volume général, barre d'espace), police Inter, logo en formes d'onde ; Bibliothèque et Mashups sont des vues vides en attendant les étapes 3 et 5.
3. **MVP complet** : import, séparation dans un Worker, lecteur multipiste, export WAV, cache IndexedDB. Tester le décodage M4A sous Firefox Linux.
   *Livré et validé à l'écoute le 25 nov. 2026 (Chrome, WebGPU, morceau entier)* : séparation du morceau entier (temps restant, annulation, modèle chargé dès le dépôt du fichier), vue des pistes (forme d'onde, solo, muet, volume, clic pour se placer), export WAV 16 bits par piste et de l'instrumental (encodage dans un Worker), bibliothèque IndexedDB en int16 (original + 4 pistes, environ 42 Mo par piste pour 4 min) ; un fichier déjà séparé s'ouvre sans recalcul. Reste : tester le M4A sous Firefox Linux.
4. **Analyse** : BPM, tonalité, Camelot, correction manuelle.
   *Livrée et validée à l'écoute le 25 nov. 2026* : analyse maison sans dépendance, lancée après la séparation dans un Worker (environ 1 s). Tempo mesuré sur la batterie séparée (flux spectral, autocorrélation en peigne, a priori centré sur 120 BPM) ; tonalité sur basse + reste (chroma, profils de Krumhansl). Correction à la main : saisie, ×2, ÷2, tap tempo, choix de la tonalité, retour aux valeurs détectées ; valeurs gardées dans la bibliothèque. Contrôle contre essentia sur 6 morceaux : 5 d'accord à 0,6 BPM près et même tonalité. Limites connues : extraits courts peu fiables ; au-delà de 160 BPM, le tempo peut sortir à moitié (bouton ×2).
5. **Mashup** : timeline, placement des pistes, time-stretch et pitch-shift, mixage, export du mix, sauvegarde du projet.
   Découpée en trois livraisons. *5.1, timeline (25 nov. 2026)* : pistes de la bibliothèque à glisser (ou cliquer) sur une timeline en mesures, magnétisme mesure / temps / libre (Alt), déplacement des clips entre lignes, solo / muet / volume par ligne, volume, panoramique, fondus et décalage fin (±10 ms) par clip, tempo du projet repris du premier morceau, alerte quand le tempo d'un clip diffère, sauvegarde automatique du projet en cours. Les clips jouent encore à leur vitesse d'origine. *5.2, calage (25 nov. 2026)* : chaque clip suit le tempo du projet (en double ou demi-temps si c'est plus proche), transposition de −12 à +12 demi-tons, tonalité de référence du projet et bouton « Suggérer » vers la plus petite transposition compatible (Camelot) ; versions calées pré-calculées par Signalsmith Stretch (MIT) dans un OfflineAudioContext, puis lues comme des buffers ordinaires ; alerte au-delà de 8 % d'écart ; option « Garder le timbre » (correction des formants) à la transposition, et cinq préréglages de qualité du calage (Standard, Dense, Voix, Court, Tonal) comparés à l'oreille sur une voix : pas de différence nette, *Standard* reste le défaut. *5.3, export et projets (25 nov. 2026)* : export du mix en WAV 16 bits, rendu dans un OfflineAudioContext avec le même graphe que la lecture (fondus, panoramique, volume, solo et muet des lignes ; le volume général du lecteur ne compte pas), puis encodé dans le Worker ; un mix dont la crête dépasse −0,2 dBFS est baissé d'un bloc plutôt que d'écrêter, et l'écart est affiché. Panneau « Projets » : liste des mashups enregistrés (tempo, nombre de clips, date), ouverture, duplication, suppression, nouveau mashup. MP3 laissé de côté (lamejs est LGPL, à ajouter si besoin).
6. **Montage** : outils d'édition de la timeline, en quatre livraisons. *6.1, socle (13 déc. 2026)* : annuler / rétablir (Ctrl+Z, Ctrl+Maj+Z ou Ctrl+Y, boutons ↶ ↷) sur toutes les modifications du projet, par instantanés JSON en mémoire (200 pas, remis à zéro à l'ouverture d'un projet ; les gestes répétés, comme un curseur de volume ou des flèches, forment un seul pas) ; sélection multiple (Maj ou Ctrl + clic, rectangle sur un vide, Ctrl+A, Échap) ; déplacement groupé à la souris et au clavier (flèches : pas de la grille, Maj : une mesure, Alt : 10 ms ; ↑ ↓ : ligne) ; l'inspecteur applique ses réglages à tous les clips sélectionnés ; Espace, Début, + et − ; aide des raccourcis (?). *6.2, découpe (13 déc. 2026)* : rogner un clip en tirant ses bords (magnétisme, Alt : libre ; le début rogné garde l'audio en place, jamais au-delà de la source) ; boucler en tirant la poignée ↻ (coin haut droit) : copies bout à bout, la dernière raccourcie ; scinder à la tête de lecture (S, la sélection ou sinon tous les clips touchés, sans fondu à la coupe : lecture continue) ; dupliquer à la suite (Ctrl+D) ; copier, couper, coller à la tête de lecture (Ctrl+C, X, V, presse-papiers interne, d'un projet à l'autre) ; l'inspecteur indique l'extrait du morceau utilisé. *6.3, fusion et figeage (13 déc. 2026)* : fusionner (J) recolle les morceaux d'un même clip (même source, même ligne, mêmes réglages, alignés sur la source), en comblant un trou éventuel ; figer (F, ou bouton F d'une ligne) rend la sélection hors temps réel avec ses propres réglages (calage, transposition, volume, panoramique, fondus ; pas le volume, le solo ni le muet de la ligne), l'enregistre dans la bibliothèque comme « audio figé » (une seule piste, marquée au tempo et à la tonalité du projet pour suivre leurs changements) et la remplace par un clip sur la plus haute de ses lignes ; un rendu qui dépasse −0,2 dBFS est baissé pour le stockage int16 et compensé par le volume du clip. Le résultat exporté est identique à l'échantillon près. Dans la bibliothèque, un audio figé s'exporte en WAV ; annuler le figeage dans le mashup ne le supprime pas de la bibliothèque. *6.4, automation et limiteur (19 déc. 2026)* : mode d'édition (sélecteur *Édition*, touche A : clips, volume, passe-haut, passe-bas) où un clic sur un clip ajoute un point de la courbe et le tire (Maj : à la verticale), Alt + clic ou double-clic le supprime ; les points sont placés dans le temps de la source, donc suivent l'audio quand le clip est rogné, scindé ou bouclé (deux clips ne fusionnent que si leurs automations sont identiques). Volume : ×0 à ×1, multiplié par le volume et les fondus du clip ; filtres : 20 Hz à 20 kHz sur une échelle logarithmique, Butterworth 12 dB/oct, rampes exponentielles entre les points ; l'inspecteur règle aussi un filtre fixe (un seul point) et efface l'automation. Formes de fondu : linéaire, puissance constante (fondus enchaînés), lente, en S, suivies par 16 segments. Limiteur du mix final (case *Limiteur*, actif par défaut) : limiteur à anticipation de 5 ms, plafond −1 dBFS, relâchement 150 ms, sans saut de gain ; le même code tourne dans un AudioWorklet à l'écoute (réduction de gain affichée) et dans le worker d'encodage à l'export, latence compensée. Vérifié dans le navigateur intégré : filtre et automation mesurés sur un bruit blanc, export d'un signal à +6 dB plafonné à −1 dBFS avec la partie calme inchangée.
7. **Finitions** : PWA hors ligne, tests sur Chrome, Edge, Firefox et Safari. En deux livraisons. *7.1, PWA (19 déc. 2026)* : manifeste, icônes (dessinées par `scripts/make-icons.js`, sans dépendance, dont une icône « maskable » et une pour iOS), installation (bouton dans *Réglages → Application* quand le navigateur le propose, sinon son menu). Un service worker unique remplace coi-serviceworker : il ajoute les en-têtes COOP/COEP et sert l'application depuis le cache. Le plugin `serviceWorker` de `vite.config.js` y inscrit la liste des fichiers du build et une version tirée de leur contenu ; les fichiers sont mis en cache à l'installation, sauf le WASM d'ONNX Runtime (30 Mo), mis en cache juste après. Une nouvelle version s'installe en arrière-plan et attend : la barre latérale propose *Recharger*, puis l'ancien cache est supprimé (jamais celui du modèle). *Réglages → Application* indique la version et l'état du cache. Vérifié dans le navigateur intégré, servi sans en-têtes comme sur GitHub Pages : un seul rechargement à la première visite puis isolation active ; serveur arrêté, l'application s'ouvre (avec `?threads=2`) et le WASM est servi depuis le cache ; nouveau build : annonce, rechargement, ancien cache supprimé. *7.2, compatibilité* : essais sur Edge, Firefox et Safari (dont le décodage M4A sous Firefox Linux).

## Sources

- demucs-web : https://github.com/timcsy/demucs-web
- demucs-onnx (intégration navigateur) : https://stemsplit.github.io/demucs-onnx/browser/
- Modèle retenu : https://huggingface.co/timcsy/demucs-web-onnx
- Modèle écarté : https://huggingface.co/StemSplitio/htdemucs-onnx
- Export WebGPU en précision mixte : https://huggingface.co/monteslu/htdemucs-web-onnx
- essentia.js (AGPL-3.0) : https://mtg.github.io/essentia.js/
