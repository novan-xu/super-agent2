import { text } from "@super-agent2/catalog";
import { brainModels, type BrainChoice, type BrainSettings, effortLabel, type HiddenLevels, nextBrainProvider, type ProgramModel, type ProviderState, type Provider, visibleEfforts } from "@super-agent2/protocol";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useHiddenLevels } from "../live/features.js";
import { Icon } from "../parts/icons.js";

const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

export function modelName(id: string): string {
  if (id.startsWith("gpt-")) return id.split("-").map((part, index) => index === 0 ? "GPT" : capital(part)).join(" ").replace(/^GPT /, "GPT-");
  if (id.startsWith("claude-")) return id.replace(/-(\d+)-(\d+)(?=-|$)/, "-$1.$2").split("-").map(capital).join(" ");
  if (id.startsWith("deepseek-")) return id.split("-").map((part, index) => index === 0 ? "DeepSeek" : capital(part)).join(" ");
  return id;
}

export const effortName = (provider: Provider, effort: string) => effortLabel(provider, effort);

export function initialChoice(state: ProviderState, model: ProgramModel, hidden: HiddenLevels): BrainChoice {
  const efforts = visibleEfforts(hidden[state.provider], model.efforts, state.effort);
  const effort = [state.effort, "high", "medium"].find((level) => efforts.includes(level)) ?? efforts[0] ?? "";
  return { provider: state.provider, model: model.id, effort };
}

export function BrainPicker({ brain, choice, change, disabled }: {
  readonly brain: BrainSettings;
  readonly choice: BrainChoice | null;
  readonly change: (next: BrainChoice | null) => void;
  readonly disabled: boolean;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [list, setList] = useState(false);
  const states = brain.order.flatMap((provider) => brain.providers.filter((item) => item.provider === provider));
  const current = choice ?? nextBrainProvider(brain.order, brain.providers, Date.now());
  const state = states.find((item) => item.provider === current?.provider);
  const model = state && brainModels(state).find((item) => item.id === current?.model);
  const hidden = useHiddenLevels();
  const efforts = visibleEfforts(hidden[current?.provider ?? "gpt"], model?.efforts ?? [], current?.effort ?? null);
  const position = Math.max(0, efforts.indexOf(current?.effort ?? ""));
  const place = () => {
    const box = trigger.current?.getBoundingClientRect();
    const popup = panel.current;
    if (!box || !popup) return;
    const top = box.top - 10;
    popup.style.bottom = `${window.innerHeight - top}px`;
    popup.style.maxHeight = `${Math.max(0, top - (window.visualViewport?.offsetTop ?? 0) - 10)}px`;
    popup.style.setProperty("--trigger-right", `${box.right}px`);
  };
  useLayoutEffect(() => {
    if (!open) return;
    place();
    const target = panel.current?.querySelector<HTMLButtonElement>(list ? '[aria-pressed="true"]' : ".brain-model-name");
    target?.focus({ preventScroll: true });
    if (list) target?.scrollIntoView?.({ block: "nearest" });
    window.addEventListener("resize", place);
    window.visualViewport?.addEventListener("resize", place);
    return () => {
      window.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("resize", place);
    };
  }, [list, open]);
  if (!current) return null;
  const label = modelName(current.model);
  const level = effortName(current.provider, current.effort);
  const choose = (selection: BrainChoice | null) => {
    change(selection);
    setList(false);
  };
  return <>
    <button type="button" className="brain-pill" ref={trigger} popoverTarget={id} disabled={disabled}
      title={text("models.choice", { name: text("models.brain") })} aria-haspopup="dialog">
      <span>{label}</span>{level && <span>{level}</span>}<Icon name="down" size={12} />
    </button>
    <div className="brain-picker" ref={panel} id={id} popover="auto" role="dialog" aria-label={text("composer.selectModel")}
      onToggle={(event) => {
        const shown = event.currentTarget.matches(":popover-open");
        setOpen(shown);
        if (!shown) setList(false);
      }}>
      {list ? <>
        <button type="button" className="brain-model-back" onClick={() => setList(false)}><Icon name="back" size={16} />{text("composer.selectModel")}</button>
        <div className="brain-model-options">
          <button type="button" aria-pressed={!choice} onClick={() => choose(null)}>
            <span>{text("composer.default")}<small>{text("composer.recommended")}</small></span>
            {!choice && <Icon name="check" size={17} />}
          </button>
          {states.map((provider) => <div key={provider.provider} role="group" aria-label={text(`provider.${provider.provider}`)}>
            {brainModels(provider).map((item) => {
              const selected = choice?.provider === provider.provider && choice.model === item.id;
              return <button type="button" key={item.id} aria-pressed={selected}
                onClick={() => choose(selected ? choice : initialChoice(provider, item, hidden))}>
                <span>{modelName(item.id)}</span>{selected && <Icon name="check" size={17} />}
              </button>;
            })}
          </div>)}
        </div>
      </> : <div className="brain-effort">
        {level && <strong>{level}</strong>}
        <button type="button" className="brain-model-name" onClick={() => setList(true)}>
          <span>{label}</span><Icon name="chev" size={16} />
        </button>
        {efforts.length > 0 && <div className="brain-levels">
          <div className="brain-slider">
            <div aria-hidden="true" className="brain-stops">
              <span style={{ width: `${position * 100 / Math.max(1, efforts.length - 1)}%` }} />
              {efforts.map((effort, index) => <i key={effort} data-active={index <= position || undefined} />)}
            </div>
            <input type="range" min={0} max={efforts.length - 1} step={1} value={position} disabled={efforts.length === 1}
              aria-label={text("composer.reasoning")} aria-valuetext={level}
              onChange={(event) => change({ provider: current.provider, model: current.model, effort: efforts[event.target.valueAsNumber]! })} />
          </div>
          <button type="button" aria-label={text("composer.reset")} title={text("composer.reset")} onClick={() => choose(null)}>
            <Icon name="reset" size={17} />
          </button>
        </div>}
      </div>}
    </div>
  </>;
}
