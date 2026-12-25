/**
 * PdfPreview — a PDF's pages at the full width of the box, drawn by the app itself: the browsers' own
 * PDF viewers choose their size themselves (tiny pages in some). The pages before stay visible until
 * the new ones are drawn.
 */
import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
// The legacy build also runs in browsers that aren't on the newest version
import { GlobalWorkerOptions, PDFWorker, getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const workerSrc = new URL('pdfjs-dist/legacy/build/pdf.worker.min.mjs', import.meta.url).toString();
/** Started once and kept: starting it takes longer than drawing */
let worker: PDFWorker | null = null;

export function PdfPreview({ blob, label }: { blob: Blob | null; label: string }) {
  const pages = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'loading' | 'shown' | 'failed'>('loading');

  useEffect(() => {
    if (!blob) return;
    let cancelled = false;
    const draw = async () => {
      GlobalWorkerOptions.workerSrc = workerSrc;
      const data = await blob.arrayBuffer();
      if (!worker || worker.destroyed) worker = new PDFWorker();
      const task = getDocument({ data, worker });
      try {
        const doc = await task.promise;
        // Sharp on high-resolution screens, also when the window gets wider afterwards
        const width = Math.max(pages.current?.clientWidth ?? 0, 800) * Math.min(Math.max(window.devicePixelRatio || 1, 1.5), 2);
        const drawn: HTMLCanvasElement[] = [];
        for (let n = 1; n <= doc.numPages; n++) {
          if (cancelled) return;
          const page = await doc.getPage(n);
          const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(viewport.width);
          canvas.height = Math.round(viewport.height);
          canvas.className = 'block w-full bg-white shadow-md';
          canvas.setAttribute('role', 'img');
          canvas.setAttribute('aria-label', `${label} ${n} / ${doc.numPages}`);
          // "print" draws in one go; the screen mode waits for a screen refresh after every step (seconds per page)
          await page.render({ canvas, viewport, intent: 'print' }).promise;
          drawn.push(canvas);
        }
        if (cancelled) return;
        pages.current?.replaceChildren(...drawn);
        setState('shown');
      } finally {
        void task.destroy();
      }
    };
    draw().catch(err => {
      if (cancelled) return;
      console.error('[PdfPreview]', err);
      pages.current?.replaceChildren(); // never an outdated preview
      setState('failed');
    });
    return () => { cancelled = true; };
  }, [blob, label]);

  return (
    <div className="h-full overflow-y-auto [scrollbar-gutter:stable]">
      <div ref={pages} className="space-y-3 p-3" />
      {state === 'loading' && <Loader2 className="absolute left-1/2 top-1/2 h-6 w-6 animate-spin text-muted-foreground" />}
      {state === 'failed' && <p className="absolute inset-x-0 top-1/2 text-center text-sm text-muted-foreground">No preview available. The download works.</p>}
    </div>
  );
}
