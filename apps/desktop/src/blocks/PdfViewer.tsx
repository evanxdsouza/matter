import { useEffect, useRef, useState } from "react";
import { getDocument, GlobalWorkerOptions, TextLayer, type PDFDocumentProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { errorText } from "../host";
import type { FileRef, Passage } from "../builtins";
import { Icon } from "../icons";
import { Panel, useInput, type BlockProps } from "./shared";

GlobalWorkerOptions.workerSrc = workerUrl;

export const PdfViewer = ({ instanceId, title, session, host }: BlockProps) => {
  const file = useInput<FileRef>(session, instanceId, "file");
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [width, setWidth] = useState(0);
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const text = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!file) return;
    let alive = true;
    let loaded: PDFDocumentProxy | null = null;
    setDoc(null);
    setError(null);
    setPage(1);
    host
      .readAsset(file.assetId)
      .then((bytes) => getDocument({ data: new Uint8Array(bytes) }).promise)
      .then((d) => {
        loaded = d;
        if (alive) setDoc(d);
        else void d.destroy();
      })
      .catch((e) => alive && setError(errorText(e)));
    return () => {
      alive = false;
      void loaded?.destroy();
    };
  }, [file, host]);

  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const watcher = new ResizeObserver(([entry]) => entry && setWidth(Math.floor(entry.contentRect.width)));
    watcher.observe(el);
    return () => watcher.disconnect();
  }, []);

  useEffect(() => {
    if (!doc || !file || !canvas.current || !text.current || width < 50) return;
    let cancelled = false;
    let renderTask: ReturnType<Awaited<ReturnType<PDFDocumentProxy["getPage"]>>["render"]> | null = null;
    let textLayer: TextLayer | null = null;
    const layer = text.current;
    const surface = canvas.current;

    (async () => {
      const p = await doc.getPage(page);
      if (cancelled) return;
      const scale = (width - 24) / p.getViewport({ scale: 1 }).width;
      const viewport = p.getViewport({ scale });
      const ratio = window.devicePixelRatio || 1;
      surface.width = Math.floor(viewport.width * ratio);
      surface.height = Math.floor(viewport.height * ratio);
      surface.style.width = `${viewport.width}px`;
      surface.style.height = `${viewport.height}px`;
      renderTask = p.render({ canvas: surface, viewport, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] });

      layer.replaceChildren();
      layer.style.setProperty("--total-scale-factor", String(scale));
      textLayer = new TextLayer({ textContentSource: p.streamTextContent(), container: layer, viewport });
      await Promise.all([renderTask.promise, textLayer.render()]);
      if (!cancelled) void session.dispatch(instanceId, "passage", { assetId: file.assetId, page, text: "" } satisfies Passage);
    })().catch((e) => {
      // pdf.js rejects a cancelled render on purpose; only real failures are shown.
      if (!cancelled) setError(errorText(e));
    });

    return () => {
      cancelled = true;
      renderTask?.cancel();
      textLayer?.cancel();
    };
  }, [doc, file, page, width, session, instanceId]);

  const pick = () => {
    const chosen = window.getSelection();
    if (!file || !chosen || chosen.isCollapsed || !text.current?.contains(chosen.anchorNode)) return;
    const quote = chosen.toString().replace(/\s+/g, " ").trim();
    if (quote) void session.dispatch(instanceId, "passage", { assetId: file.assetId, page, text: quote } satisfies Passage);
  };

  const pages = doc?.numPages ?? 0;
  const go = (to: number) => setPage(Math.min(Math.max(1, to), pages));

  return (
    <Panel
      title={file ? file.name : title}
      actions={
        doc && (
          <div className="pager">
            <button className="icon-button" onClick={() => go(page - 1)} disabled={page <= 1} aria-label="Previous page"><Icon name="previous" /></button>
            <span aria-live="polite">
              {page} / {pages}
            </span>
            <button className="icon-button" onClick={() => go(page + 1)} disabled={page >= pages} aria-label="Next page"><Icon name="next" /></button>
          </div>
        )
      }
    >
      <div
        className="reader"
        ref={frame}
        tabIndex={0}
        onMouseUp={pick}
        onKeyUp={(e) => {
          if (e.key === "ArrowRight" || e.key === "PageDown") go(page + 1);
          else if (e.key === "ArrowLeft" || e.key === "PageUp") go(page - 1);
          else pick();
        }}
      >
        {error && <p className="error" role="alert">Couldn't open this PDF: {error}</p>}
        {!file && (
          <div className="empty">
            <p>Pick a source to read it here.</p>
            <p className="muted">Select text to quote it in a note.</p>
          </div>
        )}
        {file && !doc && !error && <p className="muted">Opening…</p>}
        <div className="page-sheet" hidden={!doc}>
          <canvas ref={canvas} />
          <div className="textLayer" ref={text} />
        </div>
      </div>
    </Panel>
  );
};
