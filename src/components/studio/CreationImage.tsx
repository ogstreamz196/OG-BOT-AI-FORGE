import { useState, type ReactNode } from "react";
import { ImageOff, Loader2 } from "lucide-react";
import { useCreationSrc, type Creation } from "@/lib/gallery";

/**
 * A gallery picture. Loads signed in when the drive is reached over the internet,
 * and shows a calm placeholder (not a broken image) while loading or when it can't load.
 */
export function CreationImage({ creation, className }: { creation: Creation; className?: string }) {
  const { src, failed } = useCreationSrc(creation);
  const [broken, setBroken] = useState<string | null>(null);
  if (failed || !src || broken === src) {
    return (
      <div
        className={`flex flex-col items-center justify-center gap-1 bg-muted/30 p-3 text-center text-[10px] text-muted-foreground ${className ?? ""}`}
        role="img"
        aria-label={creation.prompt}
      >
        {failed || broken === src ? (
          <>
            <ImageOff className="h-6 w-6 opacity-50" />
            <span>Saved on the drive. It shows when the image engine is on.</span>
          </>
        ) : (
          <Loader2 className="h-5 w-5 animate-spin opacity-60" />
        )}
      </div>
    );
  }
  return (
    <img src={src} alt={creation.prompt} loading="lazy" className={className} onError={() => setBroken(src)} />
  );
}

/** Download link: uses the signed-in copy when the picture came over the internet. */
export function CreationDownload({
  creation,
  className,
  children,
}: {
  creation: Creation;
  className?: string;
  children: ReactNode;
}) {
  const { src } = useCreationSrc(creation);
  const name = `og-${creation.kind}-${creation.seed}.${creation.img?.filename.split(".").pop() ?? "png"}`;
  return (
    <a
      href={src ?? undefined}
      target="_blank"
      rel="noreferrer"
      download={name}
      title="Download"
      aria-disabled={!src}
      className={className}
    >
      {children}
    </a>
  );
}
