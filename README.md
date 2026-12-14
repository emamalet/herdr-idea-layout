# herdr-idea-layout

Layout [Herdr](https://herdr.dev) façon IDE Java. Les outils sont rangés sur des barres latérales : Project, Commit, Terminal, Git, Maven, Database… Le layout inclut aussi un sélecteur de space façon projet et un thème sombre.

Le détail du rendu et de la construction est dans [RECIPE.md](RECIPE.md).

![aperçu](preview.png)

## Outils et raccourcis

| Emplacement | Outil | Raccourci | Contenu |
|---|---|---|---|
| Gauche, haut | Agents | `Alt+8` | Vue « Projets » façon Orca (mod `idea-projects`) : projets git → worktrees → agents. Dossier = ajouter un projet, `+` = nouveau worktree (fenêtre `idea-worktree` : projet, branche de départ, nouvelle branche / branche locale / distante à suivre, clé ou URL Jira, agent), `×` = retirer le projet de la liste, corbeille = supprimer un worktree (avertit des modifications/commits non poussés, option pour supprimer aussi la branche). Un clic ouvre le worktree dans un space avec Copilot lancé (`AGENT` dans `main.js`) ; changer de space ne ferme jamais le panneau de gauche (mod `idea-tabs`). Projets importés d'Orca au premier lancement ; nouveaux worktrees dans `~/orca/workspaces` (`worktrees.directory` de `settings.json`) |
| Gauche, haut | Project | `Alt+1` | Arborescence (mod `files`). Icônes par type de fichier (Java, XML, pom…), racines sources/tests/ressources colorées, packages Java compactés (`com.exemple.app`). Un clic sur un fichier l'ouvre directement en édition, coloré, dans un onglet central (mod `idea-viewer`), comme IntelliJ. Les fichiers ouverts (et les diffs, tables) s'affichent en onglets à la IntelliJ en haut du panneau central (mod `idea-pane`) : clic pour y aller, × ou clic molette pour fermer ; les onglets de terminal/Copilot y sont aussi (la barre du haut n'a plus d'onglets), avec « + », double-clic pour renommer et clic droit. Le panneau de gauche suit l'onglet actif : fichier → Project, agent → Agents ; en passant sur un fichier, Project déplie ses dossiers, le sélectionne et le fait défiler en vue. XML et YAML ont leur propre éditeur (`code.js`) : balises par profondeur, attributs, espaces de noms, clés et valeurs colorés comme dans IntelliJ, chevrons de repli dans la marge (clic), `Ctrl+-` / `Ctrl++` replie/déplie le bloc courant, `Ctrl+Maj+-` / `Ctrl+Maj++` ou les boutons de la barre replient/déplient tout ; sélection souris/clavier, `Ctrl+C/X/V` (ligne entière sans sélection), `Ctrl+Z/Y`, `Ctrl+D` duplique, `Tab`/`Maj+Tab` indentent, Entrée auto-indente. Les autres langages restent dans l'éditeur natif. Le bouton palette ouvre `~/.config/herdr-app/idea-colors.json` (complété des clés manquantes : `xml.*`, `yaml.*`, `editor.caretRow/selection/caret`, clés de l'éditeur natif, `java:` etc. pour une seule langue) avec un panneau « Aperçu en direct » (exemples XML, YAML et Java recolorés pendant la frappe) ; appliqué à chaud partout. `Ctrl+F` recherche (Entrée/F3 suivant, Maj+F3 précédent, casse/mot/regex, Échap), `Ctrl+S` enregistre, et l'enregistrement est aussi automatique après une pause de frappe ; un changement sur disque recharge l'onglet, ou propose un choix s'il y a des modifications non enregistrées |
| Droite | Commit | `Alt+0` | Fichiers stagés / non stagés avec boutons + / − (git add, reset), message (bouton historique pour reprendre un message récent), boutons Fetch et Pull dans l'en-tête, puis un seul bouton qui enchaîne Commit → Pull N commits (si la branche est en retard) → Push forcé `--force-with-lease` (si l'historique a été réécrit localement : squash, amend, rebase) → Push N commits → Créer la MR (glab, `gh` pour GitHub) ; si la branche a déjà une MR, l'étape MR est sautée et un lien « MR !N » s'affiche. Le résultat s'affiche dans le panneau au-dessus du message (pas de toast qui cache le bouton), en bleu pour un commit, en vert pour un push / pull / fetch, en rouge pour une erreur : une erreur se déplie pour voir toute la sortie git, avec un bouton Copier. Pas de panneau de prévisualisation : un double-clic sur un fichier ouvre ses changements dans un onglet central (ancien en rouge, nouveau en vert, numéros de ligne, « Fichier complet ») (mod `idea-commit`) |
| Gauche, bas → dock du bas | Run | `Alt+4` | Console des goals Maven, une par space |
| Gauche, bas → dock du bas | Terminal | `Alt+F12` | Onglets de terminal par space : Git Bash (défaut), PowerShell, Cmd |
| Gauche, bas → dock du bas | Git | `Alt+9` | Arbre des branches (recherche, HEAD, Local / Remote → origin → dossiers par préfixe `a/b`, favoris ★ en tête via clic droit, tri naturel), log avec graphe dessiné (lignes colorées par branche, courbes aux merges, point par commit, anneau sur HEAD, merges grisés), détail d'un commit (fichiers modifiés en haut, message en bas, séparateur déplaçable entre les deux ; un clic sélectionne un fichier, un double-clic ouvre ses modifications dans un onglet central). Les fenêtres (message de squash/reword, confirmations, rebase interactif) s'ouvrent en dialogue détaché, grand format. Ctrl/Maj+clic pour sélectionner plusieurs commits (squash, fixup dans le plus ancien, drop, revert, cherry-pick groupés). Clic droit sur un commit : checkout, branche/tag ici, cherry-pick, revert, reset (soft/mixed/hard), modifier le message, fixup/squash avec le précédent, drop, rebase interactif (pick, reword, edit, squash, fixup, drop, réordonner, action appliquée à plusieurs lignes sélectionnées). Clic droit sur une branche : checkout, nouvelle branche, renommer, merge, rebase (simple ou interactif), push, push forcé, suppression. Un bandeau pilote un rebase/merge/cherry-pick en cours : Continuer, Passer, Annuler et résolution des conflits (garder HEAD, garder entrant, résolu) |
| Gauche, bas → dock du bas | Console SQL | `Alt+Shift+Q` | Éditeur SQL et historique des requêtes (les résultats s'ouvrent au centre) |
| Droite | Maven | `Alt+Shift+M` | Arbre : profils, modules imbriqués, Lifecycle, Plugins, Run Configurations, Repositories, Offline, Skip tests |
| Droite | Database | `Alt+Shift+D` | Sources, schémas, tables, colonnes ; double-clic sur une table : ses données dans un onglet central |
| Barre d'état, à droite | Consommation IA | — | Juste à gauche du raccourci de la palette de commandes : crédits IA (AIC) utilisés ce mois sur le compte GitHub Copilot / quota, avec une jauge et le pourcentage (vert, orange à 75 %, rouge à 90 %). Un clic n'importe où sur le bloc (nombres, jauge ou pourcentage) ouvre au même endroit, aligné sur le bloc, ou referme la répartition par modèle (AIC, % et nombre d'appels), calculée à partir des sessions Copilot CLI de ce poste. Rafraîchi chaque minute (mod `idea-usage`) |
| — | Masquer le panneau actif | `Shift+Esc` | |

Un clic sur l'icône d'un outil ouvert le ferme.

### Recherche

| Recherche | Raccourci | Contenu |
|---|---|---|
| Dans les fichiers | `Ctrl+Shift+F` | Fenêtre modale : texte dans tous les fichiers du projet ouvert (`git grep`, fichiers suivis et non ignorés), options casse (`Cc`), mots entiers (`W`) et regex (`.*`), filtre par type de fichier en haut à droite, aperçu de la ligne trouvée. Entrée ou double-clic ouvre le fichier à la ligne dans un onglet central |
| Par nom de fichier | `Ctrl+Shift+N` | Même fenêtre, onglet « Fichiers » : correspondance exacte, préfixe, sous-chaîne puis lettres dans l'ordre ; `Nom:42` ouvre à la ligne 42 |

`Tab` passe d'une recherche à l'autre, `↑`/`↓` naviguent, `Échap` ferme. Dans un terminal, `Ctrl+Shift+F` ouvre aussi cette recherche : la recherche dans le terminal passe sur `Alt+Shift+F`.

### Onglets du Terminal

| Action | Souris | Raccourci |
|---|---|---|
| Nouvel onglet (shell par défaut) | `+` dans la barre du dock | `Alt+Shift+T` |
| Nouvel onglet avec un autre shell, changer le shell par défaut | `▾` dans la barre du dock | `Alt+Shift+S` |
| Onglet suivant / précédent | clic sur l'onglet | `Alt+Shift+→` / `Alt+Shift+←` |
| Fermer l'onglet (tue le shell) | `×` sur l'onglet | `Alt+Shift+W` |

Le `+` de la barre d'onglets du haut (juste après le dernier onglet) propose aussi « Git Bash » (icône Git) sous Terminal. Le bouton « Files » de droite est retiré : l'icône Project de la barre latérale gauche fait la même chose. Git Bash est le shell par défaut. Il faut Git for Windows : le chemin est trouvé via `git --exec-path`. Sans lui, l'onglet s'ouvre avec le shell par défaut de la machine. Taper `exit` ferme l'onglet. Fermer le dernier onglet masque le dock. Les shells disponibles sont dans `SHELLS` (`mods/idea-stripe/tools.js`).

## Prérequis

- Le clic sur la branche en haut à gauche ouvre un menu façon IntelliJ (mod `idea-branches`) : filtre, sections dépliables Recent / Local / Remote (par remote), défilement, et au survol d'une branche un volet à droite avec : checkout, new branch / new worktree, update, push, merge, rebase, rename, delete (termes git en anglais).
- `git` pour Git, Commit et les worktrees ; `glab` (GitLab) ou `gh` (GitHub) pour créer la MR depuis Commit (sinon le formulaire s'ouvre dans le navigateur).
- `mvn` pour Maven. Si le projet contient `mvnw`, il est utilisé à la place.
- `node` et `npm` pour Database, pour la consommation IA (avec `gh` connecté pour le total du compte), et pour générer les copies des mods `files`, `changes` et `agents` (voir RECIPE.md). Le driver `pg` est installé par `install.ps1`.
- Database lit les connexions dans `~/.dbhub/dbhub.toml`, le même fichier que le serveur MCP dbhub. Seul PostgreSQL est géré.

Une console SQL est **en lecture seule par défaut**. Toute requête d'écriture (`insert`, `update`, `delete`, DDL…) demande une confirmation.

> **À savoir avant d'installer** : ce layout lance des programmes (`git`, `glab`/`gh`, `mvn`, `node`, `hc`, Copilot à l'ouverture d'un worktree) et lit `~/.dbhub/dbhub.toml` hors de son dossier. Il ne contacte le réseau qu'à travers eux (push, MR, `git fetch`). Les notifications utilisent le mod `idea-toast` (avec une croix de fermeture).

## Installation

**Script (Windows)** :
```powershell
git clone https://github.com/emamalet/herdr-idea-layout
cd herdr-idea-layout; .\install.ps1
```
Le script :
- copie le layout, le thème et les mods dans `~/.config/herdr-app` ;
- installe `pg` ;
- ajoute les raccourcis sans toucher à ceux qui existent déjà (sauvegarde dans `keys.json.bak`) ;
- vérifie les mods, puis bascule sur le layout.

**Via votre agent** (dans Herdr) :
> Ajoute le layout https://github.com/emamalet/herdr-idea-layout

Pour revenir au layout par défaut : `Ctrl+Shift+L`, ou Settings → Layout.

## Importer un schéma de couleurs (.icls)

Exporte le schéma de couleurs de ton éditeur au format `.icls` (Settings → Editor → Color Scheme → ⚙ → Export). Puis :
```powershell
node tools\icls-to-theme.mjs "C:\chemin\MonSchema.icls" "$HOME\.config\herdr-app\themes\idea-layout.json" "$HOME\.config\herdr-app\mods\idea-viewer\syntax.js"
```
Le script reprend le fond et le texte de la console, la sélection, le curseur et les 16 couleurs ANSI de la console. Avec le 3e argument, il reprend aussi les couleurs du code (mots-clés, chaînes, commentaires, types…) pour le viewer de fichiers, et celles du YAML et du XML (clés de 1er niveau, clés, valeurs, chaînes ; attributs, namespaces). Les couleurs arc-en-ciel des balises XML selon la profondeur ne sont pas dans le `.icls` : elles sont fixées dans le script. Les clés absentes du `.icls` gardent leur valeur actuelle. Les couleurs de l'interface (`colors` : panneaux, survol, accent) ne sont pas dans le `.icls` : elles restent à régler à la main.

## Contribuer

Modifiez le layout dans `~/.config/herdr-app`, puis lancez `.\sync.ps1`. Le script recopie les fichiers dans le repo et remet les blocks terminal du layout en placeholder (Herdr y écrit les adresses des terminaux en cours).

## Licence

MIT, voir [LICENSE](LICENSE).
