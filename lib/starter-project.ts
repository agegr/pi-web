import { mkdirSync, writeFileSync } from "fs";
import { runtimeHome } from "./runtime-home";
import path from "path";
import { DEFAULT_CWD_PARENT, STARTER_DIR } from "./default-cwd-name";

// The no-project page's "Starter project": an ordinary folder, ~/pi-cwd/starter,
// with a few files to try pi on. Nothing else in Pi Web knows about it: the
// guide is its AGENTS.md, which pi reads in this folder only, so `pi` run there
// in a terminal guides the same way.

const AGENTS_MD = `# Starter project

This folder is a sandbox for someone trying pi for the first time. They may not be a programmer.

## When the user greets you, says "start", or asks what you can do

Answer in the user's language, briefly:

1. What you are, in one sentence: an agent that reads and writes files and runs commands on their computer.
2. Safety, plainly: you act at once and do not ask before running a command or changing a file. You start in this folder, but a command can reach anything their account can, and files a command deletes do not go to the Trash. They can stop a run at any time.
3. Offer these tasks, one line each, and ask which one to try:
   - Clean up \`sales.csv\` and turn it into a web page with a chart.
   - Turn \`notes.md\` into a to-do list.
   - Explain what is in this folder.

## While doing a task here

- Before changing anything, say which files you will create or change.
- Keep the work inside this folder. Write new files rather than overwriting the samples, unless asked.
- Install nothing. For a chart, write one HTML file with inline SVG or plain JavaScript: no libraries, no network.
- When done, name the files you made and how to open them.
- Then suggest one next thing to try, ideally with the user's own files.

Otherwise, work as usual.
`;

const SALES_CSV = `Date,Region,Product,Units,Amount
2026-01-03,North,Notebook,12,$240.00
01/05/2026,north,Pen,40,$80
2026-01-07,South,Notebook,5,"$1,000.00"
2026-01-07,South,Notebook,5,"$1,000.00"
,,,,
2026-01-12,East ,Backpack,3,$135
Jan 15 2026,West,Pen,25,$50.00
2026-01-18,N.,Backpack,7,$315
2026-01-21,South,pen,60,120
2026-02-02,East,Notebook,,$180.00
02/04/2026,West,Backpack,4,$180
2026-02-09,north,Notebook,9,$180.00
2026-02-11,South,Backpack,2,$90
2026-02-15,East,Pen,35,$70.00
2026-02-20,West,Notebook,14,$280
`;

const NOTES_MD = `# Team sync, Tuesday

Talked about the spring launch. Maria thinks the landing page still needs new screenshots, she can do it by Friday probably. Budget question is open, Tom will ask finance.

- website: fix the broken link on the pricing page (whoever has time)
- Sam mentioned the newsletter goes out on the 15th, needs a draft by the 10th!!
- nobody owns the customer survey yet

Next meeting: Thursday. Remember to book the big room. Also: order more coffee.
`;

export const STARTER_FILES: Readonly<Record<string, string>> = {
  "AGENTS.md": AGENTS_MD,
  "sales.csv": SALES_CSV,
  "notes.md": NOTES_MD,
};

export function starterProjectPath(home = runtimeHome()): string {
  return path.join(home, DEFAULT_CWD_PARENT, STARTER_DIR);
}

/**
 * Creates the starter project and returns its path. The files are written only
 * when the folder is new: a folder already there is the user's, edits and
 * deletions included, and opens as it is.
 */
export function ensureStarterProject(home = runtimeHome()): string {
  const dir = starterProjectPath(home);
  mkdirSync(path.dirname(dir), { recursive: true });
  try {
    mkdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return dir;
    throw error;
  }
  for (const [name, content] of Object.entries(STARTER_FILES)) {
    writeFileSync(path.join(dir, name), content, { flag: "wx" });
  }
  return dir;
}
