# Checklist de soumission — DoctoBook

À garder ouvert dans une seconde fenêtre. Tout ce qui est en bloc se colle tel quel.
Le détail et les explications sont dans [PUBLISHING.md](PUBLISHING.md).

## Avant de commencer

- [ ] `./build.sh` a tourné — `dist/doctobook-chrome.zip` et `dist/doctobook-firefox.zip`
- [x] URL publique de la politique de confidentialité — à coller dans les deux formulaires :
      `https://github.com/Miawousha/book1doc/blob/main/extension/PRIVACY.md`
- [ ] Une capture d'écran **1280×800** de l'extension en action (à faire vous-même :
      chargez l'extension, ouvrez une recherche, `⌘⇧4` puis espace)
- [ ] Connecté avec **le compte qui doit posséder l'extension** — un seul publisher
      par compte Google, à vie

---

## 1 · Firefox (gratuit, ~15 min, commencez par là)

- [ ] <https://addons.mozilla.org/developers/> → créer le compte
- [ ] *Submit a New Add-on* → **On this site**
- [ ] Téléverser `dist/doctobook-firefox.zip`
- [ ] Plateformes : **Firefox** uniquement
- [ ] Notes pour la revue :

```
Le code source est fourni tel quel : aucun bundler, aucune minification.
L'extension ne s'active que sur www.doctolib.fr/search*, n'utilise aucun serveur
distant, ne collecte aucune donnée et ne réserve aucun rendez-vous. Elle lit les
motifs de consultation publics d'un praticien pour indiquer lesquels sont ouverts
aux nouveaux patients, information que la page de résultats n'affiche pas.
```

- [ ] Code source : <https://github.com/Miawousha/book1doc> (dépôt public, MIT)
- [ ] Coller la fiche (section 3), soumettre

## 2 · Chrome Web Store (5 $, ~30 min)

- [ ] <https://chrome.google.com/webstore/devconsole> → payer les 5 $
- [ ] **Choisir le nom d'éditeur avec soin — un seul publisher par compte, à vie**
- [ ] *New Item* → téléverser `dist/doctobook-chrome.zip`
- [ ] Fiche (section 3) + capture d'écran
- [ ] Onglet *Privacy* :
  - [ ] Usage unique → coller le texte « Usage unique » ci-dessous
  - [ ] Justifier `storage` et l'accès à `doctolib.fr` (textes ci-dessous)
  - [ ] Cocher **« ne collecte aucune donnée utilisateur »** (les 3 déclarations)
  - [ ] Coller l'URL de la politique de confidentialité
- [ ] Soumettre → compter quelques jours
- [ ] Ensuite : *Account → Publisher → members*, ajouter un groupe Workspace pour ne
      pas lier l'extension à une seule personne (synchro jusqu'à 30 min)

---

## 3 · Textes à coller

**Nom**
```
DoctoBook — créneaux réels sur Doctolib
```

**Résumé court** (132 car. max)
```
Voir, dès les résultats Doctolib, les créneaux qu'un nouveau patient peut vraiment réserver.
```

**Description**
```
Gratuite, sans publicité, sans compte. Non affiliée à Doctolib.

Sur Doctolib, la disponibilité affichée est celle du motif sur lequel le moteur a
classé le praticien. Pour un spécialiste, c'est souvent une consultation de suivi ou
un examen technique — qu'une personne qui n'a jamais consulté ce praticien n'a pas le
droit de réserver. On ne s'en aperçoit qu'après avoir choisi le praticien, répondu
« je n'ai jamais consulté », choisi un motif, et vu s'afficher « aucune disponibilité ».

DoctoBook ajoute une ligne sur chaque carte de résultat :

• le premier créneau réellement ouvert aux nouveaux patients, avec son motif ;
• ou l'indication que seuls des actes techniques sont réservables ;
• ou que rien n'est ouvert — et pourquoi.

Vous pouvez indiquer pourquoi vous consultez (« sang dans les urines », « mal de
tête ») : les motifs correspondants remontent en tête.

L'extension est en lecture seule. Elle ne réserve rien, ne crée aucun compte, n'envoie
aucune donnée nulle part et n'affiche aucune publicité. Tout se passe dans votre
navigateur.
```

**Usage unique**
```
Indiquer, sur les résultats de recherche Doctolib, quels créneaux sont réellement
réservables par un nouveau patient.
```

**Justification — `storage`**
```
Enregistrer les réglages de l'utilisateur (motif de consultation, secteur, âge,
horizon) et un cache temporaire des motifs de consultation publics, afin de limiter
le nombre de requêtes envoyées.
```

**Justification — `https://www.doctolib.fr/*`**
```
Lire la page de résultats que l'utilisateur consulte et interroger les disponibilités
publiques de Doctolib, afin de déterminer quels motifs sont ouverts aux nouveaux
patients. L'extension ne s'active sur aucun autre site.
```

**Catégorie** — Productivité  ·  **Langue** — Français

---

## 4 · Après publication

- [ ] Vérifier le domaine dans la Search Console (éditeur vérifié)
- [ ] Noter quelque part que `src/doctolib.js` est le seul fichier à corriger si
      Doctolib change ses points d'entrée — c'est déjà arrivé
- [ ] Bump `version` dans `manifest.json` avant chaque mise à jour
