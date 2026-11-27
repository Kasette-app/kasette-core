import { tr } from "@/lib/i18n";
/**
 * Themes: a palette (accents + tinted neutrals) × a mode (dark/light). The
 * CSS for each combination lives in globals.css; the visual skins (Lofi and
 * Y2K) also change fonts, borders, shadows and textures, in skins.css. This module only sets `data-palette` / `data-mode` on <html>.
 */

export type PaletteId = "kaspa" | "lofi" | "y2k" | "retro";
export type ThemeMode = "dark" | "light" | "system";

export const PALETTES: { id: PaletteId; label: string; hint: string; swatch: [string, string, string]; skin?: boolean }[] = [
  { id: "kaspa", label: "Kaspa", get hint() { return tr("theme.hint.kaspa"); }, swatch: ["#06070a", "#6cf2a6", "#49d7ff"] },
  // Visual skins: also change fonts, borders, shadows and textures (skins.css).
  { id: "lofi", label: "Lofi", get hint() { return tr("theme.hint.lofi"); }, swatch: ["#17130f", "#f0a872", "#b1bd8e"], skin: true },
  { id: "y2k", label: "Y2K", get hint() { return tr("theme.hint.y2k"); }, swatch: ["#d9e1ea", "#0a5fcc", "#93a4b8"], skin: true },
  // A beveled system skin: gray windows, 2 px light/dark bevels, no radius.
  { id: "retro", label: "Retro OS", hint: "TapeDeck 98", swatch: ["#c9cdc7", "#1f4fa8", "#0a6f8f"], skin: true },
];

export const DEFAULT_PALETTE: PaletteId = "lofi";
export const DEFAULT_MODE: ThemeMode = "dark";

const prefersLight = () => window.matchMedia("(prefers-color-scheme: light)").matches;

export function resolveMode(mode: ThemeMode): "dark" | "light" {
  return mode === "system" ? (prefersLight() ? "light" : "dark") : mode;
}

export function applyTheme(palette: PaletteId, mode: ThemeMode) {
  const root = document.documentElement;
  root.dataset.palette = palette;
  root.dataset.mode = resolveMode(mode);
  // Browser chrome (mobile address bar) follows the page background.
  const bg = getComputedStyle(root).getPropertyValue("--bg").trim();
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", bg);
}

/**
 * Runs before React, in <head>, so the stored theme applies on the first
 * paint (no dark flash for light-theme users). Reads the persisted UI store.
 */
export const THEME_BOOT_SCRIPT = `(function(){var d=document.documentElement,p="${DEFAULT_PALETTE}",m="${DEFAULT_MODE}";try{var s=(JSON.parse(localStorage.getItem("kasette.ui")||"{}").state)||{};p=s.palette||p;m=s.mode||m;}catch(e){}if(m==="system")m=matchMedia("(prefers-color-scheme: light)").matches?"light":"dark";d.dataset.palette=p;d.dataset.mode=m;})();`;
