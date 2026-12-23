import { text } from "@super-agent2/catalog";
import {
  type BrainChoice, brainModels, effortLabel, type HiddenLevels, levelsOf, type ProviderState, visibleEfforts,
  difficulties,
  type DifficultyRow,
  machineChoices,
  type ModelChoice,
  offeredAnywhere,
  type Provider,
  type SettingsSnapshot,
  tableEngines,
  type TableEngine,
  withCell,
  defaultHiddenLevels,
} from "@super-agent2/protocol";
import { useEffect, useState } from "react";
import { modelName } from "../BrainPicker.js";
import { programForProvider, useHiddenLevels } from "../../live/features.js";
import { movedEarlier, pairKey, pairOptions, type PairOption, type ProviderRow, providerRows, withChoice } from "../../live/settings.js";
import { Icon } from "../../parts/icons.js";
import { IconButton } from "../../ui/Button.js";
import { Item, ItemActions, ItemContent, ItemGroup, ItemMedia, ItemTitle, SettingsLinkRow, SettingsRow, SettingsSection, SwitchField } from "../../ui/Settings.js";
import { FieldError, type PageContext, PendingChanges, type SettingsActions, useDetailTitle } from "./common.js";

type TableEngineOnly = Exclude<TableEngine, "antigravity">;

function ModelPairSelect({ choice, options, label, disabled, invalid, change }: { readonly choice: ModelChoice; readonly options: readonly PairOption[]; readonly label: string; readonly disabled?: boolean; readonly invalid?: boolean; readonly change: (choice: ModelChoice) => void }) {
  return <select className="ui-native-select settings-modal-select model-select" data-size="sm" aria-label={label} aria-invalid={invalid || undefined}
    value={pairKey(choice.model, choice.effort)} disabled={disabled || options.length < 2}
    onChange={(event) => {
      const option = options.find((item) => pairKey(item.model, item.effort) === event.target.value);
      if (option !== undefined) change({ model: option.model, effort: option.effort });
    }}>
    {options.map((option) => <option key={pairKey(option.model, option.effort)} value={pairKey(option.model, option.effort)}>{`${option.model} · ${option.effort}`}</option>)}
  </select>;
}

function BrainDefault({ state, change, disabled }: { readonly state: ProviderState; readonly change: (choice: BrainChoice) => void; readonly disabled: boolean }) {
  const hidden = useHiddenLevels()[state.provider];
  const pairs = withChoice(brainModels(state).flatMap(({ id, efforts }) =>
    (efforts.length ? visibleEfforts(hidden, efforts, id === state.model ? state.effort : null) : [""]).map((effort) => ({ model: id, effort, offered: true }))), state);
  return <select className="ui-native-select settings-modal-select brain-default" data-size="sm"
    aria-label={text("models.choice", { name: text(`provider.${state.provider}`) })} disabled={disabled || pairs.length < 2}
    value={pairKey(state.model, state.effort)} onChange={(event) => {
      const pair = pairs.find((item) => pairKey(item.model, item.effort) === event.target.value);
      if (pair) change({ provider: state.provider, model: pair.model, effort: pair.effort });
    }}>
    {pairs.map(({ model, effort }) => <option key={pairKey(model, effort)} value={pairKey(model, effort)}>
      {[modelName(model), effortLabel(state.provider, effort)].filter(Boolean).join(" · ")}
    </option>)}
  </select>;
}

function ProviderOrder({ title, rows, moving, move, change }: { readonly change?: (selection: BrainChoice) => void; readonly title: string; readonly rows: readonly ProviderRow[]; readonly moving: boolean; readonly move: (provider: Provider) => void }) {
  return <SettingsSection title={title}>
    <ItemGroup role="list" aria-label={title}>
      {rows.map((row, index) => (
        <Item key={row.provider} className="settings-modal-row" role="listitem">
          <ItemMedia><span className="settings-order num">{index + 1}</span></ItemMedia>
          <ItemContent>
            <ItemTitle>{text(`provider.${row.provider}`)}</ItemTitle>
            {row.state && change && <BrainDefault state={row.state} change={change} disabled={moving} />}
          </ItemContent>
          {index === 0 ? null : <ItemActions>
            <IconButton label={`${text(`provider.${row.provider}`)} ${text("models.earlier")}`} tooltip={text("models.earlier")} disabled={moving} onClick={() => move(row.provider)}><Icon name="up" /></IconButton>
          </ItemActions>}
        </Item>
      ))}
    </ItemGroup>
  </SettingsSection>;
}

function LevelSwitches({ settings, actions, provider }: { readonly settings: SettingsSnapshot; readonly actions: SettingsActions; readonly provider: Provider }) {
  const hidden: HiddenLevels = settings.hiddenLevels ?? defaultHiddenLevels;
  const [busy, setBusy] = useState(false);
  const levels = levelsOf(settings.brain.providers.find((state) => state.provider === provider)?.models ?? [], hidden[provider]);
  if (levels.length === 0) return null;
  const toggle = (level: string, visible: boolean) => {
    setBusy(true);
    const next = visible ? hidden[provider].filter((item) => item !== level) : [...hidden[provider], level];
    void actions.setHiddenLevels({ provider, hidden: next }).finally(() => setBusy(false));
  };
  return <SettingsSection title={text("models.levels", { name: text(`provider.${provider}`) })} className="model-levels">
    <ItemGroup>
      {levels.map((level) => <SwitchField key={level} label={effortLabel(provider, level)} checked={!hidden[provider].includes(level)} disabled={busy}
        onChange={(visible) => toggle(level, visible)} />)}
    </ItemGroup>
  </SettingsSection>;
}

function enginesOf(settings: SettingsSnapshot): TableEngine[] {
  const features = settings.features;
  return tableEngines.filter((engine) => features === undefined || features.workerPrograms.includes(engine));
}

function summaryOf(settings: SettingsSnapshot, engine: TableEngine): string {
  const models = engine === "antigravity" ? settings.table.antigravity.map((pair) => pair.model) : difficulties.map((difficulty) => settings.table[engine][difficulty].model);
  return [...new Set(models)].join(" · ");
}

function ModelList({ settings, actions, page }: { readonly settings: SettingsSnapshot; readonly actions: SettingsActions; readonly page: PageContext }) {
  const [moving, setMoving] = useState(false);
  const features = settings.features;
  const workers = providerRows(settings.workerOrder).filter(({ provider }) => features === undefined || features.workerPrograms.includes(programForProvider[provider]));
  const brain = providerRows(settings.brain.order, settings.brain.providers).filter(({ provider }) => features === undefined || features.brainProviders.includes(provider));
  const move = (role: "brain" | "worker", provider: Provider) => {
    if (moving) return;
    const order = role === "brain" ? settings.brain.order : settings.workerOrder;
    const visible = (role === "brain" ? brain : workers).map((row) => row.provider);
    setMoving(true);
    void actions.setOrder(role, movedEarlier(order, provider, visible)).finally(() => setMoving(false));
  };
  const engines = enginesOf(settings);
  return <>
    {workers.length === 0 ? null : <ProviderOrder title={text("models.worker")} rows={workers} moving={moving} move={(provider) => move("worker", provider)} />}
    {brain.length === 0 ? null : <ProviderOrder title={text("models.brain")} rows={brain} moving={moving} move={(provider) => move("brain", provider)} change={(selection) => {
      setMoving(true);
      void actions.setBrainDefault(selection).finally(() => setMoving(false));
    }} />}
    {brain.map(({ provider }) => <LevelSwitches key={provider} settings={settings} actions={actions} provider={provider} />)}
    {engines.length === 0 ? null : <SettingsSection title={text("models.engines")}>
      <ItemGroup>
        {engines.map((engine) => <SettingsLinkRow key={engine} link={page.at(engine)} label={text("settings.open", { name: text(`engine.${engine}`) })}
          title={text(`engine.${engine}`)} description={<span className="mono">{summaryOf(settings, engine)}</span>} />)}
      </ItemGroup>
    </SettingsSection>}
  </>;
}

function EngineTable({ engine, settings, actions }: { readonly engine: TableEngineOnly; readonly settings: SettingsSnapshot; readonly actions: SettingsActions }) {
  useDetailTitle(text(`engine.${engine}`));
  const current = settings.table[engine];
  const currentKey = JSON.stringify(current);
  const hidden = settings.hiddenLevels ?? defaultHiddenLevels;
  const [draft, setDraft] = useState<DifficultyRow>(current);
  const [state, setState] = useState<"idle" | "sending" | "unsupported">("idle");
  useEffect(() => { setDraft(current); setState("idle"); }, [currentKey]);
  const machines = machineChoices(settings.machines);
  const dirty = JSON.stringify(draft) !== currentKey;
  const save = async () => {
    setState("sending");
    let table = settings.table;
    for (const difficulty of difficulties) table = withCell(table, { engine, difficulty, ...draft[difficulty] });
    const outcome = await actions.setTable(table);
    if (outcome === "saved") actions.notify(text("settings.saved"), "success");
    setState(outcome === "unsupported" ? "unsupported" : "idle");
  };
  return <SettingsSection title={text("models.byDifficulty")}>
    <ItemGroup>
      {difficulties.map((difficulty) => {
        const picked = draft[difficulty];
        const unoffered = state === "unsupported" && pairKey(picked.model, picked.effort) !== pairKey(current[difficulty].model, current[difficulty].effort) && !offeredAnywhere(machines, engine, picked.model, picked.effort);
        const title = text(`ticket.difficulty.${difficulty}`);
        return <SettingsRow key={difficulty} title={title}
          description={unoffered ? <span className="ui-field-error" role="alert">{text("models.unoffered", { model: picked.model, effort: picked.effort })}</span> : undefined}>
          <ModelPairSelect choice={picked} options={withChoice(pairOptions(machines, engine, current[difficulty], hidden), picked)} invalid={unoffered}
            label={text("models.choice", { name: `${text(`engine.${engine}`)} ${title}` })} disabled={state === "sending"}
            change={(choice) => { setDraft({ ...draft, [difficulty]: choice }); setState("idle"); }} />
        </SettingsRow>;
      })}
    </ItemGroup>
    <PendingChanges dirty={dirty} busy={state === "sending"} reset={() => { setDraft(current); setState("idle"); }} save={() => void save()} />
  </SettingsSection>;
}

function AntigravityModels({ settings, actions }: { readonly settings: SettingsSnapshot; readonly actions: SettingsActions }) {
  useDetailTitle(text("engine.antigravity"));
  const current = settings.table.antigravity;
  const currentKey = JSON.stringify(current);
  const [pairs, setPairs] = useState(current);
  const [state, setState] = useState<"idle" | "sending" | "unsupported">("idle");
  useEffect(() => { setPairs(current); setState("idle"); }, [currentKey]);
  const options = pairOptions(machineChoices(settings.machines), "antigravity");
  const extra = options.find((option) => !pairs.some((pair) => pair.model === option.model && pair.effort === option.effort));
  const dirty = JSON.stringify(pairs) !== currentKey;
  const sending = state === "sending";
  const update = (next: ModelChoice[]) => { setPairs(next); setState("idle"); };
  const earlier = (index: number) => {
    const previous = pairs[index - 1];
    const pair = pairs[index];
    if (previous === undefined || pair === undefined) return;
    const next = [...pairs];
    next[index - 1] = pair;
    next[index] = previous;
    update(next);
  };
  const save = async () => {
    setState("sending");
    const outcome = await actions.setTable({ ...settings.table, antigravity: pairs });
    if (outcome === "saved") actions.notify(text("settings.saved"), "success");
    setState(outcome === "unsupported" ? "unsupported" : "idle");
  };
  return <SettingsSection title={text("models.order")} actions={
    <button className="ui-button ui-button-variant-outline ui-button-size-sm" type="button" disabled={sending || extra === undefined}
      onClick={() => { if (extra !== undefined) update([...pairs, { model: extra.model, effort: extra.effort }]); }}><Icon name="plus" size={14} />{text("models.add")}</button>
  }>
    <ItemGroup role="list" aria-label={text("engine.antigravity")}>
      {pairs.map((pair, index) => (
        <Item key={index} className="settings-modal-row" role="listitem">
          <ItemMedia><span className="settings-order num">{index + 1}</span></ItemMedia>
          <ItemContent>
            <ModelPairSelect choice={pair} options={withChoice(options, pair)} label={text("models.choice", { name: `${text("engine.antigravity")} ${index + 1}` })} disabled={sending}
              change={(choice) => update(pairs.map((item, position) => position === index ? choice : item))} />
          </ItemContent>
          <ItemActions>
            <IconButton label={text("models.earlier")} disabled={sending || index === 0} onClick={() => earlier(index)}><Icon name="up" /></IconButton>
            <IconButton label={text("models.remove")} disabled={sending || pairs.length === 1} onClick={() => update(pairs.filter((_, position) => position !== index))}><Icon name="x" /></IconButton>
          </ItemActions>
        </Item>
      ))}
    </ItemGroup>
    {state === "unsupported" ? <FieldError>{text("models.unofferedRow")}</FieldError> : null}
    <PendingChanges dirty={dirty} busy={sending} reset={() => update(current)} save={() => void save()} />
  </SettingsSection>;
}

export function ModelsPage({ settings, actions, page, detail }: { readonly settings: SettingsSnapshot; readonly actions: SettingsActions; readonly page: PageContext; readonly detail: string | undefined }) {
  const engine = enginesOf(settings).find((item) => item === detail);
  if (engine === "antigravity") return <AntigravityModels settings={settings} actions={actions} />;
  if (engine !== undefined) return <EngineTable key={engine} engine={engine} settings={settings} actions={actions} />;
  return <ModelList settings={settings} actions={actions} page={page} />;
}
