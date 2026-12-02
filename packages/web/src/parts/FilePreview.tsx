import { createContext, type ReactNode, useContext } from "react";
import { type ViewFile } from "../live/file-preview.js";
import { addressPath, type Address } from "./route.js";
import { FileViewer } from "./FileViewer.js";

type ShowPreview = (files: readonly ViewFile[], index: number) => void;
const PreviewContext = createContext<ShowPreview | undefined>(undefined);

export function useFilePreview(): ShowPreview | undefined {
  return useContext(PreviewContext);
}

export function FilePreviewProvider({ children, open }: { readonly children: ReactNode; readonly open: ShowPreview }) {
  return <PreviewContext.Provider value={open}>{children}</PreviewContext.Provider>;
}

export function FilePreviewPage({ address, files, open, close, dismiss }: {
  readonly address: Address;
  readonly files?: readonly ViewFile[] | undefined;
  readonly open: ShowPreview;
  readonly close?: (() => void) | undefined;
  readonly dismiss?: (() => void) | undefined;
}) {
  const preview = address.preview;
  if (preview === undefined) return null;
  const index = files?.findIndex(({ url }) => url === preview.file.url) ?? -1;
  const group = index < 0 ? [preview.file] : files!;
  const external = preview.standalone ? undefined : addressPath({ ...address, preview: { file: preview.file, standalone: true } });
  return <FileViewer files={group} index={Math.max(0, index)} onSelect={(selected) => open(group, selected)} close={close} dismiss={dismiss} external={external} />;
}
