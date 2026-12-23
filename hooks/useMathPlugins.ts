"use client";

import { useMemo, useState } from "react";
import type { Options } from "react-markdown";
import { rehypeMath } from "@/lib/markdown";

/**
 * `plugins` for one ReactMarkdown, which renders again once KaTeX has loaded for a formula it shows.
 * Markdown without one never loads it or renders twice.
 */
export function useMathPlugins(plugins: Options["rehypePlugins"]): Options["rehypePlugins"] {
  const [loaded, setLoaded] = useState(false);
  return useMemo(
    () => loaded ? plugins : plugins?.map((plugin) => plugin === rehypeMath ? [rehypeMath, { onLoaded: () => setLoaded(true) }] : plugin),
    [loaded, plugins],
  );
}
