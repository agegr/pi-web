/** `<input>` types a person types text into. */
const TEXT_INPUT_TYPES = new Set(["text", "search", "email", "url", "tel", "password", "number"]);

type FocusedElement = {
  tagName: string;
  type?: string;
  value?: string;
  isContentEditable?: boolean;
  classList?: { contains(name: string): boolean };
};

/**
 * Whether the person is writing in `active` when an extension's dialog or panel opens, so the
 * question leaves the focus where it is: taken, the next Space or Enter meant for the draft would
 * answer it. A composer counts only while it holds text, read from the DOM so an IME composition
 * counts too: an empty one, as after sending the command that asks, hands the focus over. Any other
 * editable counts even when empty, such as a terminal's hidden textarea.
 */
export function isWritingIn(active: FocusedElement | null | undefined): boolean {
  if (!active) return false;
  const tag = active.tagName.toUpperCase();
  if (tag === "TEXTAREA") return !active.classList?.contains("chat-input-textarea") || (active.value ?? "") !== "";
  if (tag === "INPUT") return TEXT_INPUT_TYPES.has(active.type ?? "text");
  return active.isContentEditable === true;
}
