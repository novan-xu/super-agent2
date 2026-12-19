export const name = "super-agent2-sign-in";
export const inject = ["deepseekAccount"];

interface Context {
  get(name: string): { await(): Promise<void> } | undefined;
  deepseekAccount: { getState(): Promise<{ status: string }> };
  effect(callback: () => void, name: string): void;
}

export function apply(ctx: Context): void {
  ctx.effect(() => {
    void (async () => {
      let signedIn: boolean | null = null;
      try {
        await ctx.get("loader")?.await();
        const { status } = await ctx.deepseekAccount.getState();
        if (status === "credential-stored" || status === "signed-out") signedIn = status === "credential-stored";
      } catch {
        signedIn = null;
      }
      process.stdout.write(`${JSON.stringify({ id: "superagent2-sign-in", signedIn })}\n`);
    })();
  }, name);
}
