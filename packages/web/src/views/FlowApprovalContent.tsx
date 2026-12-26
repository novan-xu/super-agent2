import { text } from "@super-agent2/catalog";
import type { ApprovalRequest } from "@super-agent2/protocol";
import { approvalImagePath } from "../hub/api.js";
import type { ViewFile } from "../live/file-preview.js";
import { useFilePreview } from "../parts/FilePreview.js";
import "../styles/views/approval.css";

type FlowRequest = Extract<ApprovalRequest, { readonly type: "flow" }>;

export function FlowApprovalContent({ ticket, request }: { readonly ticket: number; readonly request: Pick<FlowRequest, "id" | "summary" | "writeBacks" | "images"> }) {
  const preview = useFilePreview();
  const { writeBacks } = request;
  const files: ViewFile[] = request.images.map(({ name, mediaType, size }, index) => ({ name, size, mime: mediaType, url: approvalImagePath(ticket, request.id, index) }));
  return <>
    <p className="flows-approval-summary">{request.summary}</p>
    {writeBacks === undefined ? null : writeBacks.length === 0 ? <p>{text("flows.run.noWriteBack")}</p> : <div>
      <strong>{text("flows.run.writeBack")}</strong>
      <ul className="flows-approval-summary">{writeBacks.map(({ target, size }) => <li key={target}>{text("flows.run.writeBackFile", { target, size: size.toLocaleString() })}</li>)}</ul>
    </div>}
    {files.length === 0 ? null : <div className="flows-approval-images">
      {files.map((file, index) => <a key={file.url} href={file.url} download={file.name} title={file.name} onClick={(event) => {
        if (preview === undefined) return;
        event.preventDefault();
        preview(files, index);
      }}><img src={file.url} alt={file.name} /></a>)}
    </div>}
  </>;
}
