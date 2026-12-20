import { THEME_CONFIG } from "./config.js";

export const APPEARANCE_OPTIONS = {
  theme: ["light", "dark", "system"],
  surface: ["solid", "glass"],
  density: ["comfortable", "compact"],
  motion: ["system", "reduced"],
};

export const ACCENT_PRESETS = [
  { label: "Coral", value: "#e56a4a" },
  { label: "Blue", value: "#3975da" },
  { label: "Teal", value: "#138578" },
  { label: "Violet", value: "#845bd3" },
  { label: "Rose", value: "#d44974" },
  { label: "Graphite", value: "#68747e" },
];

export const DEFAULT_APPEARANCE = {
  theme: THEME_CONFIG.defaultTheme,
  surface: "solid",
  density: "comfortable",
  motion: "system",
  accent: ACCENT_PRESETS[0].value,
};

export const DARK_MODE_QUERY = "(prefers-color-scheme: dark)";
export const ACCENT_PATTERN = /^#[0-9a-f]{6}$/i;

export function normalizeAppearance(preferences) {
  const result = { ...DEFAULT_APPEARANCE };

  for (const [key, options] of Object.entries(APPEARANCE_OPTIONS)) {
    if (options.includes(preferences?.[key])) result[key] = preferences[key];
  }

  if (typeof preferences?.accent === "string" && ACCENT_PATTERN.test(preferences.accent)) {
    result.accent = preferences.accent.toLowerCase();
  }

  return result;
}

// Use the same normalization rules at first paint, before the client store hydrates.
export const APPEARANCE_INIT_SCRIPT = `
  (() => {
    let saved;
    try {
      saved = JSON.parse(localStorage.getItem(${JSON.stringify(THEME_CONFIG.storageKey)}))?.state;
    } catch {}
    const defaults = ${JSON.stringify(DEFAULT_APPEARANCE)};
    const options = ${JSON.stringify(APPEARANCE_OPTIONS)};
    const root = document.documentElement;
    const theme = options.theme.includes(saved?.theme) ? saved.theme : defaults.theme;
    root.classList.toggle("dark", theme === "dark" ||
      (theme === "system" && window.matchMedia(${JSON.stringify(DARK_MODE_QUERY)}).matches));
    for (const key of ["surface", "density", "motion"]) {
      root.dataset[key] = options[key].includes(saved?.[key]) ? saved[key] : defaults[key];
    }
    const accent = typeof saved?.accent === "string" && ${ACCENT_PATTERN}.test(saved.accent)
      ? saved.accent : defaults.accent;
    root.style.setProperty("--appearance-accent", accent);
  })();
`;
