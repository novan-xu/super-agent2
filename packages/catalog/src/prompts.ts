export function brainRestartPrompt(turn: string, { ownerAuthorized, hubInputs = [], remaining }: {
  readonly ownerAuthorized: boolean;
  readonly hubInputs?: readonly string[];
  readonly remaining?: readonly { readonly owner: boolean; readonly prompt: string }[];
}): string {
  return [
    `[hub] A brain restart cut off turn ${turn} in this topic. Use the conversation history to identify the interrupted work. Some actions may already have taken effect. Check the current state of the relevant tickets, issues, and commands before acting. Avoid repeating work that already took effect, then finish the remaining work and report back to the owner.`,
    ...(ownerAuthorized ? ["This turn keeps the authorization the owner's own messages gave the interrupted turn. Set ownerRequested or owner_requested only for actions those messages asked for."] : []),
    ...(remaining === undefined ? [] : [
      "The interrupted turn was also resuming earlier work. That work has had its one resume, so leave it and tell the owner if it looks unfinished. Finish only the inputs below. Their attachments and quotes are in the conversation history.",
      ...remaining.map(({ owner, prompt }) => `${owner ? "Owner message" : "Hub input"}:\n${prompt}`),
    ]),
    ...(hubInputs.length === 0 ? [] : [`Earlier hub inputs for context:\n${hubInputs.join("\n\n")}`]),
  ].join("\n\n");
}
