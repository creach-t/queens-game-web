# Page d'administration — `/admin`

Tableau de bord des métriques d'usage (parties gagnées, joueurs en ligne, classements,
niveaux générés, progression des joueurs), protégé par une **vraie authentification admin**
(e-mail / mot de passe Firebase + règles restreintes à ton UID).

Accès : **https://queens-game.creachtheo.fr/admin** (en local : `http://localhost:3100/admin`).

Le code est déjà en place. Il reste **4 étapes manuelles** côté console Firebase que je ne peux
pas faire à ta place (activer l'auth e-mail, créer ton compte, déclarer ton UID admin, publier les règles).

---

## 1. Activer l'authentification e-mail / mot de passe

Firebase Console → **Authentication** → onglet **Sign-in method** →
**Add new provider** → **Email/Password** → activer → **Save**.

## 2. Créer ton compte admin

Authentication → onglet **Users** → **Add user** →
saisis ton **e-mail** et un **mot de passe** → **Add user**.

Copie l'**User UID** généré (colonne « User UID »). Tu en as besoin à l'étape 3.

## 3. Déclarer ton UID comme admin

L'accès admin repose sur un nœud `admins/<UID>` dans la Realtime Database. Comme les règles le
rendent non modifiable depuis l'app (`.write: false`), il faut l'ajouter **à la main** :

Firebase Console → **Realtime Database** → onglet **Data** → survole la racine → **+** →

- **Name** : `admins`
- puis sous `admins`, ajoute un enfant :
  - **Name** : `<UID copié à l'étape 2>`
  - **Value** : `true`

Résultat attendu :

```
admins
  └─ a1B2c3D4e5...   : true
```

## 4. Publier les règles mises à jour

Realtime Database → onglet **Rules** → colle le contenu de
[`firebase-rules.json`](./firebase-rules.json) → **Publish**.

Les règles ajoutent :

- un nœud `admins` lisible uniquement par un admin (chaque compte peut lire son propre
  `admins/<uid>` pour savoir s'il est admin) ;
- la lecture de tout l'arbre `users` (donc des `solved_levels` de **tous** les joueurs)
  réservée aux admins — ce qui alimente la section « Progression des joueurs ».

Tout le reste (classements, présence, stats, niveaux) était déjà public en lecture : rien n'y change.

---

## Vérification

1. Va sur `/admin` → écran de connexion.
2. Connecte-toi avec l'e-mail / mot de passe de l'étape 2.
3. Si « Connecté, mais ce compte n'est pas administrateur » s'affiche → l'étape 3 ou 4 n'est pas
   effective (UID mal recopié, ou règles non publiées).
4. Le bouton **« Charger la progression »** teste la lecture admin de `users/*` : s'il échoue,
   c'est que la règle `users` (étape 4) n'est pas publiée ou que l'UID n'est pas dans `admins`.

## Notes

- **Aucun nouveau secret / variable d'environnement**, **aucun changement CI** : l'autorisation
  passe par le nœud `admins` + les règles, pas par le build.
- La page admin **ne déclenche pas** le suivi de présence : tu n'apparais pas dans « connectés ».
- L'auth anonyme du jeu est **désactivée uniquement sur `/admin`** (on attend le login e-mail).
- Les **parties gagnées** sont un compteur global incrémental ; les **classements** ne gardent
  que le meilleur temps par joueur et par grille. L'histogramme « Records / 14 jours » compte donc
  les records horodatés, pas chaque partie — c'est un indicateur d'activité, pas le total des parties.
