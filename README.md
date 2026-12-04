# herdr-idea-layout

Layout [Herdr](https://herdr.dev) façon IDE Java. Les outils sont rangés sur des barres latérales : Project, Commit, Terminal, Git, Maven, Database… Le layout inclut aussi un sélecteur de space façon projet et un thème sombre.

Le détail du rendu et de la construction est dans [RECIPE.md](RECIPE.md).

![aperçu](preview.png)

## Outils et raccourcis

| Emplacement | Outil | Raccourci | Contenu |
|---|---|---|---|
| Gauche, haut | Agents | `Alt+8` | Vue « Projets » façon Orca (mod `idea-projects`) : projets git → worktrees → agents. Dossier = ajouter un projet, `+` = nouveau worktree (fenêtre `idea-worktree` : projet, branche de départ, nouvelle branche / branche locale / distante à suivre, clé ou URL Jira, agent), `×` = retirer le projet de la liste, corbeille = supprimer un worktree (avertit des modifications/commits non poussés, option pour supprimer aussi la branche). Un clic ouvre le worktree dans un space avec Copilot lancé (`AGENT` dans `main.js`) ; changer de space ne ferme jamais le panneau de gauche (mod `idea-tabs`). Projets importés d'Orca au premier lancement ; nouveaux worktrees dans `~/orca/workspaces` (`worktrees.directory` de `settings.json`) |
| Gauche, haut | Project | `Alt+1` | Arborescence (mod `files`). Icônes par type de fichier (Java, XML, pom…), racines sources/tests/ressources colorées, packages Java compactés (`com.exemple.app`). Un clic sur un fichier l'ouvre en lecture seule dans un onglet central (mod `idea-viewer`) |
| Droite | Commit | `Alt+0` | Fichiers stagés / non stagés avec boutons + / − (git add, reset), message (bouton historique pour reprendre un message récent), puis un seul bouton qui enchaîne Commit → Push N commits → Créer la MR (glab, `gh` pour GitHub) ; si la branche a déjà une MR, l'étape MR est sautée et un lien « MR !N » s'affiche. Pas de panneau de prévisualisation : un double-clic sur un fichier ouvre ses changements dans un onglet central (ancien en rouge, nouveau en vert, numéros de ligne, « Fichier complet ») (mod `idea-commit`) |
| Gauche, bas → dock du bas | Run | `Alt+4` | Console des goals Maven, une par space |
| Gauche, bas → dock du bas | Terminal | `Alt+F12` | Onglets de terminal par space : Git Bash (défaut), PowerShell, Cmd |
| Gauche, bas → dock du bas | Git | `Alt+9` | Branches, log avec graphe, détail d'un commit, diff |
| Gauche, bas → dock du bas | Console SQL | `Alt+Shift+Q` | Éditeur SQL et historique des requêtes (les résultats s'ouvrent au centre) |
| Droite | Maven | `Alt+Shift+M` | Arbre : profils, modules imbriqués, Lifecycle, Plugins, Run Configurations, Repositories, Offline, Skip tests |
| Droite | Database | `Alt+Shift+D` | Sources, schémas, tables, colonnes ; double-clic sur une table : ses données dans un onglet central |
| — | Masquer le panneau actif | `Shift+Esc` | |

Un clic sur l'icône d'un outil ouvert le ferme.

### Onglets du Terminal

| Action | Souris | Raccourci |
|---|---|---|
| Nouvel onglet (shell par défaut) | `+` dans la barre du dock | `Alt+Shift+T` |
| Nouvel onglet avec un autre shell, changer le shell par défaut | `▾` dans la barre du dock | `Alt+Shift+S` |
| Onglet suivant / précédent | clic sur l'onglet | `Alt+Shift+→` / `Alt+Shift+←` |
| Fermer l'onglet (tue le shell) | `×` sur l'onglet | `Alt+Shift+W` |

Git Bash est le shell par défaut. Il faut Git for Windows : le chemin est trouvé via `git --exec-path`. Sans lui, l'onglet s'ouvre avec le shell par défaut de la machine. Taper `exit` ferme l'onglet. Fermer le dernier onglet masque le dock. Les shells disponibles sont dans `SHELLS` (`mods/idea-stripe/tools.js`).

## Prérequis

- `git` pour Git, Commit et les worktrees ; `glab` (GitLab) ou `gh` (GitHub) pour créer la MR depuis Commit (sinon le formulaire s'ouvre dans le navigateur).
- `mvn` pour Maven. Si le projet contient `mvnw`, il est utilisé à la place.
- `node` et `npm` pour Database, et pour générer les copies des mods `files`, `changes` et `agents` (voir RECIPE.md). Le driver `pg` est installé par `install.ps1`.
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
