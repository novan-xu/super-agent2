import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from "react";
import { FileViewer, type ViewFile } from "./FileViewer.js";

type ShowPreview = (files: readonly ViewFile[], index: number) => void;
const PreviewContext = createContext<ShowPreview | undefined>(undefined);

export function useFilePreview(): ShowPreview | undefined {
  return useContext(PreviewContext);
}

export function FilePreviewProvider({ children, page }: { readonly children: ReactNode; readonly page: string }) {
  const [preview, setPreview] = useState<{ files: readonly ViewFile[]; index: number; page: string } | null>(null);
  const open = useCallback<ShowPreview>((files, index) => {
    window.history.pushState({ ...window.history.state, fileViewer: true }, "");
    setPreview({ files, index, page });
  }, [page]);
  const close = useCallback(() => {
    setPreview(null);
    if (window.history.state?.fileViewer === true) window.history.back();
  }, []);
  useEffect(() => {
    const pop = () => setPreview(null);
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);
  return <PreviewContext.Provider value={open}>
    {children}
    {preview?.page !== page ? null : <FileViewer files={preview.files} index={preview.index} close={close} />}
  </PreviewContext.Provider>;
}
