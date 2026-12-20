"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { THEME_CONFIG } from "@/shared/constants/config";
import { DARK_MODE_QUERY, DEFAULT_APPEARANCE, normalizeAppearance } from "@/shared/constants/appearance";

const useThemeStore = create(
  persist(
    (set, get) => ({
      ...DEFAULT_APPEARANCE,

      setAppearance: (updates) => {
        const appearance = normalizeAppearance({ ...get(), ...updates });
        set(appearance);
        applyAppearance(appearance);
      },

      setTheme: (theme) => get().setAppearance({ theme }),

      toggleTheme: () => {
        const { theme, setTheme } = get();
        const isDark = theme === "dark" || (theme === "system" && window.matchMedia(DARK_MODE_QUERY).matches);
        setTheme(isDark ? "light" : "dark");
      },

      resetAppearance: () => get().setAppearance(DEFAULT_APPEARANCE),
      initTheme: () => applyAppearance(get()),
    }),
    {
      name: THEME_CONFIG.storageKey,
      partialize: normalizeAppearance,
      merge: (saved, current) => ({ ...current, ...normalizeAppearance(saved) }),
    }
  )
);

function applyAppearance({ theme, surface, density, motion, accent }) {
  if (typeof window === "undefined") return;

  const root = document.documentElement;
  root.classList.toggle("dark", theme === "dark" ||
    (theme === "system" && window.matchMedia(DARK_MODE_QUERY).matches));
  root.dataset.surface = surface;
  root.dataset.density = density;
  root.dataset.motion = motion;
  root.style.setProperty("--appearance-accent", accent);
}

export default useThemeStore;

