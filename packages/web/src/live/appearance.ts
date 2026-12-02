import { accentChoices, accentKey, appearanceEvent, chatFontChoices, chatFontKey, readAccent, readChatFont, readTheme, themeChoices, themeKey } from "./appearance-model.js";
import type { AccentChoice, ChatFontChoice, ThemeChoice } from "./appearance-model.js";
export { accentChoices, accentKey, appearanceEvent, chatFontChoices, chatFontKey, themeChoices, themeKey };
export type { AccentChoice, ChatFontChoice, ThemeChoice };

export interface Appearance {
  readonly chatFont: ChatFontChoice;
  readonly theme: ThemeChoice;
  readonly accent: AccentChoice;
}
export interface AppearanceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
export function readAppearance(storage: AppearanceStorage | undefined): Appearance {
  let chatFont: string | null = null;
  let theme: string | null = null;
  let accent: string | null = null;
  try {
    chatFont = storage?.getItem(chatFontKey) ?? null;
    theme = storage?.getItem(themeKey) ?? null;
    accent = storage?.getItem(accentKey) ?? null;
  } catch {
    chatFont = null;
    theme = null;
    accent = null;
  }
  return { theme: readTheme(theme), accent: readAccent(accent), chatFont: readChatFont(chatFont) };
}
export function writeAppearance(storage: AppearanceStorage | undefined, change: Partial<Appearance>): boolean {
  try {
    if (change.chatFont !== undefined) storage?.setItem(chatFontKey, readChatFont(change.chatFont));
    if (change.theme !== undefined) storage?.setItem(themeKey, change.theme);
    if (change.accent !== undefined) storage?.setItem(accentKey, readAccent(change.accent));
    return storage !== undefined;
  } catch {
    return false;
  }
}
