# Chimère

Séparation de morceaux en pistes (voix, batterie, basse, reste) **entièrement dans le navigateur**,
puis, à terme, mixage de pistes de plusieurs morceaux. Cahier des charges : [docs/fiche-projet.md](docs/fiche-projet.md).

**État : étape 5, mashups.** Glissez un morceau, Chimère le sépare en entier, détecte son tempo et
sa tonalité (notation Camelot, corrigeables à la main), puis on écoute les pistes (solo, muet, volume),
on les exporte en WAV, et le morceau reste dans la bibliothèque locale. La vue *Mashups* place des
pistes de plusieurs morceaux sur une timeline, calées au même tempo et transposables vers une tonalité
compatible, puis exporte le mix en WAV. Les mashups sont enregistrés sur la machine et se rouvrent
depuis le panneau *Projets*. Le montage commence (étape 6) : annuler / rétablir, sélection multiple,
rogner, scinder, boucler, dupliquer, copier / coller, fusionner, figer en audio, automation du volume et
filtres passe-haut / passe-bas dessinés sur les clips, formes de fondu, limiteur du mix, raccourcis
clavier (touche ?).

## Confidentialité

- Les fichiers audio et les pistes ne quittent jamais votre machine.
- Le seul accès réseau tiers est le téléchargement du modèle depuis Hugging Face
  (`timcsy/demucs-web-onnx`, 181 Mo, une seule fois, puis mis en cache). Hugging Face voit
  donc votre adresse IP à ce moment-là.
- Les pistes séparées sont gardées dans le stockage du navigateur (IndexedDB), sur votre machine ;
  *Bibliothèque → Supprimer* les efface.
- Aucun cookie, aucune mesure d'audience.

## Usage légal

Utilisez des fichiers que vous possédez légitimement. Les pistes et mixes obtenus restent des
reproductions d'œuvres protégées : usage privé uniquement, sauf autorisation des ayants droit.

## Développement

Node.js ^20.19 ou ≥ 22.12.

```bash
npm install
npm run dev
```

Le serveur de dev envoie lui-même les en-têtes COOP/COEP. En production (GitHub Pages), le
service worker de Chimère (`src/sw.js`, généré au build) les ajoute ; la page se recharge une fois à
la première visite. Le même service worker garde l'application en cache : elle s'installe (menu du
navigateur, ou *Réglages → Application*) et s'ouvre hors ligne. Séparer hors ligne demande en plus
que le modèle ait été téléchargé une fois. Une nouvelle version s'annonce dans la barre latérale
(*Recharger*). Les icônes sont dessinées par `npm run icons`.

Déploiement : activer *Settings → Pages → Source : GitHub Actions* ; chaque push sur `main` déploie.

## Licence

Chimère est un logiciel libre sous licence [GNU AGPL v3](LICENSE) ou toute version ultérieure.
Si vous modifiez l'application et la mettez à disposition sur un réseau, vous devez en publier
le code source modifié.

## Crédits

- Modèle HTDemucs (Demucs v4, Meta AI), MIT ; export ONNX et STFT JS par
  [demucs-web](https://github.com/timcsy/demucs-web), MIT.
- [ONNX Runtime Web](https://github.com/microsoft/onnxruntime), MIT.
- [coi-serviceworker](https://github.com/gzuidhof/coi-serviceworker), MIT : méthode reprise dans `src/sw.js`.
- [Signalsmith Stretch](https://signalsmith-audio.co.uk/code/stretch/) (calage du tempo et de la tonalité), MIT.
- Police [Inter](https://rsms.me/inter/), OFL-1.1, auto-hébergée.
