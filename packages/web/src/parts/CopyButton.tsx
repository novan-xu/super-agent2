import { text } from "@super-agent2/catalog";
import { useEffect, useRef, useState } from "react";
import { Button } from "../ui/Button.js";
import { Icon } from "./icons.js";

export async function copyText(value: string) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
    }
  }
  const previous = document.activeElement;
  const field = document.createElement("textarea");
  field.readOnly = true;
  field.style.cssText = "position:fixed;top:0;left:0;opacity:0;font-size:16px";
  field.value = value;
  document.body.append(field);
  try {
    field.focus({ preventScroll: true });
    field.select();
    field.setSelectionRange(0, field.value.length);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
  }
}

export function CopyButton({ source, label }: { readonly source: string | (() => string); readonly label?: string }) {
  const [result, setResult] = useState<boolean>();
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const caption = result === undefined ? label ?? text("markdown.copyMessage") : text(result ? "machine.copied" : "transfer.copyFailed");
  return <Button variant="ghost" size={label ? "xs" : "icon-sm"} className={label ? "markdown-copy" : "ui-icon-button message-quote"}
    aria-label={caption} title={caption} onClick={async () => {
      const copied = await copyText(typeof source === "string" ? source : source());
      window.clearTimeout(timer.current);
      setResult(copied);
      timer.current = window.setTimeout(() => setResult(undefined), 1500);
    }}>
    <Icon name={result === undefined ? "copy" : result ? "check" : "alert"} size={16} />
    {label ? caption : null}
  </Button>;
}
