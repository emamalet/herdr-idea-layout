# idea-layout

A Java IDE-style workspace for Herdr: tool stripes on both sides, Project tree with Java icons and packages, read-only file tabs with code colours, an Orca-like Agents view (projects, worktrees, agents), Commit with a diff tab and one Commit/Push/MR button, Git log, a Maven tree, Database browser and SQL console, all in dark islands.

![idea-layout](preview.png)

## What you see
A Java IDE-style workspace:
- A top bar with a space switcher (like the project switcher), the git branch and the tabs.
- A narrow icon stripe on the left. At the top: Agents, Project. At the bottom: Run, Terminal, Git, Console SQL.
- A narrow icon stripe on the right: Commit, Maven, Database.
- Collapsible side panels, and a full-width bottom dock with its own title bar.
- The panes in the middle, shown as cards. Dark colours.

## How it behaves
- Clicking a stripe icon opens its tool window. Clicking it again closes it. The active icon is highlighted.
- Tools that share a slot replace each other:
  - left panel: Agents, Project;
  - bottom dock: Run, Terminal, Git, Console SQL;
  - right panel: Commit, Maven, Database.
- `Shift+Esc` hides the active tool window. The usual IDE shortcuts work (Alt+1, Alt+0, Alt+4, Alt+8, Alt+9, Alt+F12), plus Alt+Shift+M (Maven), Alt+Shift+D (Database) and Alt+Shift+Q (Console SQL).
- **Project**: clicking a file opens it read-only in a centre tab named after it (mod `idea-viewer`), like an editor tab. Clicking it again goes back to that tab while it is open. YAML files and XML files (xml, pom, xsd, xsl, wsdl, iml…), up to 3000 lines, are drawn by idea-viewer itself (`spans.js`, with tokenizers `yaml.js` and `xml.js`) instead of the Editor, whose tree-sitter colors cannot tell keys from values or color tags by depth. YAML: top-level keys are green and other keys bold orange, plain values, quoted strings, comments and anchors get their `yaml.*` colors from `syntax.js`. XML: tags take a rainbow by depth (`xml.tag0..2`, fixed colors), attributes, namespace prefixes, values, comments and entities their `xml.*` color. Long lines wrap at words and keep their indentation; these views have no text selection. In the tree, files get a colored badge by type (C for Java, m for pom.xml, <> for XML...), and `.java` names lose their extension. `src/*/java` roots are blue (green under `src/test`) and `resources` amber. Folders below a source root are packages (`idea-stripe/icons/package.svg`), and opening a package whose only child is a folder opens the whole chain, shown on one row as `com.example.app`.
- **Agents** (mod `idea-projects`, like Orca's sidebar): git projects, each with its worktrees, each with its agents.
  - Projects are kept in the mod's `localStorage`. On first start they are imported from Orca (`%APPDATA%\orca\orca-usage-worktree-history.json`). Repos of open spaces and agent folders are added on their own (`git rev-parse --git-common-dir`).
  - Worktrees come from `git worktree list --porcelain`, with the age of their last commit. Home icon = main checkout, green branch = open in a space, moon = not open. The active space's worktree is a card.
  - Clicking a worktree selects its space, or opens one running Copilot (`space.new {folder, argv: AGENT}`, `AGENT = ["copilot"]` in `main.js`; new worktrees too). Clicking an agent focuses its pane.
  - Header: folder button adds a project (`pickFolder`), `+` creates a worktree for the active project. On a project row: `+` creates a worktree, `×` removes it from the list. On a linked worktree: trash opens `idea-worktree` in remove mode (`remove.js`): what would be lost (uncommitted files, commits on no remote), an option to delete the branch too, and Supprimer / Annuler buttons. It closes the space, kills every terminal still in the folder (Terminal/Run tool ones outlive their space; Windows can't delete a process's current folder), then runs `git worktree remove` (`--force` with changes or submodules); if git unregistered it but left the folder, that's still a success and the empty folder is retried. `settings.json` sets `worktrees.directory` to `~/orca/workspaces`, next to Orca's worktrees.
  - Creating opens `idea-worktree`, a dialog like Orca's:
    - It picks the project and the branch to start from. The default base is the last one used for that project, else `origin/main`, `origin/master` or `origin/HEAD`. A `git fetch --prune` runs in the background, then the list is reread.
    - The field suggests matches: a new branch (`worktree add --no-track -b <name> <dir> <base>`), a local branch, a remote one to track (`--track -b`), or a checkout that already exists (opened as is).
    - A Jira key or URL becomes the key (`XTS-1234`); spaces become dashes.
    - Agent: Copilot or a plain terminal (remembered).
    - "Créer plus" keeps the dialog open. Enter or Ctrl+Enter creates.
  - Agents outside any project are under "Hors projet". The old view is still the `idea-agents` mod.
- **Terminal**: tabs of persistent shells, per space; they keep running while hidden.
  - The dock bar shows the tabs: `+` opens one with the default shell (Git Bash), `▾` opens a menu to pick Git Bash, PowerShell or Cmd and to change the default, `×` closes a tab and kills its shell.
  - Keys: Alt+Shift+T (new), Alt+Shift+→/← (next/previous), Alt+Shift+W (close), Alt+Shift+S (shell menu).
  - `exit` in a shell removes its tab; closing the last tab hides the dock.
- **Run**: one console per space. Double-clicking a Maven goal sends `mvn …` (or `mvnw`) to it and opens the dock.
- **Git**: a branch tree (search field, HEAD row for the current branch's log, Local and Remote → remote → folders split on `/`, favorites first with a star — default main/master/develop, toggled from the right-click menu and kept per repo in `localStorage` — then folders, then branches, in natural order; the folders holding the current branch open by default; the log header shows the branch filter as a chip with ×), log with a painted graph (lanes computed from `%P` in `layoutGraph`: a commit takes the lane waiting for it, its first parent continues it, other parents open lanes to the right, empty lanes close up; each row paints its lines and Bezier curves with `window.paint_path`, a dot per commit, a ring on HEAD; the graph is as wide as its row; merge commits are dimmed; the log is a `v_virtual_list`, so only visible rows are built, and clicks go through `on_item_click` / `on_item_secondary_click`, with Ctrl/Shift taken from the container's mouse-down), commit details, and a diff for each file. Questions (squash/reword message, confirmations, the interactive rebase planner) open as a detached modal dialog: an overlay of the same mod (`props.view = "modal"`) that answers through the shared value `idea.git.modal`, polled by the panel.
  - Right-click a commit: copy the hash, checkout (detached), new branch or tag there, cherry-pick or revert, reset soft/mixed/hard, reword, fixup or squash into the previous commit, drop, interactive rebase from there. Right-click a branch: checkout, new branch, rename, merge into the current one, rebase onto it (plain or interactive), push, force push (`--force-with-lease`), delete (local, forced if not merged, or remote). Ctrl/Shift+click selects several commits; their menu squashes or fixups them into the oldest (the ones in between are kept after it), drops, reverts or cherry-picks them together. Menu items carry icons (`mods/idea-git/icons`). On a short dock the menu flows into columns.
  - History edits run `git rebase -i --autostash` without an editor (`rebase.js`): `sequence.editor` is a small sh function that writes the todo, a new message travels base64-encoded in an `exec … git commit --amend -F -` line, and `core.editor=true` keeps squash messages. Ranges with merge commits are refused. The interactive rebase dialog lists the commits oldest first with pick/reword/edit/squash/fixup/drop and up/down arrows; Ctrl/Shift+click on rows applies an action to all of them.
  - A banner shows an ongoing rebase/merge/cherry-pick/revert (found by a `!sh` git alias that checks `rebase-merge`, `MERGE_HEAD`… in the git dir, with the step and the conflicted files): Continuer, Passer, Annuler, and per file Garder HEAD (`--ours`), Garder entrant (`--theirs`) or Résolu (`git add`). Results and errors show in a block above the log, like Commit.
- **Commit** (`idea-commit`, right panel, no preview): `git status --porcelain -z -b` every 2 s while shown, "Changements à commiter" and "Non stagés" with + (`git add -A -- path`) / − (`git reset -q -- path`) per file and per section, a message with a history button (your last 25 distinct messages from `git log --author=<user.email>`, click to reuse). Header buttons Fetch (`git fetch --prune origin`, then says how many commits are behind) and Pull (`git pull --no-edit --autostash`: merge or rebase per `pull.rebase`, local changes stashed and restored). No checkboxes: one button steps Commit -> "Pull N commits" when the branch is behind, or "Push forcé (--force-with-lease)" instead when the history was rewritten locally (behind, and the upstream sha is in `git reflog refs/heads/<branch>`, i.e. you pushed it before squash/amend/rebase; if the remote moved since the last fetch it stays Pull) -> "Push N commits" (`-u origin HEAD` without upstream; warns when behind) -> "Créer la MR" (target "Vers", default `origin/HEAD`, kept per repo; `glab mr create --fill --yes --push=false --target-branch`, `gh pr create --fill --base` on GitHub, else the prefilled form in the browser). An existing MR is found without a token: `git ls-remote origin refs/merge-requests/*/head refs/pull/*/head` matched against the remote branch head read by the same call, which also shows the branch moved since the last fetch (then the button reads Pull) (rechecked when the upstream moves, after a push, or every minute); then the MR step is skipped and an "MR !N" link sits next to the button. Double-clicking a file opens a centre diff tab (view `diff`, `diff.js`, one tab per file and side, shared `idea.commit.diffs`): `git diff` (`--cached -M` when staged, `--no-index /dev/null` when untracked), removed lines on red, added on green, old/new line numbers, a "Fichier complet" toggle (`-U100000`), refreshed every 3 s. Results are not toasts (the toast sits over the button): they show in the panel above the message. An error stays until closed or replaced and unfolds to the full git output, with a Copier button; other results fade after 6 s. The left `changes` child is gone (and removed from shared `workspace.panels`).
- **Toasts** (`toast`, replaces the shipped mod): same look, plus a cross that only dismisses the toast (a click elsewhere still runs its action), a tooltip with the full text, and a Copier button on errors and warnings.
- **Search** (`idea-search`, a dialog opened by `idea-stripe.find-in-files` / `find-file`, Ctrl+Shift+F / Ctrl+Shift+N; in a terminal Ctrl+Shift+F searches files too and the terminal search moves to Alt+Shift+F):
  - Root: the focused terminal's repo (`git rev-parse --show-toplevel`), else the space's last project folder. Files: `git ls-files -co --exclude-standard`.
  - "Dans les fichiers": `git grep -n -I --untracked` (fixed string, or `-E` with `.*`, `-i` without `Cc`, `-w` with `W`), debounced, at least 2 characters, up to 1000 hits. Rows show the line with matches marked and the file; a preview below shows the lines around it.
  - "Fichiers": ranks exact name, prefix, substring, then subsequence; `Name:42` opens at line 42.
  - Type filter (top right): the 18 most common extensions, kept per mode. The query and options are kept too.
  - The list is a virtual list (rows can't own handlers: the list's `on_item_click` handles select and double-click). Enter or double-click sets shared `idea.open.req` and runs `idea-stripe.open-file`, which reuses the file's viewer tab or opens one, at the line (shared `idea.viewer.goto`; the viewer marks the line and scrolls to it).
- **Maven**: reads `pom.xml` and shows:
  - a tree: Profiles, then each module (blue "m") with Lifecycle, Plugins, Run Configurations (its last runs, double-click reruns, localStorage `runs:<root>`) and Repositories (from the pom), then its submodules, hidden when it is collapsed;
  - toggles for Offline (`-o`) and Skip tests (`-DskipTests`); with Skip tests on, the `test` phase is struck through.
- **Database**:
  - Sources come from `~/.dbhub/dbhub.toml` (PostgreSQL).
  - The tree is lazy: schemas, then tables and views, then columns.
  - Double-clicking a table opens its rows in a centre tab (view `data`): up to 500 rows, a WHERE filter (Enter), reload. A table already open reuses its tab (shared `idea.db.tabs`).
- **Console SQL**:
  - Editor with Ctrl+Enter, which runs the selection if there is one, otherwise everything.
  - A SELECT shows its rows in the centre tab "Résultat" (one for the console, reused).
  - The dock keeps the history of what ran (console and table tabs): time, source, rows, duration or error. A click puts the query back in the editor.
  - Read-only by default: a write statement asks for confirmation; its outcome goes to the history.

## Built from
- Layout `layouts/idea-layout.json`: a column with the top bar, the body and `workspace-status`.
  - The body is a row: left stripe, then a work column, then the right stripe.
  - The work column holds:
    - the upper row: stack `panel-body`, `main`, stack `idea-right-body`;
    - the bottom dock: column `idea-bottom`, made of `idea-dockbar` and stack `idea-bottom-body`.
- Mods:
  - `idea-stripe`: icons, toggling (`layout.select` + `layout.show/hide`), the dock terminals (`hc run --rm` per tab, injected with `layout.set`) and the Run console. The tools and shells are listed in `tools.js`.
    - Terminal tabs live in shared `idea.terms` (per space). Mods can't import each other, so `idea-dockbar` draws the tabs from that state and sends requests through shared `idea.term.req` + the `idea-stripe.term` command.
    - Git Bash is found with `git --exec-path` (`…/bin/bash.exe --login -i`).
  - `idea-topbar`, `idea-dockbar`, `idea-placeholder`.
  - `idea-projects` (projects, worktrees and agents), `idea-worktree` (new worktree dialog), `idea-git` (git CLI), `idea-maven` (pom parsing, mvn), `idea-viewer` (read-only file view), `idea-commit` (Commit panel and its diff tabs), `idea-toast` (the toast with a close cross, chosen by the layout root's `"toast": "idea-toast"`), `idea-search` (search dialog), and `idea-database`. `idea-database` has a `tree` view, a `console` view and a `data` view (centre tab grid), and uses the Node helper `query.mjs` with `pg`.
- Shipped mods: `tabs` (as `idea-tabs`), `files`, `changes`, `agents`, `workspace-status`, `pane`.
- Theme `themes/idea-layout.json`. The terminals, the cards, Git and Console SQL are `#1f1f1f`; the side panels are `#191a1c`.
  - Herdr only applies the root's colours for now. So each side block passes `props.tint` (background and chrome) or `props.colors`, and its mod merges them into `theme()`.
  - The shipped `files`, `changes` and `agents` mods can't do that. `install.ps1` runs `tools/tint-mods.mjs`, which generates `idea-files`, `idea-changes` and `idea-agents` from the installed versions with only that merge added. It also generates `idea-tabs` (the top bar tabs) from `tabs`, whose per-space restore of the left panel no longer hides it: a space switch shows the space's remembered tool, or keeps the panel as it is. For `idea-files` it also makes a click on a file run `tab.new {mod: "idea-viewer", props: {file, on}}` instead of the panel's preview; the viewer tabs are in shared `idea.viewer.tabs` (tab → file and Project folder), so the tree keeps that folder while a viewer has the focus. Shared `idea.project` keeps each space's last terminal folder: when another mod pane has the focus, Project and `idea-maven` use it instead of the space's folder.
- Islands:
  - the side panels and the bottom dock are columns with `radius: 10` and `padding: 4`, so their rounded background shows around the square mods and terminals;
  - the islands are spaced by transparent 4px dividers, which can still be dragged;
  - the centre is an island too (`main`: `radius: 10`, `padding: 4`) holding square panes (`pane.radius: 0`, invisible border and focus): Herdr paints a pane's background and terminal square under a rounded pane border, which showed in the corners.
- Shortcuts are in `keys.json`, under the `layout:idea-layout` section, plus a `terminal` section for Ctrl+Shift+F. `install.ps1` merges every section without overwriting existing keys (except the shipped terminal `ctrl-shift-f`).

## Watch out
- Adding it from the gallery: besides layouts/ and mods/, copy `themes/idea-layout.json` to `themes/`, then run `node tools/tint-mods.mjs ~/.config/herdr-app` (it generates `idea-files`, `idea-changes`, `idea-agents` and `idea-tabs` from the shipped mods; the layout uses them) and `npm install --omit=dev` in `mods/idea-database`. `install.ps1` does all of it.
- It runs programs: `git` (Commit, Git, Agents, worktrees), `glab` / `gh` (Commit's merge request step, and `git push` to your remote), `mvn`/`mvnw` (Maven), `node` (Database, reading `~/.dbhub/dbhub.toml` outside its folder), `hc` (dock terminals), and Copilot (`AGENT` in `mods/idea-projects/main.js`) when a worktree is opened. It reaches the network only through those programs.
- Agents assumes an Orca setup: it imports Orca's projects on first run and puts new worktrees in `~/orca/workspaces` unless `worktrees.directory` is set in `settings.json`.
- `layout.set` writes live terminal addresses into the layout file. `sync.ps1` puts the placeholders back before publishing.
- `layout.set` refuses arguments nested more than 16 levels: keep the layout at most 15 deep (hence `props.tint`, a string, rather than a `colors` object in the deepest blocks).
- Herdr removes a block whose terminal ended; `idea-stripe` and `sync.ps1` put the dock's `terminal` and `run` blocks back.
- Database runs `node` and needs `npm install` in `mods/idea-database`. `install.ps1` does it.
- Passwords stay in `dbhub.toml` and are never shown.
- Keep the stack and child ids unchanged: `tools.js` refers to them.
- After a Herdr update, rerun `node tools/tint-mods.mjs ~/.config/herdr-app` so the side-panel copies pick up the new `files`, `changes` and `agents`.

## Done when
- Every stripe icon opens and closes its tool, and the highlight follows.
- The terminal survives hiding the dock.
- `+` opens a Git Bash tab; `▾` opens PowerShell or Cmd tabs.
- A Maven goal shows `BUILD SUCCESS` in Run.
- The Git log shows a graph.
- Double-clicking a table in Database shows its rows in a centre tab and a line in the Console SQL history.
- Commit: + stages a file, the button reads Commit, then Push N commits, then Créer la MR (or shows the MR link when one exists); double-click shows a red/green diff tab.
- A `notify()` toast has a close cross.
- Ctrl+Shift+F finds text across the project and Enter opens the file at the line; Ctrl+Shift+N finds a file by name.
- `herdr-app check` passes for every `idea-*` mod.
