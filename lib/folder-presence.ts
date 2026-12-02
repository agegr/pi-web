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
}

export const FOLDER_PRESENCE_CHECK_MS = 1_000;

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

/** One `stat` per distinct folder, all at once: folder → missing. */
export async function folderPresence(folders: Iterable<string>): Promise<Map<string, boolean>> {
	const unique = [...new Set(folders)].filter(Boolean);
	const missing = await Promise.all(unique.map(isFolderMissing));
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
}
