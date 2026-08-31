# DoctoBook — extension Doctolib

Ajoute, sur chaque carte des résultats Doctolib, une ligne indiquant ce qu'un
**nouveau patient** peut réellement réserver — et quand.

Doctolib annonce la prochaine disponibilité du motif sur lequel son moteur a classé
le praticien. Pour un spécialiste, c'est souvent un suivi ou un examen technique
qu'une personne qui n'a jamais consulté n'a pas le droit de réserver. On ne le
découvre qu'après quatre clics, sur *« La prise de rendez-vous en ligne n'est
malheureusement pas disponible. »*

L'extension répond à la question avant le premier clic.

## Installation en développement

**Chrome / Edge** — `chrome://extensions` → *Mode développeur* → *Charger l'extension
non empaquetée* → choisir ce dossier.

**Firefox** — `about:debugging#/runtime/this-firefox` → *Charger un module temporaire*
→ choisir `manifest.json`.

Puis ouvrir n'importe quelle recherche Doctolib. Les réglages (motif, secteur, âge,
horizon) sont dans le popup de l'icône.

## Empaquetage

```bash
./build.sh
```

Produit `dist/doctobook-chrome.zip` et `dist/doctobook-firefox.zip`.
Voir [PUBLISHING.md](PUBLISHING.md) pour la mise en ligne.

## Pourquoi une extension plutôt qu'un site

Les requêtes partent du navigateur de la personne, avec sa session, vers un site
qu'elle est en train de consulter — il n'y a pas de serveur central par lequel tout
le trafic transiterait, donc rien à limiter ni à bloquer globalement. Aucune donnée
n'est extraite vers un tiers, rien n'est republié, aucune base n'est reconstituée.
C'est aussi la meilleure expérience : l'information apparaît là où la question se
pose, sur la carte du praticien.

## Comment ça marche

Le script de contenu tourne sur `www.doctolib.fr`, donc ses requêtes sont
*same-origin* : ni CORS, ni proxy, ni backend.

1. Les praticiens sont lus **dans le DOM** (lien de profil → slug + `pid`). L'API de
   recherche n'est jamais rejouée.
2. `slot_selection_funnel/v1/info.json` donne les motifs, les agendas et leurs
   restrictions. **Mis en cache 12 h** : ces données ne bougent qu'à l'échelle du jour.
3. `availabilities.json` donne les créneaux réels.

### Qui peut réserver — et qui décide

`new_patient_restrictions` seul décide. C'est la règle de Doctolib, portée à
l'identique depuis son propre bundle (`bookableByNewPatient`, module `516003`),
avec le filtre de secteur (`300719`) et les bornes d'âge (`661437`).

Le classifieur de motifs, lui, **ne fait qu'étiqueter et ordonner**. Un cabinet ne
nomme presque jamais un motif « première consultation » : un urologue liste des
symptômes (*Hématurie*, *Adénome de prostate*), un neurologue liste des actes
(*Électromyogramme*). Un motif que le classifieur n'arrive pas à placer est **affiché
quand même** — une erreur d'étiquetage ne doit jamais masquer un créneau réservable.

### Deux requêtes par motif, au maximum

`availabilities.json` renvoie un corps vide au-delà de `limit=15`. Plutôt que de
balayer le calendrier, on demande la fenêtre de 15 jours ; si elle est vide, la
réponse porte `next_slot`, et une seule requête à cette date rend les créneaux.

## Ce que l'extension ne fait pas

- **Elle ne réserve rien.** Elle renvoie vers Doctolib pour ça.
- **Elle n'affirme jamais « indisponible » quand elle n'a pas pu vérifier.** Les
  erreurs passagères sont réessayées, et ce qui échoue encore s'affiche comme
  *« vérification incomplète »*.
- **Elle n'envoie rien nulle part.** Aucun serveur, aucune analytique, aucun compte.
  Les réglages restent dans le stockage du navigateur.

## Usage raisonnable

Lecture seule, rythme volontairement bas : 2 requêtes en parallèle au maximum, 160 ms
entre chacune, et le cache du tunnel supprime environ une requête par praticien à
chaque relecture. Une page de 10 résultats coûte moins qu'un chargement normal de
Doctolib (~130 requêtes de ressources).

Ce sont des points d'entrée internes non documentés : ils peuvent changer sans
préavis — l'ancien `/booking/{slug}.json` est mort exactement comme ça.
