/**
 * Theme choice (Abder's spec): "system" follows the device; "light" or "dark"
 * is the person's own choice from Profile. public/theme-init.js applies the
 * same rule before first paint.
 */
export type ThemeChoice = "system" | "light" | "dark";
const KEY = "madeea-academy-theme";

export function getThemeChoice(): ThemeChoice {
  try {
    const t = localStorage.getItem(KEY);
    return t === "light" || t === "dark" ? t : "system";
  } catch {
    return "system";
  }
}

function resolved(choice: ThemeChoice): "light" | "dark" {
  if (choice !== "system") return choice;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function applyTheme(choice: ThemeChoice = getThemeChoice()) {
  document.documentElement.setAttribute("data-theme", resolved(choice));
}

export function setThemeChoice(choice: ThemeChoice) {
  try {
    if (choice === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, choice);
  } catch { /* private mode: still applies for this visit */ }
  applyTheme(choice);
}

/** Keep "system" in step when the device switches between light and dark. */
export function watchSystemTheme() {
  const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
  if (!mq) return () => {};
  const on = () => { if (getThemeChoice() === "system") applyTheme("system"); };
  mq.addEventListener("change", on);
  return () => mq.removeEventListener("change", on);
}
