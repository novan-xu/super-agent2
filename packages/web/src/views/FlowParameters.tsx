import { text } from "@super-agent2/catalog";
import type { FlowInputSource, FlowJsonSchema } from "@super-agent2/protocol";
import { useId, useState } from "react";

type Parameters = Extract<FlowInputSource, { type: "parameters" }>;
type Value = FlowJsonSchema[string];
const object = (value: Value | undefined): value is FlowJsonSchema => value !== null && typeof value === "object" && !Array.isArray(value);
const string = (value: Value | undefined) => typeof value === "string" ? value : "";

function settingProblem(schema: FlowJsonSchema, value: Value | undefined, required: boolean): string {
  if (value === undefined || value === "") return required ? text("flows.setting.required") : "";
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return text("flows.setting.invalid");
  if (schema.type === "integer" && !Number.isInteger(value)) return text("flows.setting.integer");
  if (["string", "number", "boolean"].includes(string(schema.type)) && typeof value !== schema.type) return text("flows.setting.invalid");
  if (typeof value === "number" && ((typeof schema.minimum === "number" && value < schema.minimum) || (typeof schema.maximum === "number" && value > schema.maximum))) return text("flows.setting.range");
  if (typeof value === "string") {
    if ((typeof schema.minLength === "number" && value.length < schema.minLength) || (typeof schema.maxLength === "number" && value.length > schema.maxLength)) return text("flows.setting.invalid");
    if (/<[^<>]+>/u.test(value)) return text("flows.setting.placeholder");
  }
  return "";
}

function Setting({ name, schema, value, required, readOnly, change, remove }: {
  readonly name: string; readonly schema: FlowJsonSchema; readonly value: Value | undefined; readonly required: boolean; readonly readOnly: boolean;
  readonly change: (value: Value | undefined) => void; readonly remove: () => void;
}) {
  const id = useId();
  const [badNumber, setBadNumber] = useState(false);
  const description = string(schema.description);
  const label = string(schema.title) || description || name;
  const type = schema.type ?? typeof value;
  const problem = badNumber ? text("flows.setting.invalid") : settingProblem(schema, value, required);
  const choices = Array.isArray(schema.enum) && schema.enum.every((item) => item === null || typeof item !== "object") ? schema.enum : undefined;
  const nested = type === "object" || type === "array" || object(value) || Array.isArray(value);
  const path = /file|folder|directory|path/u.test(string(schema.format));
  const attrs = { id, name, disabled: readOnly, "aria-required": required, "aria-invalid": !!problem, "aria-describedby": `${id}-help` };
  return <div className="flow-setting">
    <label htmlFor={id}>{label}{required ? <span aria-hidden="true"> *</span> : null}</label>
    {readOnly ? null : <button type="button" className="flow-remove" aria-label={text("flows.setting.remove", { label })} onClick={remove}>×</button>}
    {nested ? <span className="flow-managed">{text("flows.setting.managed", { count: value && typeof value === "object" ? Object.keys(value).length : 0 })}</span>
      : choices ? <select {...attrs} value={value === undefined ? -1 : choices.indexOf(value)} onChange={(event) => change(choices[Number(event.target.value)])}>
        <option value={-1}>{text("flows.field.none")}</option>{choices.map((item, index) => <option key={index} value={index}>{String(item)}</option>)}
      </select> : type === "boolean" ? <input {...attrs} type="checkbox" checked={value === true} onChange={(event) => change(event.target.checked)} />
      : type === "number" || type === "integer" ? <input {...attrs} type="number" step={type === "integer" ? 1 : "any"}
        min={typeof schema.minimum === "number" ? schema.minimum : undefined} max={typeof schema.maximum === "number" ? schema.maximum : undefined}
        value={typeof value === "number" || typeof value === "string" ? value : ""} onChange={(event) => {
          setBadNumber(event.target.validity.badInput);
          change(Number.isFinite(event.target.valueAsNumber) ? event.target.valueAsNumber : undefined);
        }} />
      : <input {...attrs} type="text" value={value === undefined || value === null ? "" : String(value)}
        placeholder={path ? text("flows.setting.path") : undefined} onChange={(event) => change(event.target.value)} />}
    <small id={`${id}-help`}>{description && label !== description ? description : null}{problem ? <span className="flow-setting-problem">{problem}</span> : null}</small>
  </div>;
}

export function FlowParameters({ source, readOnly, change }: {
  readonly source: Parameters; readonly readOnly: boolean; readonly change: (source: Parameters) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const schema = source.schema;
  if ((schema.type && schema.type !== "object") || (source.value !== undefined && !object(source.value))) {
    return <span className="flow-managed">{text("flows.setting.managedRoot")}</span>;
  }
  const properties = object(schema.properties) ? schema.properties : {};
  const values = object(source.value) ? source.value : {};
  const required = Array.isArray(schema.required) ? schema.required : [];
  const names = new Set([...Object.keys(properties), ...Object.keys(values), ...required.filter((key): key is string => typeof key === "string")]);
  const add = () => {
    const key = name.trim();
    if (!key || names.has(key)) return;
    change({ ...source, schema: { ...schema, type: "object", properties: { ...properties, [key]: { type: "string", title: key } } }, value: { ...values, [key]: "" } });
    setAdding(false);
    setName("");
  };
  return <div className="flow-parameters" aria-label={text("flows.settings")}>
    {[...names].map((key) => {
      const property = Object.hasOwn(properties, key) ? properties[key] : undefined;
      const value = Object.hasOwn(values, key) ? values[key] : undefined;
      return <Setting key={key} name={key} schema={object(property) ? property : {}} value={value} readOnly={readOnly} required={required.includes(key)}
        change={(next) => {
          const updated = { ...values, [key]: next ?? null };
          if (next === undefined) delete updated[key];
          change({ ...source, value: updated });
        }}
        remove={() => {
          const { [key]: _property, ...rest } = properties;
          const { [key]: _value, ...remaining } = values;
          change({ ...source, schema: { ...schema, properties: rest, ...(schema.required === undefined ? {} : { required: required.filter((item) => item !== key) }) }, value: remaining });
        }} />;
    })}
    {readOnly ? null : adding ? <form className="flow-setting-add" onSubmit={(event) => { event.preventDefault(); add(); }}>
      <input autoFocus aria-label={text("flows.setting.name")} placeholder={text("flows.setting.name")} value={name} onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setAdding(false); setName(""); } }} />
      <button type="submit" disabled={!name.trim() || names.has(name.trim())}>{text("flows.setting.add")}</button>
    </form> : <button type="button" className="flow-add-setting" onClick={() => setAdding(true)}>＋ {text("flows.setting.add")}</button>}
  </div>;
}
