import * as vscode from "vscode";
import {
  Shortcut,
  ShortcutGroup,
  ShortcutScope,
  ProjectShortcutsFile,
  DEFAULT_SET_NAME,
} from "./shortcut";

import { parseGlobalPath } from "./shortcutPaths";
import { HeldRunTimes, runKey } from "./heldRunTimes";
import { shortcutDisplayName } from "./shortcutDisplayName";
import { getOutputChannel } from "../exec/runner";
import { l10n } from "../i18n/l10n";
import { relativeUriPath } from "../utils/pathCompare";
import { RecipeResult } from "../recipes/detectors";

import {
  GLOBAL_STATE_KEY,
  GLOBAL_GROUPS_KEY,
  isSyntheticRecipeGroupId,
} from "./shortcutStoreShared";
import {
  projectFileUriOn,
  ensureProjectFileOn,
  readProjectFileOn,
  writeProjectFileOn,
} from "./shortcutProjectFile";

// Key for the folder each cached shortcut OBJECT was read from. The id-keyed map holds one
// folder per id, so with a shared id it names only the last folder read, and a row's open or
// run would resolve against the other copy's folder. A symbol property rather than a side
// table: object spread copies it, so a one-off copy (overrides, remembered values, run
// location, retry) keeps its owner without each copy site passing it on, and JSON never
// writes it to the shortcuts file.
const OWNER_FOLDER: unique symbol = Symbol("ownerFolder");
type OwnedShortcut = Shortcut & { [OWNER_FOLDER]?: vscode.WorkspaceFolder };

// Foundation layer: cached state fields, the change-event emitter, the file /
// global-state persistence, and the synchronous query accessors. The higher
// layers (recipes, refresh, mutation, sets, groups) extend this in a chain.
//
// CONVENTION: every JSON.parse on external data (config files, legacy configs,
// import payloads) MUST be wrapped in try/catch — an unguarded parse is a
// crash-on-corrupt-input bug. Log-and-continue for migration paths; return
// empty for read paths. (BUG-001 was an unguarded parse here.)
export abstract class ShortcutStoreBase {
  protected readonly _onDidChange = new vscode.EventEmitter<void>();
  readonly onDidChange = this._onDidChange.event;

  // Fires the removed shortcut's id whenever a shortcut leaves the store (any scope,
  // any removal path: manual unpin, file-delete, missing-file cleanup, expiry sweep).
  // Centralizing this here — rather than duplicating per-map cleanup at every call
  // site — means a new removal path can never forget to clear the per-shortcut
  // tracking data (run-status badge, watch cooldown, repeat-invocation guard) that
  // would otherwise grow unboundedly keyed by a now-dead id (BUG-011). Subscribers
  // are wired once at activation; see extension.ts. The event fires synchronously
  // inside removeShortcut() before the next store operation, so subscribers that
  // clear Maps or timers are guaranteed to run before any re-use of the id.
  protected readonly _onDidRemoveShortcut = new vscode.EventEmitter<string>();
  readonly onDidRemoveShortcut = this._onDidRemoveShortcut.event;

  // Cached, ready-to-render results recomputed by refresh().
  protected projectShortcuts: Shortcut[] = [];
  protected globalShortcuts: Shortcut[] = [];
  protected projectGroups: ShortcutGroup[] = [];
  protected globalGroups: ShortcutGroup[] = [];
  // Synthetic recipe groups (GitHub / Run / Workspace / Scheduled / Saropa Suite),
  // served separately from project groups so they render under their own top-level
  // "Recipes" section instead of inside the Project scope.
  protected recipeGroups: ShortcutGroup[] = [];
  // Cached raw detection per folder (keyed by folder uri). Detection is the dominant
  // cost of a refresh; caching it means a shortcut add/remove/move/configure edit or
  // a schedule fire reuses the sweep instead of re-reading dozens of project files
  // every time (the "very slow to load" cause). New recipes from newly-added files
  // surface on the next window reload, which is the acceptable trade for the speed.
  protected readonly recipeResultsCache = new Map<string, RecipeResult[]>();

  // The non-recipe project shortcuts from the last refresh. Recipe detection runs
  // asynchronously and appends to this base, so its slow filesystem work never
  // blocks the first paint (see refresh / seedRecipesAsync).
  protected baseProjectShortcuts: Shortcut[] = [];
  // Monotonic token; a recipe-detection run discards itself if a newer refresh
  // has started (prevents a stale async result clobbering current state).
  protected recipeGen = 0;

  // Ids of file shortcuts whose target no longer exists on disk. Recomputed after
  // each refresh by statting every resolved file shortcut (see recomputeMissing).
  // Consulted by the tree to flag the shortcut (warning glyph + "file not found"
  // hover) and by the open/run handlers to offer Remove / Reveal instead of a raw
  // VS Code error. The stat pass is deferred off the first paint and only fires a
  // repaint when the set actually changes, so a steady state costs nothing visible.
  protected missingShortcutIds = new Set<string>();
  // Monotonic token mirroring recipeGen: a stat pass discards itself when a newer
  // refresh has started, so a slow stat cannot clobber current state.
  protected missingGen = 0;

  // Ids of manual (non-auto) shortcuts whose path matches an auto-pin pattern.
  // The auto-pin was suppressed by the dedup in seedAutoShortcuts; this set lets
  // the tree show a visual indicator so the suppression is not silent.
  protected shadowsAutoIds = new Set<string>();

  // Maps a project shortcut id to the workspace folder that owns it, so relative
  // paths can be resolved back to absolute URIs without storing the folder on
  // the model. Rebuilt every refresh().
  protected projectShortcutFolder = new Map<string, vscode.WorkspaceFolder>();

  // Maps a project group id to its owning folder, mirroring projectShortcutFolder.
  // A project group lives in one folder's file; a shortcut can only join a group in
  // its own folder (paths are folder-relative). Rebuilt every refresh().
  protected projectGroupFolder = new Map<string, vscode.WorkspaceFolder>();

  // The active shortcut set's name and the de-duplicated union of all set names
  // across folders, cached during refresh() so the status-bar switcher can read them
  // synchronously (the project file read is async). The first workspace folder is
  // authoritative for the active name — sets are kept in sync across folders by
  // name, so any folder would agree after a switch. See getActiveSetName / switchSet.
  protected activeSetName = DEFAULT_SET_NAME;
  protected setNamesCache: string[] = [DEFAULT_SET_NAME];

  constructor(protected readonly context: vscode.ExtensionContext) {}

  // Fire an emitter inside a try/catch so a throwing subscriber never aborts the
  // caller or blocks sibling subscribers. Every .fire() call in the store should go
  // through this rather than calling emitter.fire() directly — a bare .fire() means
  // one bad listener can skip remaining cleanup or break an unrelated mutation.
  protected safeFire<T>(
    emitter: vscode.EventEmitter<T>,
    arg: T,
    label: string
  ): void {
    try {
      emitter.fire(arg);
    } catch (err) {
      console.error(`[saropa] ${label} subscriber threw:`, err);
    }
  }

  // The store is constructed once in activate() and lives for the extension's whole
  // lifetime, so nothing has needed to dispose it — but "never disposed" and "safe to
  // skip disposal" are not the same claim, and a future refactor (a store re-created
  // per test, or per workspace) would silently start leaking these emitters without
  // this method to call. Callers push this onto context.subscriptions.
  dispose(): void {
    this._onDidChange.dispose();
    this._onDidRemoveShortcut.dispose();
  }

  getProjectShortcuts(): Shortcut[] {
    return this.projectShortcuts;
  }

  getGlobalShortcuts(): Shortcut[] {
    return this.globalShortcuts;
  }

  getProjectGroups(): ShortcutGroup[] {
    return this.projectGroups;
  }

  getGlobalGroups(): ShortcutGroup[] {
    return this.globalGroups;
  }

  getGroups(scope: ShortcutScope): ShortcutGroup[] {
    return scope === "global" ? this.globalGroups : this.projectGroups;
  }

  // The synthetic recipe groups, rendered under the top-level "Recipes" section
  // (not under the Project scope). Empty when no recipes were detected.
  getRecipeGroups(): ShortcutGroup[] {
    return this.recipeGroups;
  }

  // True when a group id is one of the synthetic recipe groups (used by the tree to
  // route a recipe folder under the Recipes section rather than a scope root).
  isRecipeGroup(id: string): boolean {
    return isSyntheticRecipeGroupId(id);
  }

  // Recipe shortcuts live in the project scope's shortcut list (so findShortcut /
  // resolveUri / the scheduler keep working) but carry isRecipe and a recipe groupId;
  // the tree shows them only under the Recipes section. This count drives the section
  // header.
  getRecipeShortcuts(): Shortcut[] {
    return this.projectShortcuts.filter((p) => p.isRecipe);
  }

  // True when a file shortcut's target was absent at the last stat pass. The tree
  // uses this to flag the shortcut; click handlers re-stat at the moment of the click
  // (the authoritative check) so a file restored since the last refresh still opens.
  isMissing(id: string): boolean {
    return this.missingShortcutIds.has(id);
  }

  // True when a manual shortcut's path matches an auto-pin pattern, meaning the
  // auto-pin was suppressed to avoid duplication. The tree shows a visual cue so
  // the user knows removing this pin will bring back the auto-shortcut.
  shadowsAuto(id: string): boolean {
    return this.shadowsAutoIds.has(id);
  }

  // Look up a cached shortcut by id across both groups (used by the click dispatcher,
  // which only carries the id).
  findShortcut(id: string): Shortcut | undefined {
    return (
      this.projectShortcuts.find((p) => p.id === id) ??
      this.globalShortcuts.find((p) => p.id === id)
    );
  }

  // True when more than one stored shortcut carries this id (a hand-copied project file).
  // Every write goes by id, so a caller about to make one must refuse. Auto and recipe
  // shortcuts are not counted: their ids come from the folder name, so two same-named
  // folders repeat them and no repair of stored data could clear that.
  isSharedId(id: string): boolean {
    const all = [...this.projectShortcuts, ...this.globalShortcuts];
    return all.filter((p) => p.id === id && !p.isAuto && !p.isRecipe).length > 1;
  }

  // Ids seen shared at any point this session. After a repair the id names only the copy
  // that kept it, so for these the id cannot say which copy an earlier action was about.
  private readonly everShared = new Set<string>();

  protected noteSharedIds(): void {
    for (const shortcut of [...this.projectShortcuts, ...this.globalShortcuts]) {
      if (this.isSharedId(shortcut.id)) {
        this.everShared.add(shortcut.id);
      }
    }
  }

  // The stored shortcuts in the same scope and owning folder as one captured earlier.
  storedAt(handed: Shortcut): Shortcut[] {
    const list = handed.scope === "global" ? this.globalShortcuts : this.projectShortcuts;
    const home = this.homeUri(handed);
    return list.filter((p) => this.homeUri(p) === home);
  }

  // Ids a repair (or its Undo) gave a shortcut, by owning folder and the id it had.
  private readonly renamed = new Map<string, Set<string>>();

  // The stored shortcut an earlier-captured one stands for: same owning folder, path and id,
  // or an id a repair gave it. Undefined when none, or when a once-shared id leaves two
  // candidates. Any other id is a different shortcut, whatever its path.
  sameShortcut(handed: Shortcut, path: string = handed.path): Shortcut | undefined {
    const ids = this.idsOf(this.homeUri(handed), handed.id);
    const here = this.storedAt(handed).filter((p) => p.path === path && ids.has(p.id));
    const ambiguous = here.length > 1 && (ids.size > 1 || this.everShared.has(handed.id));
    return ambiguous ? undefined : here[0];
  }

  // An id and every id it was renamed to since; a Set visits entries added while iterating.
  private idsOf(folderUri: string | undefined, id: string): Set<string> {
    const ids = new Set([id]);
    for (const known of ids) {
      this.renamed.get(`${folderUri ?? ""}|${known}`)?.forEach((next) => ids.add(next));
    }
    return ids;
  }

  // Records ids changed by a shared-id repair or its Undo, and carries the held run times
  // along. `folderUri` is undefined for a global shortcut; `keepFrom` says another copy
  // there still has the old id. Returns the record keys moved, for other per-copy records.
  async followRenames(
    renames: readonly { folderUri?: string; from: string; to: string; keepFrom: boolean }[]
  ): Promise<{ from: string; to: string; keepFrom: boolean }[]> {
    const moves = renames.map(({ folderUri, from, to, keepFrom }) => {
      const at = `${folderUri ?? ""}|${from}`;
      this.renamed.set(at, (this.renamed.get(at) ?? new Set<string>()).add(to));
      const scope: ShortcutScope = folderUri === undefined ? "global" : "project";
      return { from: runKey(scope, folderUri, from), to: runKey(scope, folderUri, to), keepFrom };
    });
    try {
      await this.heldRuns.move(moves);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      getOutputChannel().appendLine(l10n("schedule.holdFailed", { error }));
    }
    return moves;
  }

  // Find a cached shortcut in a scope by its resolved file path. Used right after a
  // shortcut is added, to attach an inferred run config to the shortcut just created.
  findShortcutByUri(uri: vscode.Uri, scope: ShortcutScope): Shortcut | undefined {
    const list = scope === "global" ? this.globalShortcuts : this.projectShortcuts;
    // Compare full URI strings, not fsPath: two files on different filesystems
    // (a local /home/x and a remote /home/x) share an fsPath but are distinct
    // resources, so an fsPath compare would wrongly treat them as the same shortcut.
    const target = uri.toString();
    return list.find((p) => this.resolveUri(p)?.toString() === target);
  }

  // Records both the object's and the id's owning folder as a refresh reads them.
  protected setOwner(shortcut: Shortcut, folder: vscode.WorkspaceFolder): void {
    (shortcut as OwnedShortcut)[OWNER_FOLDER] = folder;
    this.projectShortcutFolder.set(shortcut.id, folder);
  }

  // Resolve a shortcut to a concrete file URI. Project shortcuts are relative to
  // their owning folder; global shortcuts are absolute fsPaths.
  resolveUri(shortcut: Shortcut): vscode.Uri | undefined {
    if (shortcut.scope === "global") {
      // A global shortcut may target a remote/virtual filesystem, stored as a full
      // URI string; parseGlobalPath round-trips both that and a plain local fsPath.
      return parseGlobalPath(shortcut.path);
    }
    // The object first (see OWNER_FOLDER); a hand-built object falls back to id.
    const folder = this.folderOf(shortcut);
    if (!folder) {
      return undefined;
    }
    return vscode.Uri.joinPath(folder.uri, shortcut.path);
  }

  // Return the id of the user group with this label in `groups`, creating and
  // appending one when absent. Matching by label is what keeps a re-import
  // idempotent: a second pass reuses the same group instead of spawning a
  // duplicate. The caller persists `groups` (it is the in-memory list the caller
  // is about to write), so this never writes on its own.
  protected ensureGroupId(groups: ShortcutGroup[], label: string): string {
    const trimmed = label.trim();
    const existing = groups.find((g) => g.label === trimmed);
    if (existing) {
      return existing.id;
    }
    const id = this.newId();
    groups.push({ id, label: trimmed, order: groups.length });
    return id;
  }

  // Every distinct tag in use across stored project + global shortcuts, sorted A->Z
  // so the tag picker and the mode filter offer a stable, de-duplicated list. Recipe
  // and auto shortcuts carry no tags (recomputed, not stored), so they contribute none.
  tagsInUse(): string[] {
    const set = new Set<string>();
    for (const shortcut of [...this.projectShortcuts, ...this.globalShortcuts]) {
      for (const tag of shortcut.tags ?? []) {
        set.add(tag);
      }
    }
    return Array.from(set).sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: "base" })
    );
  }

  // The workspace folder that owns a project shortcut, or undefined for a global
  // shortcut or when the owner cannot be resolved. Lets the expiry engine read the
  // right repo's branch for an onBranchAway shortcut, and the restore path re-add to
  // the correct folder.
  folderOf(shortcut: Shortcut): vscode.WorkspaceFolder | undefined {
    const owner = this.ownerOf(shortcut);
    return owner && this.isOpenFolder(owner) ? owner : undefined;
  }

  // The recorded owner, open or not. A closed owner never falls back to the id map, which
  // could name another folder's copy.
  private ownerOf(shortcut: Shortcut): vscode.WorkspaceFolder | undefined {
    return (shortcut as OwnedShortcut)[OWNER_FOLDER] ?? this.projectShortcutFolder.get(shortcut.id);
  }

  // Compared by URI: a folder change can hand out new folder objects.
  private isOpenFolder(folder: vscode.WorkspaceFolder): boolean {
    const uri = folder.uri.toString();
    return (vscode.workspace.workspaceFolders ?? []).some((f) => f.uri.toString() === uri);
  }

  // The owning folder's URI even after it was closed: identifies a copy, never written to.
  homeUri(shortcut: Shortcut): string | undefined {
    return shortcut.scope === "project" ? this.ownerOf(shortcut)?.uri.toString() : undefined;
  }

  // The folder a write may go to. A shortcut held from before its folder was removed from
  // the workspace is reported rather than written.
  protected writableFolder(shortcut: Shortcut): vscode.WorkspaceFolder | undefined {
    const owner = this.ownerOf(shortcut);
    if (!owner || this.isOpenFolder(owner)) {
      return owner;
    }
    this.reportClosedFolder(shortcutDisplayName(shortcut), owner);
    return undefined;
  }

  protected reportClosedFolder(name: string, folder: vscode.WorkspaceFolder): void {
    const message = l10n("pin.folderClosed", { name, folder: folder.name });
    getOutputChannel().appendLine(message);
    void vscode.window.showWarningMessage(message);
  }

  // The tail of the queue of project-file read-modify-writes.
  private writeTail: Promise<unknown> = Promise.resolve();

  // Resolves once no refresh pass is running (see ShortcutStoreRefresh).
  abstract settled(): Promise<void>;

  // Runs one project-file read-modify-write at a time; concurrent ones would each save over
  // the other's change. Waits out a refresh first, which empties the folder maps while it
  // rebuilds. No refresh pass uses the queue, so that wait cannot deadlock. `op` must not
  // queue another write, or it would wait on itself.
  inTurn<T>(op: () => Promise<T>): Promise<T> {
    const run = this.writeTail.then(async () => {
      await this.settled();
      return op();
    });
    this.writeTail = run.catch(() => undefined);
    return run;
  }

  // --- unsaved run times -------------------------------------------------

  // Built on first use: a field initializer must not read the constructor's context.
  private held: HeldRunTimes | undefined;

  private get heldRuns(): HeldRunTimes {
    this.held ??= new HeldRunTimes(this.context.globalState);
    return this.held;
  }

  protected applyHeldRun(shortcut: Shortcut, folderUri?: string): void {
    this.heldRuns.apply(shortcut, runKey(shortcut.scope, folderUri, shortcut.id));
  }

  // Keeps a fire time that could not be saved. A storage failure is logged only: the
  // session copy still holds, and the caller is already reporting the failed save.
  protected async holdRun(
    scope: ShortcutScope,
    folderUri: string | undefined,
    id: string,
    at: number
  ): Promise<void> {
    try {
      await this.heldRuns.hold(runKey(scope, folderUri, id), at);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      getOutputChannel().appendLine(l10n("schedule.holdFailed", { error }));
    }
  }

  // Drops the fallback once the file itself holds the time.
  protected async releaseRun(shortcut: Shortcut): Promise<void> {
    await this.heldRuns.release(runKey(shortcut.scope, this.homeUri(shortcut), shortcut.id));
  }

  // True when a folder has at least one EXPLICIT (user-added) project shortcut —
  // excludes auto-shortcuts and recipes, which are recomputed every refresh rather
  // than deliberately added. Used by the ecosystem-aware auto-pin seeding
  // (activation/ecosystemAutoPins.ts, BUG-010 follow-up) to tell a genuinely fresh
  // project (safe to seed language-specific auto-pin patterns into) from one the
  // user has already curated (where silently adding more patterns would surprise
  // rather than help).
  hasExplicitProjectShortcuts(folder: vscode.WorkspaceFolder): boolean {
    return this.projectShortcuts.some(
      (p) =>
        !p.isAuto &&
        !p.isRecipe &&
        this.projectShortcutFolder.get(p.id) === folder
    );
  }

  // --- project file IO ---------------------------------------------------

  protected projectFileUri(folder: vscode.WorkspaceFolder): vscode.Uri {
    return projectFileUriOn(folder);
  }

  // Create the project config file for a folder that has none yet, migrating a
  // legacy config location when one exists (see ensureProjectFileOn).
  protected async ensureProjectFile(folder: vscode.WorkspaceFolder): Promise<void> {
    await ensureProjectFileOn(folder);
  }

  protected async readProjectFile(
    folder: vscode.WorkspaceFolder
  ): Promise<ProjectShortcutsFile> {
    return readProjectFileOn(folder);
  }

  protected async writeProjectFile(
    folder: vscode.WorkspaceFolder,
    file: ProjectShortcutsFile
  ): Promise<void> {
    await writeProjectFileOn(folder, file);
  }

  // --- global state IO ---------------------------------------------------

  protected readGlobalShortcuts(): Shortcut[] {
    const stored = this.context.globalState.get<Shortcut[]>(GLOBAL_STATE_KEY, []);
    const shortcuts = Array.isArray(stored) ? stored.filter((p) => p !== null && typeof p === "object") : [];
    // Normalize scope in case of older data.
    return shortcuts.map((p) => ({ ...p, scope: "global" as const }));
  }

  protected async writeGlobalShortcuts(shortcuts: Shortcut[]): Promise<void> {
    await this.context.globalState.update(GLOBAL_STATE_KEY, shortcuts);
  }

  protected readGlobalGroups(): ShortcutGroup[] {
    const stored = this.context.globalState.get<ShortcutGroup[]>(GLOBAL_GROUPS_KEY, []);
    return Array.isArray(stored) ? stored : [];
  }

  protected async writeGlobalGroups(groups: ShortcutGroup[]): Promise<void> {
    await this.context.globalState.update(GLOBAL_GROUPS_KEY, groups);
  }

  // Global shortcuts exactly as stored, unknown fields included, for the shared-id repair,
  // which must write back everything it read. Copied so an edit is not live until saved.
  readRawGlobalShortcuts(): unknown[] {
    const stored = this.context.globalState.get<unknown>(GLOBAL_STATE_KEY, []);
    return Array.isArray(stored) ? (JSON.parse(JSON.stringify(stored)) as unknown[]) : [];
  }

  // The write half of readRawGlobalShortcuts.
  async writeRawGlobalShortcuts(shortcuts: unknown[]): Promise<void> {
    await this.context.globalState.update(GLOBAL_STATE_KEY, shortcuts);
  }

  // An id for a shortcut that has to stop sharing one.
  freshId(): string {
    return this.newId();
  }

  // --- helpers -----------------------------------------------------------

  protected toFolderRelative(
    folder: vscode.WorkspaceFolder,
    uri: vscode.Uri
  ): string {
    // Compared on URI paths, so a remote or virtual folder stores the same relative
    // text a local one does. Callers either compose `uri` by joining onto `folder.uri`
    // or resolve containment with getWorkspaceFolder first; the stored text keeps the
    // casing of `uri`, since only the comparison ignores case.
    return relativeUriPath(folder.uri.path, uri.path);
  }

  protected newId(): string {
    // Sufficient uniqueness for per-scope shortcut ids without pulling in a uuid dep.
    return (
      Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10)
    );
  }
}
