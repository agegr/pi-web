import { homedir } from "os";
import path from "path";
import { DEFAULT_CWD_PARENT, localDateStamp } from "./default-cwd-name";

export { DEFAULT_CWD_PARENT, localDateStamp };

export function defaultCwdPath(now = new Date(), home = homedir()): string {
  return path.join(home, DEFAULT_CWD_PARENT, localDateStamp(now));
}
