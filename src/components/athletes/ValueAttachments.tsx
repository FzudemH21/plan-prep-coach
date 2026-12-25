import { Image as ImageIcon, Video } from 'lucide-react';
import { attachmentLabel, attachmentUrl, isVideoPath } from '@/utils/athleteUploads';

/** Photos / videos the athlete attached to a value in the history */
export function ValueAttachments({ paths }: { paths?: string[] }) {
  if (!paths?.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5 mt-1.5 ml-28">
      {paths.map(path => (
        <button
          key={path}
          type="button"
          onClick={async () => {
            const url = await attachmentUrl(path);
            if (url) window.open(url, '_blank', 'noopener,noreferrer');
          }}
          className="inline-flex items-center gap-1 text-xs rounded-md border bg-background px-2 py-1 hover:bg-muted"
          title="Open attachment"
        >
          {isVideoPath(path) ? <Video className="h-3 w-3" /> : <ImageIcon className="h-3 w-3" />}
          <span className="max-w-[160px] truncate">{attachmentLabel(path)}</span>
        </button>
      ))}
    </div>
  );
}
