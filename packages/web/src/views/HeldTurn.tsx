import { text } from "@super-agent2/catalog";
import { brainModels, type BrainChoice, type BrainSettings } from "@super-agent2/protocol";
import type { ReactNode } from "react";
import { useHiddenLevels } from "../live/features.js";
import { Icon } from "../parts/icons.js";
import { buttonClass } from "../ui/Button.js";
import { Menu, MenuItem } from "../ui/Menu.js";
import { initialChoice, modelName } from "./BrainPicker.js";
import { momentOf } from "./TicketParts.js";

export interface HeldActions {
  readonly cancel: (conversation: string) => void;
  readonly retry: (conversation: string, choice: BrainChoice) => void;
}

export function HeldTurn({ conversation, until, now, brain, actions, topic }: {
  readonly conversation: string;
  readonly until: number;
  readonly now: number;
  readonly brain?: BrainSettings | undefined;
  readonly actions: HeldActions;
  readonly topic?: ReactNode;
}) {
  const hidden = useHiddenLevels();
  const states = brain?.order.flatMap((provider) => brain.providers.filter((item) => item.provider === provider)) ?? [];
  return <div className="brain-status brain-held">
    {topic}
    <span role="status">{text("brain.resumeAt", { time: momentOf(until, now) })}</span>
    <button type="button" className={buttonClass("ghost", "sm")} onClick={() => actions.cancel(conversation)}>{text("brain.resumeCancel")}</button>
    {states.length === 0 ? null : <Menu label={text("brain.resumeRetry")} trigger={(props) =>
      <button {...props} type="button" className={buttonClass("ghost", "sm")}>{text("brain.resumeRetry")}<Icon name="down" size={14} /></button>}>
      {states.flatMap((state) => brainModels(state).map((model) =>
        <MenuItem key={`${state.provider}:${model.id}`} onSelect={() => actions.retry(conversation, initialChoice(state, model, hidden))}>{modelName(model.id)}</MenuItem>))}
    </Menu>}
  </div>;
}
