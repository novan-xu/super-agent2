import { text } from "@super-agent2/catalog";
import { type ReactNode, useEffect, useId, useState } from "react";
import { z } from "zod";
import { appPath } from "../../parts/app-path.js";
import { ItemGroup, SettingsLinkRow, SettingsRow, SettingsSection } from "../../ui/Settings.js";
import { Caption, FieldError, type PageContext, PendingChanges, type SettingsActions, useDetailTitle } from "./common.js";

const UsageReport = z.object({
  daily: z.array(z.object({ day: z.string(), provider: z.string(), input: z.number().nullable(), cacheRead: z.number().nullable(), cacheWrite: z.number().nullable(), output: z.number().nullable(), reasoning: z.number().nullable(), costUsd: z.number().nullable(), attempts: z.number() })),
  topics: z.array(z.object({ topic: z.string(), title: z.string(), tokens: z.number() })),
  seeds: z.array(z.object({ turn: z.string(), at: z.number(), provider: z.string(), title: z.string(), seed: z.record(z.string(), z.number()) })),
});
type UsageReport = z.infer<typeof UsageReport>;
type UsageRow = UsageReport["daily"][number];
type Seed = UsageReport["seeds"][number];

const seedParts = ["input", "quote", "summary", "history", "memory", "tickets", "board", "status"] as const;
const seedDetail = (seed: Seed, index: number) => `seed:${index}:${seed.turn}`;

function number(value: number | null): string {
  return value === null ? "?" : value.toLocaleString();
}

function OpenAIBudget({ budget, actions }: { readonly budget: number | null; readonly actions: SettingsActions }) {
  const id = useId();
  const [saved, setSaved] = useState(budget);
  const [draft, setDraft] = useState(budget === null ? "" : String(budget));
  const [invalid, setInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  const current = saved === null ? "" : String(saved);
  const dirty = draft.trim() !== current;
  const save = async () => {
    const value = draft.trim() === "" ? null : Number(draft);
    if (value !== null && (!Number.isFinite(value) || value <= 0)) { setInvalid(true); return; }
    setBusy(true);
    try {
      const response = await fetch(appPath("/api/settings/openai-budget"), { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ budget: value }) });
      if (!response.ok) throw new Error("Budget save failed");
      setSaved(value);
      setDraft(value === null ? "" : String(value));
      setInvalid(false);
      actions.notify(text("usage.budgetSaved"), "success");
    } catch {
      actions.notify(text("usage.budgetFailed"), "error");
    } finally {
      setBusy(false);
    }
  };
  return <SettingsSection title={text("usage.budget")}>
    <form onSubmit={(event) => { event.preventDefault(); if (dirty && !busy) void save(); }}>
      <ItemGroup>
        <SettingsRow title={text("usage.openaiBudget")} labelFor={`${id}-budget`}
          description={invalid ? <span className="ui-field-error" id={`${id}-error`} role="alert">{text("usage.budgetError")}</span> : undefined}>
          <input className="ui-input num usage-budget-input" data-size="sm" id={`${id}-budget`} type="number" min="0.01" step="0.01" inputMode="decimal" value={draft} disabled={busy}
            aria-invalid={invalid || undefined} aria-describedby={invalid ? `${id}-error` : undefined}
            onChange={(event) => { setDraft(event.target.value); setInvalid(false); }} />
        </SettingsRow>
      </ItemGroup>
    </form>
    <PendingChanges dirty={dirty} busy={busy} reset={() => { setDraft(current); setInvalid(false); }} save={() => void save()} />
  </SettingsSection>;
}

function UsageTable({ title, rows, dated = true }: { readonly title: string; readonly rows: readonly UsageRow[]; readonly dated?: boolean }) {
  return <SettingsSection title={title}>
    {rows.length === 0 ? <Caption>{text("usage.empty")}</Caption> : <ItemGroup className="settings-table-card">
      <div className="settings-table-scroll">
        <table className="settings-table">
          <thead><tr>
            {dated ? <th scope="col">{text("usage.date")}</th> : null}
            <th scope="col">{text("usage.provider")}</th>
            <th scope="col" className="num">{text("usage.input")}</th>
            <th scope="col" className="num">{text("usage.cacheRead")}</th>
            <th scope="col" className="num">{text("usage.cacheWrite")}</th>
            <th scope="col" className="num">{text("usage.output")}</th>
          </tr></thead>
          <tbody>{rows.map((item) => <tr key={`${item.day}-${item.provider}`}>
            {dated ? <td className="mono">{item.day}</td> : null}
            <td>{item.provider}</td>
            <td className="num">{number(item.input)}</td>
            <td className="num">{number(item.cacheRead)}</td>
            <td className="num">{number(item.cacheWrite)}</td>
            <td className="num">{number(item.output)}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </ItemGroup>}
  </SettingsSection>;
}

function totalsOf(report: UsageReport): UsageRow[] {
  return [...new Set(report.daily.map((item) => item.provider))].map((provider): UsageRow => {
    const rows = report.daily.filter((item) => item.provider === provider);
    const sum = (key: "input" | "cacheRead" | "cacheWrite" | "output" | "reasoning" | "costUsd") => {
      const values = rows.flatMap((item) => item[key] === null ? [] : [item[key]]);
      return values.length === 0 ? null : values.reduce((a, b) => a + b, 0);
    };
    return { day: "", provider, input: sum("input"), cacheRead: sum("cacheRead"), cacheWrite: sum("cacheWrite"), output: sum("output"), reasoning: sum("reasoning"), costUsd: sum("costUsd"), attempts: rows.reduce((a, b) => a + b.attempts, 0) };
  });
}

function seedTotal(seed: Seed): number {
  return seedParts.reduce((total, key) => total + (seed.seed[key] ?? 0), 0);
}

function Seeds({ seeds, page }: { readonly seeds: readonly Seed[]; readonly page: PageContext }) {
  return <SettingsSection title={text("usage.seeds")}>
    {seeds.length === 0 ? <Caption>{text("usage.empty")}</Caption> : <ItemGroup>
      {seeds.map((seed, index) => <SettingsLinkRow key={`${seed.turn}-${index}`} link={page.at(seedDetail(seed, index))} label={text("settings.open", { name: seed.title || seed.turn })}
        title={seed.title || seed.turn} description={`${seed.provider} · ${new Date(seed.at).toLocaleString()}`}
        value={<span className="settings-link-value num">{number(seedTotal(seed))}</span>} />)}
    </ItemGroup>}
  </SettingsSection>;
}

function SeedDetail({ seed }: { readonly seed: Seed }) {
  useDetailTitle(seed.title || seed.turn);
  return <SettingsSection title={`${seed.provider} · ${new Date(seed.at).toLocaleString()}`}>
    <ItemGroup>
      {seedParts.map((key) => <SettingsRow key={key} title={text(`usage.seed.${key}`)}><span className="settings-row-value num">{number(seed.seed[key] ?? null)}</span></SettingsRow>)}
    </ItemGroup>
  </SettingsSection>;
}

function Topics({ topics }: { readonly topics: UsageReport["topics"] }) {
  return <SettingsSection title={text("usage.topics")}>
    {topics.length === 0 ? <Caption>{text("usage.empty")}</Caption> : <ItemGroup>
      {topics.map((topic) => <SettingsRow key={topic.topic} size="compact" title={topic.title || topic.topic}><span className="settings-row-value num">{number(topic.tokens)}</span></SettingsRow>)}
    </ItemGroup>}
  </SettingsSection>;
}

export function UsagePage({ budget, actions, page, detail, allowance }: { readonly budget: number | null | undefined; readonly actions: SettingsActions; readonly page: PageContext; readonly detail: string | undefined; readonly allowance?: ReactNode }) {
  const [report, setReport] = useState<UsageReport | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(appPath("/api/brain/usage"), { signal: controller.signal, cache: "no-store" }).then(async (response) => {
      if (!response.ok) throw new Error("Usage request failed");
      setReport(UsageReport.parse(await response.json()));
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, []);
  const seedIndex = report?.seeds.findIndex((seed, index) => detail === seedDetail(seed, index)) ?? -1;
  const seed = report?.seeds[seedIndex];
  if (seed !== undefined) return <SeedDetail seed={seed} />;
  if (report === null && !failed && detail?.startsWith("seed:")) return <Caption role="status">{text("usage.loading")}</Caption>;
  return <>
    {allowance}
    {budget === undefined ? null : <OpenAIBudget budget={budget} actions={actions} />}
    {failed ? <FieldError>{text("usage.error")}</FieldError> : report === null ? <Caption role="status">{text("usage.loading")}</Caption> : <>
      <UsageTable title={text("usage.totals")} rows={totalsOf(report)} dated={false} />
      <UsageTable title={text("usage.daily")} rows={report.daily} />
      <Seeds seeds={report.seeds} page={page} />
      <Topics topics={report.topics} />
    </>}
  </>;
}
