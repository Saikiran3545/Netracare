"use client";

import { useLayoutEffect } from "react";

const THEME_KEY = "netracare.theme";

function MoonIcon() {
  return (
    <svg
      className="theme-icon-moon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M20.5 14.4A8.6 8.6 0 0 1 9.6 3.5a8.6 8.6 0 1 0 10.9 10.9Z" />
    </svg>
  );
}

function SunIcon() {
  return (
    <svg
      className="theme-icon-sun"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="4.2" />
      <path d="M12 2.4v2.2M12 19.4v2.2M4.5 4.5l1.6 1.6M17.9 17.9l1.6 1.6M2.4 12h2.2M19.4 12h2.2M4.5 19.5l1.6-1.6M17.9 6.1l1.6-1.6" />
    </svg>
  );
}

export function ThemeToggle() {
  // The inline script in the root layout sets the theme before paint. React's
  // development Strict Mode remount can reset <html> attributes, so re-apply
  // the stored choice here. This is a no-op in production.
  useLayoutEffect(() => {
    try {
      const stored = localStorage.getItem(THEME_KEY);
      if (stored === "light" || stored === "dark") {
        document.documentElement.setAttribute("data-theme", stored);
      }
    } catch {
      // Storage can be unavailable (private mode); the inline script covers it.
    }
  }, []);

  const toggleTheme = () => {
    const root = document.documentElement;
    const next = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
    root.setAttribute("data-theme", next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // The switch still works for the current page view.
    }
  };

  return (
    <button
      type="button"
      className="theme-toggle"
      onClick={toggleTheme}
      aria-label="Toggle light and dark theme"
      title="Toggle light and dark theme"
    >
      <span className="theme-toggle-icon" aria-hidden="true">
        <MoonIcon />
        <SunIcon />
      </span>
      <span className="theme-toggle-text" aria-hidden="true">
        <span className="theme-text-dark">Dark</span>
        <span className="theme-text-light">Light</span>
      </span>
    </button>
  );
}
