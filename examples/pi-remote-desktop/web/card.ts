// The remote desktop's card: the picture, the few buttons over it, and a row of keys with a phone's
// keyboard. It fills a right-panel tab of Pi Web.

import { ALT, CMD, CTRL, SHIFT } from "./input";
import { type Connect, type Problem, ScreenSession, type State } from "./session";
import { Sound } from "./sound";
import { Stage } from "./stage";
import style from "./style.css";
import { permissionNames, type Words, wordsFor } from "./words";

type Card = { el: HTMLElement; locale: string; connect?: Connect };

/** A single failure passes by itself: its reason shows from the next one on. */
const TELLS_WHY = 2;
/** More than an address bar coming and going, less than any phone's keyboard, in the page's pixels. */
const KEYBOARD_MIN = 110;

const ICONS = {
  fit: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  display: "M4 5h16v11H4zM9 20h6M12 16v4",
  hold: "M12 3a6 6 0 0 1 6 6v6a6 6 0 0 1-12 0V9a6 6 0 0 1 6-6zM12 3v7M6 10h12",
  sound: "M4 9.5h3.5L12 5.5v13l-4.5-4H4zM15.5 9a4.2 4.2 0 0 1 0 6M18.3 6.5a8 8 0 0 1 0 11",
  muted: "M4 9.5h3.5L12 5.5v13l-4.5-4H4zM16 9.7l4.6 4.6M20.6 9.7L16 14.3",
  keyboard: "M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M7 14h10",
};

const MODIFIERS = {
  macos: [["⌘", CMD], ["⌃", CTRL], ["⌥", ALT], ["⇧", SHIFT]],
  windows: [["Ctrl", CTRL], ["Alt", ALT], ["⇧", SHIFT], ["Win", CMD]],
} as const;
const ARROWS = [["←", 0x50], ["↑", 0x52], ["↓", 0x51], ["→", 0x4f]] as const;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  made.className = className;
  if (text !== undefined) made.textContent = text;
  return made;
}

function face(button: HTMLButtonElement, icon: keyof typeof ICONS, label: string): void {
  if (button.title === label) return;
  button.title = label;
  button.setAttribute("aria-label", label);
  button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[icon]}"/></svg>`;
}

function float(icon: keyof typeof ICONS, label: string, act: () => void): HTMLButtonElement {
  const button = element("button", `float ${icon}`);
  button.type = "button";
  face(button, icon, label);
  // A press must not take the focus from the field: the phone's keyboard would go.
  button.addEventListener("pointerdown", (event) => event.preventDefault());
  button.addEventListener("click", act);
  return button;
}

export default function desktopCard(card: Card) {
  const words = wordsFor(card.locale);
  const isTouch = matchMedia("(pointer: coarse)").matches;
  const root = element("div", "desktop");
  const styles = document.createElement("style");
  styles.textContent = style;

  const stage: Stage = new Stage(() => session, words.screen, () => drawKeys());
  const sound: Sound = new Sound(() => {
    session.listen(sound.isOn);
    draw(session.state);
  });
  const session: ScreenSession = new ScreenSession(
    card.connect ?? (() => null),
    stage.canvas,
    () => stage.shown(),
    (state) => draw(state),
    (at, shape) => stage.moved(at, shape),
    sound,
  );

  // ---- over the picture
  const fit = float("fit", words.fit, () => stage.fit());
  const display = float("display", words.display, () => {
    const { displays, display: shown } = session.state;
    const now = displays.findIndex((one) => (shown === undefined ? one.main : one.display === shown));
    void session.view(displays[(now + 1) % displays.length].display);
  });
  const speaker = float("sound", words.soundOff, () => sound.mute(sound.isOn));
  const hold = float("hold", words.hold, () => {
    navigator.vibrate?.(15);
    stage.hold(!session.state.holds);
  });
  const keyboard = float("keyboard", words.keyboard, () => {
    session.use();
    stage.field.focus({ preventScroll: true });
  });
  const passing = element("output", "passing");
  const note = element("div", "note");
  const pane = element("div", "stage-pane");
  pane.style.cssText = "position: relative; display: flex; flex: 1; min-height: 0";
  pane.append(stage.element, fit, speaker, display, hold, keyboard, passing, note);

  // ---- the keys a phone's keyboard lacks
  const keys = element("div", "keys");
  keys.setAttribute("role", "toolbar");
  const key = (name: string, act: () => void) => {
    const button = element("button", "", name);
    button.type = "button";
    button.addEventListener("pointerdown", (event) => event.preventDefault());
    button.addEventListener("click", act);
    keys.append(button);
    return button;
  };
  key("esc", () => stage.key(0x29));
  key("tab", () => stage.key(0x2b));
  let system = session.state.system;
  const modifiers = MODIFIERS[system].map(([name], index) =>
    key(name, () => stage.setModifiers(stage.modifiers ^ MODIFIERS[system][index][1])),
  );
  for (const [name, usage] of ARROWS) key(name, () => stage.key(usage));
  const drawKeys = () => {
    modifiers.forEach((button, index) => {
      const [name, bit] = MODIFIERS[system][index];
      if (button.textContent !== name) button.textContent = name;
      button.setAttribute("aria-pressed", String((stage.modifiers & bit) !== 0));
    });
  };

  /** Whether a phone's keyboard is up: the frame is lower than it was at this width. Android's Back leaves the focus. */
  let isTyping = false;
  let tallest = { width: 0, height: 0 };
  const measured = () => {
    if (innerWidth !== tallest.width || innerHeight > tallest.height) tallest = { width: innerWidth, height: innerHeight };
    isTyping = isTouch && document.activeElement === stage.field && innerHeight < tallest.height - KEYBOARD_MIN;
    draw(session.state);
  };
  const away = () => {
    // Leave control when the picture loses focus. The next touch takes it back.
    if (session.state.controls || session.state.taking) void session.control(false);
  };

  function draw(state: State) {
    stage.update(state);
    if (system !== state.system) {
      system = state.system;
      stage.setModifiers(0);
    }
    const isShown = state.size !== undefined;
    fit.hidden = !isShown;
    display.hidden = !isShown || state.displays.length < 2;
    speaker.hidden = !isShown || !sound.isPossible;
    if (sound.isOn) face(speaker, "sound", words.soundOff);
    else face(speaker, "muted", words.soundOn);
    hold.hidden = !isShown || !isTouch;
    hold.setAttribute("aria-pressed", String(state.holds));
    keyboard.hidden = !isShown || !isTouch || isTyping;
    keys.hidden = !isTyping;
    passing.hidden = state.passing === undefined;
    passing.textContent = state.passing === undefined ? "" : words[state.passing];
    drawNote(state);
  }

  let noted = "";
  function drawNote(state: State) {
    const now = card.connect ? noteOf(state, words, card.locale) : { text: words.oldPiWeb };
    note.hidden = now === undefined;
    const text = JSON.stringify(now);
    if (text === noted) return;
    noted = text;
    note.replaceChildren();
    if (!now) return;
    note.append(element("p", "", now.text));
    if (now.why) note.append(element("p", "why", now.why));
    const buttons = element("div", "");
    const button = (label: string, act: () => void) => {
      const made = element("button", "", label);
      made.type = "button";
      made.addEventListener("click", act);
      buttons.append(made);
    };
    if (now.asks) button(words.ask, () => void session.askPermission());
    if (now.again) button(now.again, () => void session.view());
    if (buttons.childElementCount > 0) note.append(buttons);
  }

  // Its own button says itself what it is to do.
  const touched = (event: Event) => { if (!speaker.contains(event.target as Node)) sound.wake(); };
  for (const type of ["pointerup", "keydown"]) root.addEventListener(type, touched, true);

  root.append(pane, keys);
  card.el.replaceChildren(styles, root);
  window.addEventListener("resize", measured);
  window.addEventListener("blur", away);
  stage.field.addEventListener("focus", measured);
  stage.field.addEventListener("blur", measured);
  drawKeys();
  measured();
  session.start();
  return {
    dispose() {
      session.stop();
      sound.close();
      stage.close();
      window.removeEventListener("resize", measured);
      window.removeEventListener("blur", away);
    },
  };
}

/** What stands in the picture's place, and what can be done about it. */
type Note = { text: string; why?: string; again?: string; asks?: boolean };

function noteOf(state: State, words: Words, locale: string): Note | undefined {
  if (state.link === "connecting") return { text: words.connecting };
  if (state.link === "lost") return { text: words.lost };
  if (state.locked) return { text: words.locked };
  if (state.problem) return problemNote(state.problem, words, locale);
  if (state.size) return undefined;
  if (state.tries === 0) return { text: words.starting };
  return { text: words.slow, ...(state.tries >= TELLS_WHY && { why: state.why }) };
}

function problemNote({ code, message, permissions = [], holder = "" }: Problem, words: Words, locale: string): Note {
  switch (code) {
    case "elsewhere": return { text: words.elsewhere, again: words.showHere };
    case "stopped_there": return { text: words.stoppedThere, again: words.again };
    case "no_codecs": return { text: words.noCodecs };
    case "no_driver": return { text: words.noDriver(message), again: words.again };
    case "not_permitted":
      return { text: words.permissions(permissionNames(permissions, locale), holder || "Pi Web"), again: words.again, asks: true };
    default: return { text: words.failed(message), again: words.again };
  }
}
