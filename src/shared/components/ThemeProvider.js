"use client";

import { useEffect } from "react";
import useThemeStore from "@/store/themeStore";
import { DARK_MODE_QUERY } from "@/shared/constants/appearance";

export function ThemeProvider({ children }) {
  const initTheme = useThemeStore((state) => state.initTheme);

  useEffect(() => {
    initTheme();
    const media = window.matchMedia(DARK_MODE_QUERY);
    media.addEventListener("change", initTheme);
    return () => media.removeEventListener("change", initTheme);
  }, [initTheme]);

  return <>{children}</>;
}

