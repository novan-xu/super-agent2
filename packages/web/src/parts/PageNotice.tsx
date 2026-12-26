import { text } from "@super-agent2/catalog";
import { Button } from "../ui/Button.js";
import { cx } from "../ui/cx.js";
import { Icon } from "./icons.js";

export type PageNoticeKind = "expired" | "lost" | "updated";

export function PageNotice({ kind, act, floating = false }: { readonly kind: PageNoticeKind | undefined; readonly act: () => void; readonly floating?: boolean }) {
  if (kind === undefined) return null;
  return <div className={cx("page-notice", floating && "page-notice--floating")} data-kind={kind} role={kind === "expired" ? "alert" : "status"}>
    <Icon name={kind === "updated" ? "up" : "alert"} size={16} />
    <span>{text(`page.notice.${kind}`)}</span>
    {kind === "lost" ? null : <Button size="xs" onClick={act}>{text(kind === "expired" ? "page.signIn" : "page.refresh")}</Button>}
  </div>;
}
