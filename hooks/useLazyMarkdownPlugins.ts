"use client";

import { useMemo, useState } from "react";
import type { Options } from "react-markdown";
import { rehypeMath, rehypeRawHtml } from "@/lib/markdown";

/**
 * `plugins` for one ReactMarkdown, which renders again once KaTeX or the HTML parser has loaded for
 * something it shows. Markdown that needs neither never loads them or renders twice.
 */
export function useLazyMarkdownPlugins(plugins: Options["rehypePlugins"]): Options["rehypePlugins"] {
  // Counted: a message with both renders again for each.
  const [loads, setLoads] = useState(0);
  return useMemo(() => {
    const options = { onLoaded: () => setLoads(loads + 1) };
    return plugins?.map((plugin) => plugin === rehypeMath ? [rehypeMath, options]
      : plugin === rehypeRawHtml ? [rehypeRawHtml, options]
      : plugin);
  }, [loads, plugins]);
}
