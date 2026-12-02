// Syntax highlighting with Shiki
import { createHighlighterCore, type HighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";

// Import only specific language grammars we need
import bash from "shiki/langs/bash.mjs";
import css from "shiki/langs/css.mjs";
import dockerfile from "shiki/langs/dockerfile.mjs";
import go from "shiki/langs/go.mjs";
import html from "shiki/langs/html.mjs";
import javascript from "shiki/langs/javascript.mjs";
import json from "shiki/langs/json.mjs";
import jsx from "shiki/langs/jsx.mjs";
import markdown from "shiki/langs/markdown.mjs";
import python from "shiki/langs/python.mjs";
import rust from "shiki/langs/rust.mjs";
import shell from "shiki/langs/shellscript.mjs";
import sql from "shiki/langs/sql.mjs";
import toml from "shiki/langs/toml.mjs";
import tsx from "shiki/langs/tsx.mjs";
import typescript from "shiki/langs/typescript.mjs";
import xml from "shiki/langs/xml.mjs";
import yaml from "shiki/langs/yaml.mjs";

const DEFAULT_CODE_THEME = "github-dark";

// Bundled Shiki themes that can be loaded by name.
const SUPPORTED_CODE_THEMES = new Set([
  "github-dark",
  "github-light",
  "nord",
  "dracula",
  "monokai",
  "solarized-dark",
  "solarized-light",
]);

// Lazy-initialized highlighter singleton and in-flight promises (dedupes concurrent loads).
let highlighter: HighlighterCore | null = null;
let highlighterInitPromise: Promise<HighlighterCore> | null = null;
const loadedThemes = new Set<string>();
const themeLoadPromises = new Map<string, Promise<void>>();

// Pure function: normalize a requested Shiki theme name to a bundled theme.
export const resolveSupportedCodeTheme = (themeName: string | undefined): string =>
  themeName && SUPPORTED_CODE_THEMES.has(themeName) ? themeName : DEFAULT_CODE_THEME;

// Pure function: dynamically import a bundled theme
// biome-ignore lint/suspicious/noExplicitAny: Shiki theme type compatibility
const loadTheme = async (themeName: string): Promise<any> => {
  switch (themeName) {
    case "github-dark":
      return (await import("shiki/themes/github-dark.mjs")).default;
    case "github-light":
      return (await import("shiki/themes/github-light.mjs")).default;
    case "nord":
      return (await import("shiki/themes/nord.mjs")).default;
    case "dracula":
      return (await import("shiki/themes/dracula.mjs")).default;
    case "monokai":
      return (await import("shiki/themes/monokai.mjs")).default;
    case "solarized-dark":
      return (await import("shiki/themes/solarized-dark.mjs")).default;
    case "solarized-light":
      return (await import("shiki/themes/solarized-light.mjs")).default;
    default:
      return (await import("shiki/themes/github-dark.mjs")).default;
  }
};

// Map of language names to their grammar modules (these are arrays)
const languageModules = {
  javascript,
  typescript,
  jsx,
  tsx,
  json,
  html,
  css,
  python,
  rust,
  go,
  bash,
  shell,
  sql,
  yaml,
  toml,
  markdown,
  xml,
  dockerfile,
};

// Side effect: ensure `themeName` is loaded onto `hl`, deduplicating concurrent loads.
const ensureThemeLoaded = async (hl: HighlighterCore, themeName: string): Promise<void> => {
  if (loadedThemes.has(themeName)) {
    return;
  }

  let pending = themeLoadPromises.get(themeName);
  if (!pending) {
    pending = (async () => {
      const theme = await loadTheme(themeName);
      await hl.loadTheme(theme);
      loadedThemes.add(themeName);
    })();
    themeLoadPromises.set(themeName, pending);
    try {
      await pending;
    } finally {
      themeLoadPromises.delete(themeName);
    }
    return;
  }

  await pending;
};

// Side effect: initialize highlighter with only the languages we need
const getHighlighter = async (themeName: string): Promise<HighlighterCore> => {
  if (!highlighter) {
    if (!highlighterInitPromise) {
      highlighterInitPromise = (async () => {
        const allLangs = Object.values(languageModules).flat();
        const theme = await loadTheme(themeName);
        const created = await createHighlighterCore({
          langs: allLangs,
          themes: [theme],
          engine: createJavaScriptRegexEngine(),
        });
        loadedThemes.add(themeName);
        highlighter = created;
        return created;
      })();
    }

    try {
      const hl = await highlighterInitPromise;
      await ensureThemeLoaded(hl, themeName);
      return hl;
    } catch (error) {
      highlighterInitPromise = null;
      throw error;
    }
  }

  await ensureThemeLoaded(highlighter, themeName);
  return highlighter;
};

type SupportedLanguage = keyof typeof languageModules;

// Pure function: detect language from code fence or auto-detect
const detectLanguage = (lang: string | undefined): SupportedLanguage | "plaintext" => {
  if (!lang) {
    return "plaintext";
  }

  // Normalize common aliases (only for grammars that are actually bundled)
  const langLower = lang.toLowerCase();
  const aliases: Record<string, SupportedLanguage> = {
    js: "javascript",
    ts: "typescript",
    py: "python",
    sh: "bash",
    yml: "yaml",
    rs: "rust",
  };

  const normalized = aliases[langLower] || langLower;

  // Check if it's a supported language
  return normalized in languageModules ? (normalized as SupportedLanguage) : "plaintext";
};

// Side effect: highlight code with Shiki
export const highlightCode = async (
  code: string,
  lang: string | undefined,
  codeTheme?: string
): Promise<string> => {
  try {
    const language = detectLanguage(lang);
    const shikiTheme = resolveSupportedCodeTheme(codeTheme);

    // Get highlighter instance (lazy-loaded with theme)
    const hl = await getHighlighter(shikiTheme);

    // Use highlighter's codeToHtml method
    const htmlOutput = hl.codeToHtml(code, {
      lang: language,
      theme: shikiTheme,
    });

    return htmlOutput;
  } catch (error) {
    console.error("Syntax highlighting failed:", error);
    // Fallback to plain text
    const escaped = code.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return `<pre><code>${escaped}</code></pre>`;
  }
};
