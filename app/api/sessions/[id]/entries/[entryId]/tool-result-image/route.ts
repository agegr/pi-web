import { historyImageResponse } from "@/lib/history-image-response";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string; entryId: string }> },
) {
  return historyImageResponse(req, await params, "toolResult");
}
