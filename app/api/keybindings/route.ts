import { NextResponse } from "next/server";
import { readInterruptKeys } from "@/lib/pi-keybindings";

export const dynamic = "force-dynamic";

/** The one of pi's keybindings the page follows: what stops the run. */
export async function GET() {
  return NextResponse.json({ interrupt: readInterruptKeys() });
}
