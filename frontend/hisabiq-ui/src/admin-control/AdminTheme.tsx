import React, { createContext, useContext, useEffect, useState } from 'react';

export type AdminTheme = 'light' | 'dark' | 'system';

const STORAGE_KEY = 'hisabiq-theme';
const isTheme = (value: unknown): value is AdminTheme =>
  value === 'light' || value === 'dark' || value === 'system';

const AdminThemeCtx = createContext<{
  theme: AdminTheme;
  resolvedTheme: 'light' | 'dark';
  setTheme: (theme: AdminTheme) => void;
}>({
  theme: 'system',
  resolvedTheme: 'light',
  setTheme: () => {},
});

/**
 * Hardened-CSP Theme Provider (`style-src 'self'` safe: never mutates `element.style`).
 * Uses `.dark` class + `data-theme` attribute; `color-scheme` is driven purely by CSS.
 */
export function AdminThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, updateTheme] = useState<AdminTheme>(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      return isTheme(saved) ? saved : 'system';
    } catch {
      return 'system';
    }
  });
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia('(prefers-color-scheme: dark)').matches,
  );
  const resolvedTheme = theme === 'system' ? (systemDark ? 'dark' : 'light') : theme;

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setSystemDark(media.matches);
    onChange();
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', resolvedTheme === 'dark');
    root.dataset.theme = resolvedTheme;
  }, [resolvedTheme]);

  const setTheme = (next: AdminTheme) => {
    updateTheme(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
  };

  return (
    <AdminThemeCtx.Provider value={{ theme, resolvedTheme, setTheme }}>
      {children}
    </AdminThemeCtx.Provider>
  );
}

export function useAdminTheme() {
  return useContext(AdminThemeCtx);
}
