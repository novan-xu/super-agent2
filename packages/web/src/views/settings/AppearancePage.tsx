import { text } from "@super-agent2/catalog";
import { useId, useState } from "react";
import { accentChoices, chatFontChoices, type Appearance, themeChoices } from "../../live/appearance.js";
import { accentColor, accentColors } from "../../live/appearance-model.js";
import { keyboardDiagnosticsEnabled, setKeyboardDiagnostics } from "../../parts/keyboard-diagnostics.js";
import { cx } from "../../ui/cx.js";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle, SettingsRow, SettingsSection, SwitchField } from "../../ui/Settings.js";

const hexColor = /^#[0-9a-f]{6}$/i;

export function AppearancePage({ appearance, choose, clearCache, phone = false }: { readonly clearCache?: () => Promise<boolean>; readonly appearance: Appearance; readonly choose: (change: Partial<Appearance>) => void; readonly phone?: boolean }) {
  const id = useId();
  const custom = appearance.accent.startsWith("#");
  const [diagnostics, setDiagnostics] = useState(keyboardDiagnosticsEnabled);
  const [clearing, setClearing] = useState(false);
  const clear = async () => {
    setClearing(true);
    try {
      await clearCache?.();
    } finally {
      setClearing(false);
    }
  };
  return <SettingsSection className="appearance-settings">
    <ItemGroup>
      <SettingsRow title={text("appearance.theme")} labelFor={`${id}-theme`}>
        <select className="ui-native-select settings-modal-select" data-size="sm" id={`${id}-theme`} value={appearance.theme}
          onChange={(event) => { const theme = themeChoices.find((choice) => choice === event.target.value); if (theme !== undefined) choose({ theme }); }}>
          {themeChoices.map((choice) => <option key={choice} value={choice}>{text(`appearance.theme.${choice}`)}</option>)}
        </select>
      </SettingsRow>
      <Item className="settings-modal-row accent-row">
        <ItemContent>
          <ItemTitle id={`${id}-accent`}>{text("appearance.accent")}</ItemTitle>
        </ItemContent>
        <fieldset className="logo-color-grid" aria-labelledby={`${id}-accent`}>
          {accentChoices.map((choice) => (
            <button key={choice} type="button" className={cx("ui-button ui-button-variant-ghost logo-color-choice", appearance.accent === choice && "logo-color-choice-selected")}
              aria-label={text(`appearance.accent.${choice}`)} title={text(`appearance.accent.${choice}`)} aria-pressed={appearance.accent === choice}
              onClick={() => choose({ accent: choice })}>
              <span className="logo-color-swatch" style={{ background: accentColors[choice] }} />
            </button>
          ))}
        </fieldset>
      </Item>
      <SettingsRow title={text("appearance.accent.custom")} labelFor={`${id}-custom`}>
        <span className="accent-custom">
          <input className={cx("accent-custom-swatch", custom && "is-on")} id={`${id}-custom`} type="color" value={accentColor(appearance.accent)}
            onChange={(event) => choose({ accent: event.target.value as `#${string}` })} />
          <input key={appearance.accent} className="ui-input mono accent-hex" data-size="sm" aria-label={text("appearance.accent.hex")} defaultValue={accentColor(appearance.accent)} maxLength={7} spellCheck={false}
            onChange={(event) => { if (hexColor.test(event.target.value)) choose({ accent: event.target.value.toLowerCase() as `#${string}` }); }} />
        </span>
      </SettingsRow>
      <Item className="settings-modal-row">
        <ItemContent>
          <ItemTitle><label htmlFor={`${id}-font`}>{text("appearance.chatFont")}</label></ItemTitle>
          <ItemDescription className="chat-font-sample">{text("appearance.chatFont.sample")}</ItemDescription>
        </ItemContent>
        <select className="ui-native-select settings-modal-select" data-size="sm" id={`${id}-font`} value={appearance.chatFont}
          onChange={(event) => { const chatFont = chatFontChoices.find((choice) => choice === event.target.value); if (chatFont !== undefined) choose({ chatFont }); }}>
          {chatFontChoices.map((choice) => <option key={choice} value={choice}>{text(`appearance.chatFont.${choice}`)}</option>)}
        </select>
      </Item>
      {phone ? <SwitchField label={text("appearance.keyboardDiagnostics")} checked={diagnostics}
        onChange={(value) => { setDiagnostics(value); setKeyboardDiagnostics(value); }} /> : null}
      {clearCache === undefined ? null : <SettingsRow title={text("cache.title")} description={text("cache.description")}>
        <button className={cx("ui-button ui-button-variant-outline ui-button-size-sm", clearing && "is-busy")} type="button" disabled={clearing} aria-busy={clearing || undefined}
          onClick={() => void clear()}>{text("cache.clear")}</button>
      </SettingsRow>}
    </ItemGroup>
  </SettingsSection>;
}
