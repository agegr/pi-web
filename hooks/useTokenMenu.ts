"use client";

import { useCallback, useState } from "react";

// A composer menu that follows a token in the draft (`/command`, `@file`, `#session`): it opens
// whenever the token appears or changes, Esc closes it until the token changes again, and a new
// token selects its first row. The menu is derived from the token in the same render, so it
// never shows a frame behind the draft; the selection stays within the rows there are.

interface TokenMenuState {
  /** The token this state is for; any other token starts afresh. */
  key: string | null;
  open: boolean;
  index: number;
}

export interface TokenMenu {
  open: boolean;
  /** The selected row, within the rows there are (0 when there are none). */
  index: number;
  select: (index: number) => void;
  /** Closes the menu until the token changes. */
  close: () => void;
}

const freshState = (key: string | null): TokenMenuState => ({ key, open: key !== null, index: 0 });

/** `tokenKey`: the token as the menu should tell it apart, or null with no token. */
export function useTokenMenu(tokenKey: string | null, itemCount: number): TokenMenu {
  const [stored, setStored] = useState(() => freshState(tokenKey));
  // A changed token resets the menu, and fewer rows than the selection moves it to the last one,
  // both while rendering (React's pattern for state that follows an input), not in an effect a
  // frame later. The move is kept: rows that come back later leave the selection where it is.
  let state = stored.key === tokenKey ? stored : freshState(tokenKey);
  const lastIndex = Math.max(0, itemCount - 1);
  if (state.index > lastIndex) state = { ...state, index: lastIndex };
  if (state !== stored) setStored(state);
  const select = useCallback((index: number) => setStored((previous) => ({ ...previous, index })), []);
  const close = useCallback(() => setStored((previous) => ({ ...previous, open: false })), []);
  return {
    open: state.open,
    index: state.index,
    select,
    close,
  };
}
