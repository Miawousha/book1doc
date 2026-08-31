# Publier l'extension

`./build.sh` produit les deux paquets dans `dist/`. Le reste se fait sur les portails,
avec **votre** compte — je ne peux pas soumettre à votre place (compte, paiement et
acceptation des conditions développeur vous sont personnels).

---

## Commencez par Firefox

C'est le chemin le plus court : **gratuit**, sans frais d'inscription, et la revue est
généralement plus rapide. Bon moyen de valider le paquet avant Chrome.

1. Créez un compte sur <https://addons.mozilla.org/developers/>
2. *Submit a New Add-on* → *On this site*
3. Téléversez `dist/doctobook-firefox.zip`
4. Mozilla exige le **code source lisible** — il l'est déjà (aucune minification,
   aucun bundler). Indiquez-le dans les notes de revue.
5. Renseignez la fiche (textes ci-dessous) et soumettez.

## Puis Chrome Web Store

Décidez d'abord **quel compte doit posséder l'extension** : il sera le développeur
déclaré, et c'est un choix difficile à défaire.

1. Compte développeur : <https://chrome.google.com/webstore/devconsole> —
   **frais uniques de 5 $**.
2. Si l'extension doit survivre à une personne : **ajoutez des membres au publisher**
   (Account → Publisher → members) via un groupe Google. La synchro prend jusqu'à
   30 min. Inutile pour un projet personnel.
   ⚠️ **Un seul publisher par compte, à vie** — le supprimer ne rend pas le quota.
   Choisissez le nom d'éditeur avec soin du premier coup.
3. Si vous publiez sous un domaine, vérifiez-le dans la Search Console pour afficher
   un éditeur vérifié.
4. *New Item* → téléversez `dist/doctobook-chrome.zip`
5. Remplissez la fiche, l'onglet *Confidentialité* (voir plus bas), puis soumettez.
6. Comptez quelques jours de revue. Edge Add-ons accepte le même paquet, gratuitement.

---

## Textes de la fiche

Ils vivent dans **[SUBMIT.md](SUBMIT.md)**, prêts à coller — un seul exemplaire, pour
éviter de recopier une version périmée. On y trouve le nom, le résumé court, la
description, l'usage unique et les deux justifications de permissions.

**Confidentialité** — cochez *ne collecte aucune donnée utilisateur*. Une URL de
politique de confidentialité est exigée : publiez [PRIVACY.md](PRIVACY.md) (une page
GitHub Pages ou un gist public suffit) et collez son adresse.

**Captures d'écran** — 1280×800 ou 640×400. La plus parlante : une recherche de
spécialiste où une carte porte le bandeau vert « Réservable en tant que nouveau
patient » et une autre le bandeau ambre « Uniquement des actes techniques ».

---

## À savoir avant de soumettre

**La revue peut poser des questions.** Une extension qui interroge les API d'un site
tiers attire l'attention. Ce qui joue en votre faveur : le code est lisible et non
minifié, il n'y a aucun serveur distant, aucune collecte, et l'extension ne s'active
que sur `www.doctolib.fr`. Répondez avec l'objet réel — corriger un affichage trompeur
pour la personne qui consulte la page.

**Doctolib peut demander le retrait.** Les deux portails traitent les signalements de
marque et les réclamations de tiers. Le `robots.txt` de Doctolib interdit l'accès
automatisé à ces chemins ; l'extension agit pour le compte de la personne qui consulte
déjà la page, ce qui est une situation différente d'un robot d'indexation, mais la
distinction n'a pas été tranchée. Deux choses réduisent le risque et sont déjà faites :
ne rien republier, et ne rien reconstituer côté serveur.

**Le nom — le point le plus exposé.** « Doctolib » est une marque déposée, et
« DoctoBook » en reprend le préfixe distinctif *Docto-*. C'est précisément sur ce
genre de proximité que se jouent les litiges de marque : le test est le risque de
confusion dans l'esprit du public, et un nom qui commence pareil, sur le même marché,
pour un service adjacent, coche plusieurs cases. Un nom sans « Docto- » supprimerait
le sujet ; le garder est un choix assumé, à prendre en connaissance de cause.

Publier sous une société plutôt qu'en nom propre augmente aussi légèrement
l'exposition : une société est une cible plus simple qu'un particulier, et l'apparence
commerciale pèse dans l'appréciation. Ce qui réduit le risque, et qui est déjà en place : aucun
logo ni bleu Doctolib dans l'icône, aucune republication de données. Ajoutez
**« non affilié à Doctolib »** en tête de la description, pas en bas de page.

**Les points d'entrée peuvent changer.** Ils ne sont pas documentés ; l'ancien
`/booking/{slug}.json` a été retiré sans préavis. Prévoyez de vérifier après chaque
refonte du site, et gardez `src/doctolib.js` comme unique endroit à corriger.
