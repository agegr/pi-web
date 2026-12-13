"use client";

import { memo } from "react";
import { MarkdownBody } from "./MarkdownBody";

/**
 * An extension dialog's title. `select`, `input` and `editor` carry their prompt
 * in the title (there is no message field), so extensions put Markdown there:
 * tables, lists and code blocks render as in the transcript. `keepLineBreaks`
 * keeps a plain-text title's lines, as pi's TUI shows them, and shows raw HTML
 * as text; MarkdownBody's sanitizer still drops unsafe links and attributes.
 */
export const ExtensionDialogTitle = memo(function ExtensionDialogTitle({ title }: { title: string }) {
  return (
    <MarkdownBody className="extension-dialog-title" keepLineBreaks>
      {title}
    </MarkdownBody>
  );
});
