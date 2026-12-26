import { text } from "@super-agent2/catalog";
import { nextTodoDay, todoDay, todoViews, type PageRoute, type Todo, type TodoChanged, type TodoEdit, type TodoFields, type TodoList, type TodoReorder, type TodoSnapshot, type TodoView } from "@super-agent2/protocol";
import { type FormEvent, type PointerEvent, useEffect, useReducer, useRef, useState } from "react";
import type { Answer } from "../hub/api.js";
import { todoApi } from "../hub/todo-api.js";
import { quickTodo, todosFor } from "../live/todos.js";
import { pagePath } from "../parts/app-path.js";
import { Icon, type IconName } from "../parts/icons.js";
import type { Navigate } from "../parts/route.js";
import { followLink } from "../parts/Shell.js";
import { TicketPopup } from "../parts/TicketPopup.js";
import "../styles/todos.css";
import "../styles/views/todos.css";

const viewIcons: Readonly<Record<typeof todoViews[number], IconName>> = {
  today: "sun",
  planned: "calendar",
  inbox: "inbox",
  completed: "check",
};

const dateLabel = (date: string) => new Intl.DateTimeFormat("zh-CN", {
  timeZone: "UTC", year: "numeric", month: "short", day: "numeric", weekday: "short",
}).format(new Date(date + "T00:00:00Z"));

const read = (form: FormData, key: string) => String(form.get(key) ?? "");

type Apply = <T>(run: () => Promise<Answer<T>>) => Promise<T | undefined>;
type Move = (id: string, placement: TodoReorder) => void;

function OrderButtons({ before, after, move, disabled }: {
  readonly before: string | undefined;
  readonly after: string | undefined;
  readonly move: (placement: TodoReorder) => void;
  readonly disabled: boolean;
}) {
  return <div className="todo-order-buttons">
    <button className="ui-button ui-button-variant-outline ui-button-size-sm" type="button" disabled={disabled || before === undefined} onClick={() => {
      if (before !== undefined) move({ anchor: before, side: "before" });
    }}><Icon name="up" size={14} />{text("todo.moveUp")}</button>
    <button className="ui-button ui-button-variant-outline ui-button-size-sm" type="button" disabled={disabled || after === undefined} onClick={() => {
      if (after !== undefined) move({ anchor: after, side: "after" });
    }}><Icon name="down" size={14} />{text("todo.moveDown")}</button>
  </div>;
}

function TodoEditor({ todo, lists, today, busy, save, cancel, remove, before, after, move }: {
  readonly todo: Todo;
  readonly lists: readonly TodoList[];
  readonly today: string;
  readonly busy: boolean;
  readonly save: (patch: TodoEdit) => void;
  readonly cancel: () => void;
  readonly remove: () => void;
  readonly before: string | undefined;
  readonly after: string | undefined;
  readonly move: (placement: TodoReorder) => void;
}) {
  const [date, setDate] = useState(todo.date ?? "");
  const [time, setTime] = useState(todo.time ?? "");
  const [original] = useState(todo);
  const tomorrow = nextTodoDay(today);
  const chooseDate = (value: string) => {
    setDate(value);
    if (value === "") setTime("");
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const fields: TodoFields = {
      title: read(form, "title").trim(), notes: read(form, "notes"), list: read(form, "list") || null,
      date: date || null, time: date === "" ? null : time || null,
    };
    if (fields.title === "") return;
    save(Object.fromEntries(Object.entries(fields).filter(([key, value]) => original[key as keyof TodoFields] !== value)));
  };
  return <form className="todo-editor" onSubmit={submit}>
    <label>{text("todo.title")}<input className="ui-input" data-size="md" name="title" defaultValue={original.title} required maxLength={240} autoFocus /></label>
    {original.inboxSource == null ? null : <span className="todo-meta">{text("todo.inboxSource", { name: original.inboxSource })}</span>}
    <label>{text("todo.notes")}<textarea className="ui-textarea" data-size="md" name="notes" rows={3} defaultValue={original.notes} maxLength={8000} /></label>
    <label>{text("todo.lists")}<select className="ui-native-select" data-size="md" name="list" defaultValue={original.list ?? ""}>
      <option value="">{text("todo.view.inbox")}</option>
      {lists.filter((list) => !list.archived || list.id === original.list).map((list) => <option value={list.id} key={list.id}>{list.name}</option>)}
    </select></label>
    <div className="todo-date-fields">
      <label>{text("todo.date")}<input className="ui-input" data-size="md" type="date" value={date} onChange={(event) => chooseDate(event.target.value)} /></label>
      <label>{text("todo.time")}<input className="ui-input" data-size="md" type="time" value={time} disabled={date === ""} onChange={(event) => setTime(event.target.value)} /></label>
    </div>
    <div className="todo-date-choices">
      <button className="ui-button ui-button-variant-outline ui-button-size-sm" type="button" aria-pressed={date === today} onClick={() => chooseDate(today)}>{text("todo.view.today")}</button>
      <button className="ui-button ui-button-variant-outline ui-button-size-sm" type="button" aria-pressed={date === tomorrow} onClick={() => chooseDate(tomorrow)}>{text("todo.tomorrow")}</button>
      <button className="ui-button ui-button-variant-outline ui-button-size-sm" type="button" disabled={date === ""} onClick={() => chooseDate("")}>{text("todo.clearDate")}</button>
    </div>
    {before === undefined && after === undefined ? null : <OrderButtons before={before} after={after} move={move} disabled={busy} />}
    <div className="todo-editor-actions">
      <button className="ui-button ui-button-variant-destructive ui-button-size-sm" type="button" disabled={busy} onClick={remove}>{text("todo.delete")}</button>
      <div className="todo-date-choices">
        <button className="ui-button ui-button-variant-outline ui-button-size-sm" type="button" onClick={cancel}>{text("todo.cancel")}</button>
        <button className="ui-button ui-button-variant-default ui-button-size-sm" type="submit" disabled={busy}>{text("todo.save")}</button>
      </div>
    </div>
  </form>;
}

function TodoMark({ done }: { readonly done: boolean }) {
  return <svg viewBox="0 0 16 16" fill="none" className="task-list-mark" data-state={done ? "done" : "pending"} aria-hidden="true">
    <circle className="task-list-mark-pending" cx="8" cy="8" r="7.25" />
    <circle className="task-list-mark-fill" cx="8" cy="8" r="8" />
    <path className="task-list-mark-check" d="M4.8 8.4 7.04 10.8 11.52 6" pathLength="1" />
  </svg>;
}

function TodoRows({ rows, lists, today, groupDate, busy, setEditing, apply, navigate, topicRoute }: {
  readonly rows: readonly Todo[];
  readonly lists: readonly TodoList[];
  readonly today: string;
  readonly groupDate: string | null;
  readonly busy: boolean;
  readonly setEditing: (id: string | null) => void;
  readonly apply: Apply;
  readonly navigate: Navigate;
  readonly topicRoute: (id: string, stream?: true) => PageRoute;
}) {
  const [drop, setDrop] = useState<TodoReorder | null>(null);
  const dragged = useRef<string | null>(null);
  const dropped = useRef(false);
  const group = useRef<HTMLUListElement>(null);
  const move: Move = (id, placement) => { void apply(() => todoApi.reorder(id, placement)); };
  const targetOf = (event: PointerEvent<HTMLButtonElement>): TodoReorder | null => {
    const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-todo-id]");
    const anchor = row?.dataset["todoId"];
    if (row === undefined || row === null || anchor === undefined || anchor === dragged.current || row.parentElement !== group.current) return null;
    const bounds = row.getBoundingClientRect();
    return { anchor, side: event.clientY < bounds.top + bounds.height / 2 ? "before" : "after" };
  };
  const clear = () => {
    dragged.current = null;
    setDrop(null);
  };
  return <ul className="todo-rows mem-list" ref={group}>
    {rows.map((todo) => {
      const done = todo.doneAt !== null;
      const list = lists.find(({ id }) => id === todo.list);
      const openTopic = async () => {
        const result = await apply(() => todoApi.handoff(todo.id));
        if (result !== undefined) navigate(topicRoute(result.topic, true));
      };
      return <li className="todo-row" key={todo.id} data-todo-id={todo.id} data-state={done ? "done" : "pending"} data-drop={drop?.anchor === todo.id ? drop.side : undefined}>
          <button className="todo-check" type="button" data-done={done} aria-label={text(done ? "todo.undo" : "todo.done")} title={text(done ? "todo.undo" : "todo.done")}
            disabled={busy} onClick={() => void apply(() => todoApi.edit(todo.id, { done: !done }))}>
            <TodoMark done={done} />
          </button>
          <div className="todo-copy">
            <button className="todo-title" type="button" aria-haspopup="dialog" title={text("todo.edit")} onClick={() => setEditing(todo.id)}><span className="todo-title-text">{todo.title}</span></button>
            {todo.notes === "" ? null : <p className="todo-preview">{todo.notes}</p>}
            <div className="todo-meta">
              {!done && todo.date !== null && todo.date < today ? <span className="z-badge z-badge-variant-warning-light">{text("todo.overdue")}</span> : null}
              {todo.date !== null && todo.date !== groupDate ? <span>{dateLabel(todo.date)}</span> : null}
              {todo.time === null ? null : <time>{todo.time}</time>}
              {todo.inboxSource == null ? null : <span className="todo-meta">{text("todo.inboxSource", { name: todo.inboxSource })}</span>}
              {list === undefined ? null : <span className="todo-list-label"><Icon name="folder" size={14} />{list.name}</span>}
            </div>
          </div>
        <div className="todo-topic">
          {todo.topic === null
            ? done ? null : <button className="ui-button ui-button-variant-ghost ui-button-size-sm" type="button" disabled={busy} onClick={() => void openTopic()}><Icon name="hub" size={15} />{text("todo.handoff")}</button>
            : <a className="ui-button ui-button-variant-ghost ui-button-size-sm" href={pagePath(topicRoute(todo.topic, true))} onClick={(event) => followLink(event, () => navigate(topicRoute(todo.topic!, true)))}><Icon name="chat" size={15} />{text("todo.openTopic")}</a>}
          {todo.sourceTopic == null ? null : <a className="ui-button ui-button-variant-ghost ui-button-size-sm todo-source-topic" href={pagePath(topicRoute(todo.sourceTopic))}
            onClick={(event) => followLink(event, () => navigate(topicRoute(todo.sourceTopic!)))}><Icon name="chat" size={15} />{text("todo.sourceTopic")}</a>}
        </div>
          {rows.length < 2 || done ? null : <button className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button todo-grip" type="button" title={text("todo.reorder")} aria-label={text("todo.reorder")} disabled={busy}
            onClick={(event) => { if (event.detail === 0 || !dropped.current) setEditing(todo.id); }}
            onPointerDown={(event) => {
              if (event.button !== 0 || !event.isPrimary) return;
              dropped.current = false;
              dragged.current = todo.id;
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => { if (dragged.current === todo.id) setDrop(targetOf(event)); }}
            onPointerUp={(event) => {
              if (dragged.current !== todo.id) return;
              const target = targetOf(event);
              clear();
              if (target !== null) {
                dropped.current = true;
                move(todo.id, target);
              }
            }}
            onLostPointerCapture={clear}
            onPointerCancel={clear}><Icon name="grip" size={16} /></button>}
      </li>;
    })}
  </ul>;
}

function TodoComposer({ busy, add }: {
  readonly busy: boolean;
  readonly add: (title: string) => Promise<boolean>;
}) {
  const [title, setTitle] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const empty = title.trim() === "";
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const submitted = title.trim();
    if (submitted === "" || busy) return;
    void add(submitted).then((added) => {
      if (!added) return;
      setTitle((current) => current.trim() === submitted ? "" : current);
      field.current?.focus();
    });
  };
  return <div className="composer-wrap todo-composer">
    <form className="composer" data-compact="true" onSubmit={submit}>
      <label className="composer-input-label">
        <input ref={field} className="composer-editor-surface" name="title" value={title} placeholder={text("todo.quickAdd")} aria-label={text("todo.quickAdd")}
          maxLength={240} autoComplete="off" onChange={(event) => setTitle(event.target.value)} />
      </label>
      <div className="composer-foot composer-toolbar">
        <div className="composer-primary-actions">
          <button className="composer-action composer-send" type="submit" aria-label={text("todo.quickAdd")} title={text("todo.quickAdd")} disabled={empty || busy}>
            <Icon name="plus" />
          </button>
        </div>
      </div>
    </form>
  </div>;
}

function ListManager({ lists, busy, error, apply, dialogRef, close }: {
  readonly lists: readonly TodoList[];
  readonly busy: boolean;
  readonly error: string | null;
  readonly apply: Apply;
  readonly dialogRef: React.RefObject<HTMLDialogElement | null>;
  readonly close: () => void;
}) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const active = lists.filter((list) => !list.archived);
  const archived = lists.filter((list) => list.archived);
  const add = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const name = read(new FormData(form), "name").trim();
    if (name !== "") void apply(() => todoApi.addList(name)).then((list) => { if (list !== undefined) form.reset(); });
  };
  const rename = (event: FormEvent<HTMLFormElement>, id: string) => {
    event.preventDefault();
    const name = read(new FormData(event.currentTarget), "name").trim();
    if (name !== "") void apply(() => todoApi.editList(id, { name })).then((list) => { if (list !== undefined) setRenaming(null); });
  };
  return <dialog className="ui-dialog-content ui-confirm-dialog todo-dialog" aria-labelledby="todo-lists-title" ref={dialogRef} onClose={() => { setRenaming(null); close(); }}>
    <header className="todo-dialog-head">
      <h2 id="todo-lists-title">{text("todo.manageLists")}</h2>
      <button className="ui-button ui-button-variant-ghost ui-button-size-icon-sm ui-icon-button" type="button" aria-label={text("todo.cancel")} onClick={() => dialogRef.current?.close()}><Icon name="x" /></button>
    </header>
    <form className="todo-quick" onSubmit={add}>
      <input className="ui-input" data-size="md" name="name" aria-label={text("todo.listName")} placeholder={text("todo.listName")} maxLength={80} required />
      <button className="ui-button ui-button-variant-default ui-button-size-default" type="submit" disabled={busy}>{text("todo.addList")}</button>
    </form>
    {error === null ? null : <p className="todo-error" role="alert">{error}</p>}
    <ul className="todo-managed-lists">
      {active.map((list, index) => <li key={list.id}>
        {renaming === list.id ? <form className="todo-rename" onSubmit={(event) => rename(event, list.id)}>
          <input className="ui-input" data-size="md" name="name" aria-label={text("todo.listName")} defaultValue={list.name} maxLength={80} required autoFocus />
          <button className="ui-button ui-button-variant-outline ui-button-size-sm" type="submit" disabled={busy}>{text("todo.save")}</button>
          <button className="ui-button ui-button-variant-outline ui-button-size-sm" type="button" onClick={() => setRenaming(null)}>{text("todo.cancel")}</button>
        </form> : <>
          <strong>{list.name}</strong>
          <div className="todo-list-actions">
            <OrderButtons before={active[index - 1]?.id} after={active[index + 1]?.id} disabled={busy}
              move={(placement) => void apply(() => todoApi.reorderList(list.id, placement))} />
            <button className="ui-button ui-button-variant-outline ui-button-size-sm" type="button" disabled={busy} onClick={() => setRenaming(list.id)}>{text("todo.renameList")}</button>
            <button className="ui-button ui-button-variant-outline ui-button-size-sm" type="button" disabled={busy} onClick={() => void apply(() => todoApi.editList(list.id, { archived: true }))}>{text("todo.archiveList")}</button>
          </div>
        </>}
      </li>)}
    </ul>
    {archived.length === 0 ? null : <section>
      <h3>{text("todo.archivedLists")}</h3>
      <ul className="todo-managed-lists">{archived.map((list) => <li key={list.id}>
        <strong>{list.name}</strong>
        <button className="ui-button ui-button-variant-outline ui-button-size-sm" type="button" disabled={busy} onClick={() => void apply(() => todoApi.editList(list.id, { archived: false }))}>{text("todo.restoreList")}</button>
      </li>)}</ul>
    </section>}
  </dialog>;
}

export function TodosView({ selection, focused, navigate, topicRoute, online, update, now }: {
  readonly selection: TodoView;
  readonly focused: string | undefined;
  readonly navigate: Navigate;
  readonly topicRoute: (id: string, stream?: true) => PageRoute;
  readonly online: boolean;
  readonly update: TodoChanged | undefined;
  readonly now: number;
}) {
  const [data, setData] = useState<TodoSnapshot | null>(null);
  const [loadedFocus, setLoadedFocus] = useState<string>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reload, refresh] = useReducer((version: number) => version + 1, 0);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [managing, setManaging] = useState(false);
  const inFlight = useRef(false);
  const draft = useRef<{ key: string; id: string } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const request = new AbortController();
    void todoApi.snapshot(request.signal, focused).then((answer) => {
      if (request.signal.aborted) return;
      if (answer.ok) {
        setData(answer.value);
        setLoadedFocus(focused);
        setLoadFailed(false);
      } else setLoadFailed(true);
    });
    return () => request.abort();
  }, [focused, online, update, reload]);

  const apply: Apply = async (run) => {
    if (inFlight.current) return undefined;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const answer = await run();
      if (!answer.ok) {
        setError(text(answer.error === "conflict" ? "todo.conflict" : "todo.saveFailed"));
        return undefined;
      }
      return answer.value;
    } finally {
      refresh();
      inFlight.current = false;
      setBusy(false);
    }
  };

  const lists = data?.lists ?? [];
  const active = lists.filter((list) => !list.archived);
  const selectedList = typeof selection === "string" ? undefined : active.find((list) => list.id === selection.list);
  const today = data === null ? "" : todoDay(now, data.timeZone);
  const selected = focused === undefined ? undefined : data?.selected?.id === focused ? data.selected : data?.todos.find(({ id }) => id === focused);
  const groups = selected !== undefined ? [{ date: null, todos: [selected] }]
    : data === null || focused !== undefined ? [] : todosFor(data.todos, selection, today);
  const editingGroup = groups.find(({ todos }) => todos.some(({ id }) => id === editing));
  const editingIndex = editingGroup?.todos.findIndex(({ id }) => id === editing) ?? -1;
  const editingTodo = editingGroup?.todos[editingIndex];
  const loading = data === null || (focused !== undefined && selected === undefined && loadedFocus !== focused);
  const available = typeof selection === "string" || selectedList !== undefined;
  const choose = (view: TodoView) => {
    setEditing(null);
    setError(null);
    navigate({ view: "todos", selection: view });
  };
  const link = (view: TodoView, current: boolean) => ({
    href: pagePath({ view: "todos", selection: view }),
    onClick: (event: React.MouseEvent) => followLink(event, () => choose(view)),
    "aria-current": current ? "page" as const : undefined,
  });
  const add = async (title: string) => {
    if (!available || today === "") return false;
    const fields = quickTodo(title, selection, today);
    const key = JSON.stringify(fields);
    const id = draft.current?.key === key ? draft.current.id : crypto.randomUUID();
    draft.current = { key, id };
    const added = await apply(() => todoApi.add({ ...fields, id }));
    if (added === undefined) return false;
    draft.current = null;
    if (selection === "completed") choose("inbox");
    return true;
  };
  return <div className="page todos-page">
    <div className="todo-layout">
      <aside className="todo-sidebar">
        <nav className="todo-views" aria-label={text("todo.views")}>
          {todoViews.map((view) => <a className="nav-btn" key={view} {...link(view, focused === undefined && selection === view)}><Icon name={viewIcons[view]} /><span>{text(`todo.view.${view}`)}</span></a>)}
        </nav>
        <div className="todo-list-nav">
          <nav className="todo-list-links" aria-label={text("todo.lists")}>
            <h2>{text("todo.lists")}</h2>
            {active.map((list) => <a className="nav-btn" key={list.id} {...link({ list: list.id }, list.id === selectedList?.id)}>
              <Icon name="folder" /><span>{list.name}</span>
            </a>)}
          </nav>
          <select className="ui-native-select todo-list-picker" data-size="md" aria-label={text("todo.lists")} value={selectedList?.id ?? ""}
            onChange={(event) => choose(event.target.value === "" ? "today" : { list: event.target.value })}>
            <option value="">{text("todo.lists")}</option>
            {active.map((list) => <option value={list.id} key={list.id}>{list.name}</option>)}
          </select>
          <button className="ui-button ui-button-variant-ghost ui-button-size-sm todo-list-manage" type="button" aria-haspopup="dialog" disabled={data === null} onClick={() => {
            setError(null);
            setManaging(true);
            dialog.current?.showModal();
          }}><Icon name="gear" size={16} />{text("todo.manageLists")}</button>
        </div>
      </aside>
      <section className="todo-content" aria-labelledby="todo-view-title">
        <h2 id="todo-view-title" className="todo-heading" data-detail={focused !== undefined}>{focused !== undefined ? text("todo.details") : typeof selection === "string" ? text(`todo.view.${selection}`) : selectedList?.name ?? text("todo.lists")}</h2>
        {loadFailed ? <div className="todo-error" role="alert">{text("todo.loadFailed")} <button className="ui-button ui-button-variant-outline ui-button-size-sm" type="button" onClick={refresh}>{text("todo.retry")}</button></div> : null}
        <div className="todo-scroll">
          {loading ? (loadFailed ? null : <div className="empty" role="status">{text("todo.loading")}</div>)
            : focused !== undefined && selected === undefined ? <div className="empty">{text("todo.unavailable")}</div>
            : !available ? <div className="empty">{text("todo.listUnavailable")}</div>
            : groups.every(({ todos }) => todos.length === 0) ? <div className="empty todo-empty"><Icon name={typeof selection === "string" ? viewIcons[selection] : "folder"} />{text("todo.empty")}</div>
            : groups.map(({ date, todos }) => <div className="todo-group" key={date ?? "open"}>
              {date === null ? null : <h3>{dateLabel(date)}</h3>}
              <TodoRows rows={todos} lists={lists} today={today} groupDate={date} busy={busy}
                setEditing={setEditing} apply={apply} navigate={navigate} topicRoute={topicRoute} />
            </div>)}
        </div>
        {error === null || managing || editingTodo !== undefined ? null : <p className="todo-error" role="alert">{error}</p>}
        {focused === undefined && available && data !== null ? <TodoComposer busy={busy} add={add} /> : null}
      </section>
    </div>
    {editingTodo === undefined ? null : <TicketPopup className="todo-popup" label={text("todo.details")} close={() => { setEditing(null); setError(null); }}>
      <div className="todo-popup-body">
        <h2>{text("todo.details")}</h2>
        {error === null ? null : <p className="todo-error" role="alert">{error}</p>}
        <TodoEditor key={editingTodo.id} todo={editingTodo} lists={lists} today={today} busy={busy}
          before={editingTodo.doneAt !== null ? undefined : editingGroup?.todos[editingIndex - 1]?.id}
          after={editingTodo.doneAt !== null ? undefined : editingGroup?.todos[editingIndex + 1]?.id}
          move={(placement) => { void apply(() => todoApi.reorder(editingTodo.id, placement)); }}
          save={(patch) => { void apply(() => todoApi.edit(editingTodo.id, patch)).then((saved) => { if (saved !== undefined) setEditing(null); }); }}
          cancel={() => { setEditing(null); setError(null); }}
          remove={() => { void apply(() => todoApi.remove(editingTodo.id)).then((removed) => { if (removed !== undefined) setEditing(null); }); }} />
      </div>
    </TicketPopup>}
    <ListManager lists={lists} busy={busy} error={error} apply={apply} dialogRef={dialog} close={() => { setManaging(false); setError(null); }} />
  </div>;
}
