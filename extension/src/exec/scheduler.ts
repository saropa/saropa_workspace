import * as vscode from "vscode";
import { Shortcut, shortcutKind } from "../model/shortcut";
import { ShortcutStore } from "../model/shortcutStore";
import {
  planRun,
  runShortcut,
  runAction,
  getOutputChannel,
  runBlockReason,
  blockReasonLabel,
} from "./runner";
import { hasInteractiveTokens } from "./promptTokens";
import { nextOccurrence } from "./schedule";
import { l10n } from "../i18n/l10n";
import { inspectUnattendedFile, promptUnattended } from "../commands/missingShortcut";
import { scheduleErrors } from "./scheduleErrors";
import { CatchUpContext, fireMissedShortcuts, fireStartupShortcuts } from "./schedulerCatchUp";
import {
  FireResult,
  reportFireError,
  runAndRecord,
  scheduleKey,
  scheduleName,
  scheduledCopies,
} from "./schedulerFire";

// setTimeout's delay is a signed 32-bit ms value; a larger delay silently
// overflows and fires almost immediately. Far-future fires are chained in
// MAX_TIMEOUT-sized hops instead.
const MAX_TIMEOUT = 2_147_483_647;

// Delay before run-on-startup shortcuts fire, so the run lands AFTER activation
// finishes and the window has settled rather than competing with it (the
// activation rule: no eager file/terminal work in the activation path).
const STARTUP_RUN_DELAY_MS = 1_500;

// What the scheduler needs from outside, so tests can replace it.
export interface SchedulerOptions {
  // Milliseconds since the user last touched the editor. Without it, heavy catch-up jobs do not wait.
  idleMs?: () => number;
  // Starts a non-file shortcut. Defaults to the action runner.
  launch?: (shortcut: Shortcut) => Promise<void>;
}

// A fire that passed every check and only has to be launched.
interface Ready {
  readonly shortcut: Shortcut;
  readonly name: string;
  readonly run: () => Promise<void>;
}

// Drives in-process timers for scheduled shortcuts (roadmap 2.2). One timer per
// scheduled+enabled shortcut, recomputed whenever the store changes (a shortcut added,
// removed, or its schedule edited) so enabling/disabling a schedule takes effect
// without a window reload. All timers are cleared on dispose, so none leak past
// deactivation.
export class Scheduler implements vscode.Disposable {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly storeListener: vscode.Disposable;
  // One-shot timer for the deferred run-on-startup pass, cleared on dispose so a
  // fast deactivation does not leave it firing into a torn-down store.
  private startupTimer: NodeJS.Timeout | undefined;
  private disposed = false;
  // Ids between the due check and the launch, mapped to whether a second fire has been
  // logged. The file check awaits, and a store change meanwhile re-arms the still-due slot
  // with no delay. Released at launch, so an allowConcurrent run can overlap itself.
  private readonly claiming = new Map<string, boolean>();
  // Launched runs not finished yet: how many, and the slot the latest one claimed. lastRun
  // is only saved when a run ends, so until then the claim keeps its slot from re-arming.
  private readonly inFlight = new Map<string, { runs: number; claimedAt: number }>();
  // Pending idle waits, resolved on dispose so a catch-up pass never hangs on a closed window.
  private readonly sleepers = new Map<NodeJS.Timeout, () => void>();

  constructor(
    private readonly store: ShortcutStore,
    private readonly options: SchedulerOptions = {}
  ) {
    // Any change to the shortcut set re-derives the full timer set. This is also how a
    // fire re-arms itself: recording lastRun refreshes the store, which fires
    // onDidChange, which reschedules the shortcut for its next slot.
    this.storeListener = store.onDidChange(() => this.rescheduleAll());
  }

  // Arm timers for the current shortcut set. Call once after the store is initialized.
  start(): void {
    this.rescheduleAll();
  }

  // Fire shortcuts marked runOnStartup once, shortly after activation. Call once from
  // activate() after the store is loaded. The run is deferred (the activation rule:
  // no eager file/terminal work in the activation path) and de-duped on lastRun so
  // a window-reload storm does not re-run a startup shortcut.
  runStartupShortcuts(): void {
    if (this.disposed) {
      return;
    }
    this.startupTimer = setTimeout(() => {
      this.startupTimer = undefined;
      // Run the run-on-startup shortcuts first, then the missed-slot catch-up, both
      // off the same deferred timer so neither competes with activation.
      void fireStartupShortcuts(this.catchUpContext()).then(() => fireMissedShortcuts(this.catchUpContext()));
    }, STARTUP_RUN_DELAY_MS);
  }

  // The live state the catch-up passes read, as accessors so a pass always sees the current value.
  private catchUpContext(): CatchUpContext {
    return {
      store: this.store,
      isDisposed: () => this.disposed,
      fire: (id) => this.fire(id),
      isRunning: (id) => this.claiming.has(id) || this.inFlight.has(id),
      idleMs: this.options.idleMs,
      sleep: (ms) =>
        new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            this.sleepers.delete(timer);
            resolve();
          }, ms);
          this.sleepers.set(timer, resolve);
        }),
    };
  }

  private rescheduleAll(): void {
    if (this.disposed) {
      return;
    }
    this.clearAll();
    // The same copy per id that fire() reads, so a shared id is not timed from one
    // copy's schedule and run from another's.
    for (const shortcut of scheduledCopies(this.store)) {
      this.armShortcut(shortcut);
    }
  }

  private armShortcut(shortcut: Shortcut): void {
    if (!shortcut.schedule) {
      return;
    }
    // A paused shortcut keeps its schedule but arms no timer — pausing is the "stop
    // running this on its own" switch; unpausing fires onDidChange, which re-runs
    // rescheduleAll and re-arms it from its next slot.
    if (shortcut.paused) {
      return;
    }
    // A second timer for one id would overwrite the first one's handle, leaving a timer
    // that dispose cannot clear and that fires twice.
    if (this.timers.has(shortcut.id)) {
      return;
    }
    // A claimed slot counts as run: the next one is computed from after it.
    const claimedAt = this.inFlight.get(shortcut.id)?.claimedAt;
    const schedule =
      claimedAt === undefined
        ? shortcut.schedule
        : { ...shortcut.schedule, lastRun: Math.max(shortcut.schedule.lastRun ?? 0, claimedAt) };
    // From just after the claim, so a timer that popped a moment early cannot repeat it.
    const next = nextOccurrence(schedule, Math.max(Date.now(), (claimedAt ?? -1) + 1));
    if (next === undefined) {
      return;
    }
    const delay = Math.max(0, next - Date.now());
    // Hop in capped steps for far-future fires so the delay never overflows.
    const wait = Math.min(delay, MAX_TIMEOUT);
    const timer = setTimeout(() => {
      this.timers.delete(shortcut.id);
      if (wait < delay) {
        // The capped hop elapsed but it is not yet time; re-arm for the rest.
        this.armShortcut(shortcut);
      } else {
        // A fire can reject (an unwritable shortcuts file), and nobody awaits a timer.
        void this.fire(shortcut.id, next).catch((err: unknown) => reportFireError(this.store, shortcut, err));
      }
    }, wait);
    this.timers.set(shortcut.id, timer);
  }

  // One fire per id may be checking at a time. `due` is the slot a timer popped for.
  private async fire(pinId: string, due?: number): Promise<FireResult> {
    const noted = this.claiming.get(pinId);
    if (noted !== undefined) {
      const reason = blockReasonLabel("running");
      // Logged once per claim, so repeated store changes do not repeat it.
      const shortcut = this.store.findShortcut(pinId);
      if (!noted && shortcut) {
        this.claiming.set(pinId, true);
        const values = { time: new Date().toLocaleString(), name: scheduleName(shortcut), reason };
        getOutputChannel().appendLine(l10n("schedule.skipped", values));
      }
      return { started: false, reason, busy: true };
    }
    this.claiming.set(pinId, false);
    let launched: Promise<FireResult>;
    try {
      const ready = await this.prepare(pinId);
      if ("started" in ready) {
        return ready;
      }
      launched = this.launch(ready, due);
    } finally {
      this.claiming.delete(pinId);
    }
    // Returned outside the try: the run itself is not guarded by the claim.
    return launched;
  }

  // Claims the slot and starts the run (runAndRecord calls run() before its first await),
  // which saves lastRun + outcome when it ends; that refreshes the store and re-arms.
  private launch(ready: Ready, due: number | undefined): Promise<FireResult> {
    const { shortcut, name, run } = ready;
    const runs = (this.inFlight.get(shortcut.id)?.runs ?? 0) + 1;
    this.inFlight.set(shortcut.id, { runs, claimedAt: Math.max(Date.now(), due ?? 0) });
    const done = runAndRecord(this.store, shortcut, name, run).finally(() => {
      const held = this.inFlight.get(shortcut.id);
      if (held && held.runs > 1) {
        this.inFlight.set(shortcut.id, { ...held, runs: held.runs - 1 });
      } else {
        this.inFlight.delete(shortcut.id);
      }
    });
    // Armed now rather than when this run ends, so the next slot can overlap it.
    if (shortcut.allowConcurrent && !this.disposed) {
      this.armShortcut(shortcut);
    }
    return done;
  }

  // Why this shortcut must not start now. A run that holds no process (a routine, a report
  // command) is not in the process registry, so this scheduler's own launch is checked too.
  private blockOf(shortcut: Shortcut): ReturnType<typeof runBlockReason> {
    const own = !shortcut.allowConcurrent && this.inFlight.has(shortcut.id);
    return runBlockReason(shortcut) ?? (own ? "running" : undefined);
  }

  // Everything checked before a scheduled run starts: either why it is skipped, or the run
  // to launch. A skip still records lastRun where the schedule has to advance.
  private async prepare(pinId: string): Promise<FireResult | Ready> {
    const live = this.liveSchedule(pinId);
    if (typeof live === "string") {
      return { started: false, reason: live };
    }
    const shortcut = live;
    const name = scheduleName(shortcut);
    const channel = getOutputChannel();
    const stamp = new Date().toLocaleString();

    // Single-instance guard: if a previous run of this shortcut is still in flight (a
    // background run that hung, or a cross-process lock held elsewhere), skip THIS
    // slot rather than launching a second — the "an hourly job that hangs must not
    // stack up" case. Still advance the schedule so it re-arms for the next slot
    // instead of tight-looping on this now-past one (same stance as a missing file).
    const block = this.blockOf(shortcut);
    if (block) {
      return this.skipBlocked(shortcut, block);
    }

    // Non-file scheduled shortcuts (shell/url/command/macro — e.g. a promoted
    // scheduled-ritual recipe) run through the action dispatcher; there is no
    // file uri to resolve. Then advance the schedule as for a file run.
    if (shortcutKind(shortcut) !== "file") {
      channel.appendLine(l10n("schedule.fired", { time: stamp, name, command: actionLabel(shortcut) }));
      const start = this.options.launch ?? ((s: Shortcut) => runAction(s, "scheduled"));
      return { shortcut, name, run: () => start(shortcut) };
    }

    // Checked before anything runs. No notification yet: the checks below can still
    // drop this fire.
    const file = await inspectUnattendedFile(this.store, shortcut);

    // The check took time: the window may have closed, or the shortcut been removed,
    // paused, switched off, re-pointed or started by hand meanwhile.
    await this.store.settled();
    const current = this.liveSchedule(pinId);
    if (typeof current === "string") {
      return { started: false, reason: current };
    }
    if (current.path !== shortcut.path) {
      // The verdict is about the old path, so everything is read again.
      return this.prepare(pinId);
    }
    const blockedNow = this.blockOf(current);
    if (blockedNow) {
      return this.skipBlocked(current, blockedNow);
    }

    if (file.kind !== "ready") {
      // The usual recovery choices, not waited on; Try Again there is a manual run.
      promptUnattended(this.store, current, file, async (updated) => {
        await vscode.commands.executeCommand("saropaWorkspace.runPin", updated);
      });
      // Gone or unreachable: note it and skip the run. Still record the fire so
      // the schedule advances to its next slot — without it, nextOccurrence would
      // return this same now-past slot, re-arm with a zero delay, and tight-loop.
      const reason =
        file.kind === "missing"
          ? l10n("schedule.reason.missingFile")
          : l10n("schedule.reason.unreachable", { error: file.error });
      channel.appendLine(l10n("schedule.skipped", { time: stamp, name, reason }));
      channel.show(true);
      scheduleErrors.record(scheduleKey(this.store, current), reason);
      await this.store.updateShortcutScheduleLastRun(current, Date.now());
      return { started: false, reason };
    }
    const uri = file.uri;

    // A scheduled fire is unattended; a shortcut whose run needs interactive input
    // (${prompt:...} / ${pick:...}) cannot be answered here. Skip it, note why,
    // and still advance the schedule so it does not tight-loop on this slot.
    if (hasInteractiveTokens(current)) {
      channel.appendLine(l10n("schedule.interactiveSkipped", { time: stamp, name }));
      channel.show(true);
      const reason = l10n("schedule.reason.interactive");
      scheduleErrors.record(scheduleKey(this.store, current), reason);
      await this.store.updateShortcutScheduleLastRun(current, Date.now());
      return { started: false, reason };
    }

    const plan = planRun(current, uri);
    channel.appendLine(
      l10n("schedule.fired", { time: stamp, name, command: plan.commandLine })
    );
    return { shortcut: current, name, run: () => runShortcut(current, uri, "scheduled") };
  }

  // The shortcut as stored now if its schedule may still fire, else why not. Paused is
  // checked as well as enabled: a timer armed before a pause survives until it pops.
  private liveSchedule(pinId: string): Shortcut | string {
    if (this.disposed) {
      return l10n("schedule.reason.closed");
    }
    // The same copy the timers armed (see scheduledCopies).
    const shortcut = scheduledCopies(this.store).find((s) => s.id === pinId);
    if (!shortcut) {
      return l10n("schedule.reason.off");
    }
    return shortcut;
  }

  // Skips a slot whose previous run still holds it, advancing the schedule.
  private async skipBlocked(
    shortcut: Shortcut,
    block: NonNullable<ReturnType<typeof runBlockReason>>
  ): Promise<FireResult> {
    const reason = blockReasonLabel(block);
    const values = { time: new Date().toLocaleString(), name: scheduleName(shortcut), reason };
    getOutputChannel().appendLine(l10n("schedule.skipped", values));
    await this.store.updateShortcutScheduleLastRun(shortcut, Date.now());
    // "running" and "locked" both mean the job is already running somewhere.
    return { started: false, reason, busy: true };
  }

  private clearAll(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
  }

  dispose(): void {
    this.disposed = true;
    this.storeListener.dispose();
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = undefined;
    }
    this.clearAll();
    for (const [timer, resolve] of this.sleepers) {
      clearTimeout(timer);
      resolve();
    }
    this.sleepers.clear();
  }
}

// Short description of a non-file shortcut's action for the scheduled-run log line.
function actionLabel(shortcut: Shortcut): string {
  const action = shortcut.action;
  if (!action) {
    return shortcut.path;
  }
  return (
    action.shellCommand ?? action.url ?? action.commandId ?? `${action.kind} action`
  );
}
