// Whether the folders the session list names still exist: each session's cwd
// and each project's root. The list marks the missing ones (`cwdMissing`,
// `projectRootMissing`), and the running poll's check below bumps the list's
// version when one goes or comes back, so the sidebar follows a folder removed
// outside Pi Web (an agent's `git worktree remove`, an `rm -r`) without a click.
import { stat } from "node:fs/promises";

declare global {
	/** Each folder the last session list named, and whether it was missing then. */
	var __piFolderPresence: Map<string, boolean> | undefined;
	var __piFolderPresenceCheck: { at: number; busy: boolean } | undefined;
	/** The `stat` still running for each folder: a hung one is waited on, never repeated. */
	var __piFolderStats: Map<string, Promise<boolean>> | undefined;
}

export const FOLDER_PRESENCE_CHECK_MS = 1_000;

/**
 * How long a session list or a check waits for one folder's answer. A `stat`
 * on a network share that stopped answering can hang for minutes, and every
 * session list waits for these answers; past this time the folder counts as
 * there, as for any folder that cannot be checked.
 */
export const FOLDER_STAT_TIMEOUT_MS = 1_000;

/**
 * True when nothing is at `folder` (ENOENT), a file stands in its path
 * (ENOTDIR), or what is there is not a folder. Any other failure (no
 * permission, an I/O error) answers nothing, and the folder counts as there:
 * only a folder known to be gone is marked. A drive not plugged in or a share
 * not mounted is gone too, which is why the marks say "no longer exists".
 */
export async function isFolderMissing(folder: string): Promise<boolean> {
	try {
		return !(await stat(folder)).isDirectory();
	} catch (error) {
		const code = (error as NodeJS.ErrnoException | null)?.code;
		return code === "ENOENT" || code === "ENOTDIR";
	}
}

let checkFolder: (folder: string) => Promise<boolean> = isFolderMissing;

/** Test seam: replace the `stat` (undefined puts it back). */
export function setFolderCheckForTests(check: ((folder: string) => Promise<boolean>) | undefined): void {
	checkFolder = check ?? isFolderMissing;
	globalThis.__piFolderStats = undefined;
}

/**
 * One folder's answer, or false once `timeoutMs` has passed. A `stat` that has
 * not returned is joined, never started again: each one holds a thread of
 * libuv's small pool until it returns, and a check every second on a hung
 * share would fill the pool and stall every file read of the server.
 */
function folderMissingWithin(folder: string, timeoutMs: number): Promise<boolean> {
	const running = (globalThis.__piFolderStats ??= new Map());
	let task = running.get(folder);
	if (!task) {
		const started = checkFolder(folder).catch(() => false).finally(() => {
			if (running.get(folder) === started) running.delete(folder);
		});
		task = started;
		running.set(folder, started);
	}
	let timer: NodeJS.Timeout | undefined;
	let immediate: NodeJS.Immediate | undefined;
	const late = new Promise<boolean>((resolve) => {
		// After a busy stretch (a compile, a large session parsed) the timer
		// runs before the answers that came in meanwhile: Node's timers come
		// before its I/O in each turn of the loop. setImmediate runs after
		// that I/O, so a stat that has answered still wins.
		timer = setTimeout(() => { immediate = setImmediate(() => resolve(false)); }, timeoutMs);
		timer.unref?.();
	});
	return Promise.race([task, late]).finally(() => {
		clearTimeout(timer);
		if (immediate) clearImmediate(immediate);
	});
}

/** One `stat` per distinct folder, all at once, each waited for at most `timeoutMs`: folder → missing. */
export async function folderPresence(
	folders: Iterable<string>,
	timeoutMs = FOLDER_STAT_TIMEOUT_MS,
): Promise<Map<string, boolean>> {
	const unique = [...new Set(folders)].filter(Boolean);
	const missing = await Promise.all(unique.map((folder) => folderMissingWithin(folder, timeoutMs)));
	return new Map(unique.map((folder, index) => [folder, missing[index]]));
}

/** The baseline the check compares with: a full session list's folders. */
export function recordFolderPresence(presence: Map<string, boolean>): void {
	globalThis.__piFolderPresence = presence;
}

/**
 * Stat every folder the last session list named and call `onChange` once when
 * any of them went or came back. At most one check per FOLDER_PRESENCE_CHECK_MS,
 * never two at once, none before the first list. Returns the check's promise,
 * or undefined when none started.
 */
export function checkFolderPresence(
	onChange: () => void,
	now = Date.now(),
): Promise<void> | undefined {
	const known = globalThis.__piFolderPresence;
	const state = (globalThis.__piFolderPresenceCheck ??= { at: Number.NEGATIVE_INFINITY, busy: false });
	if (!known || known.size === 0 || state.busy || now - state.at < FOLDER_PRESENCE_CHECK_MS) return undefined;
	state.busy = true;
	state.at = now;
	return folderPresence(known.keys())
		.then((current) => {
			// A list built while this check ran is the newer baseline: drop this result.
			if (globalThis.__piFolderPresence !== known) return;
			if ([...current].every(([folder, missing]) => known.get(folder) === missing)) return;
			// Record the change so it bumps once, not on every check until the list reloads.
			globalThis.__piFolderPresence = current;
			onChange();
		})
		.catch(() => undefined)
		.finally(() => {
			state.busy = false;
		});
}

/** Test seam: forget the baseline and the throttle. */
export function resetFolderPresenceForTests(): void {
	globalThis.__piFolderPresence = undefined;
	globalThis.__piFolderPresenceCheck = undefined;
	globalThis.__piFolderStats = undefined;
	checkFolder = isFolderMissing;
}
