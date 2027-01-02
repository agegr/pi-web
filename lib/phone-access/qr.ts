import qrcode from "qrcode-generator";
import type { QrCode } from "./types";

// Its own way keeps one byte of each character.
qrcode.stringToBytes = (text) => [...new TextEncoder().encode(text)];

/** The scanner wants this much white around the code. */
const QUIET = 4;

export function qrCode(text: string): QrCode {
  const code = qrcode(0, "L");
  code.addData(text, "Byte");
  code.make();
  const count = code.getModuleCount();
  let path = "";
  for (let y = 0; y < count; y++) {
    for (let x = 0; x < count; x++) {
      const start = x;
      while (x < count && code.isDark(y, x)) x++;
      if (x > start) path += `M${start + QUIET} ${y + QUIET}h${x - start}v1h-${x - start}z`;
    }
  }
  return { size: count + 2 * QUIET, path };
}
