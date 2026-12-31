/** Read session files this much at a time: at the default 64 KB, a library of 870 MB took 14,000 trips through the event loop. */
export const SESSION_READ_CHUNK_BYTES = 512 * 1024;

/** The role comes right after the entry's ids and time. */
const ROLE_WINDOW_BYTES = 512;
const ROLE_KEY = Buffer.from('"message":{"role":"');

/**
 * The bytes of a session file's line from its message's role on, found without decoding or
 * parsing the line; undefined when they are not where pi writes them. The quotes inside any
 * text are escaped, so these bytes are only ever the keys themselves.
 */
export function messageRoleBytes(line: Buffer): Buffer | undefined {
  const key = line.subarray(0, ROLE_WINDOW_BYTES).indexOf(ROLE_KEY);
  return key === -1 ? undefined : line.subarray(key + ROLE_KEY.length);
}
