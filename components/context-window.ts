"use client";

import { createContext } from "react";

/** The context window of the session's model, once its runtime reported it. Only a
 *  truncation notice reads it, so its arrival re-renders no other row of the transcript. */
export const ContextWindowContext = createContext<number | undefined>(undefined);
