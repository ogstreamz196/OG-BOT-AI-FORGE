import { ExternalLink, FolderOpen } from "lucide-react";
import { cn } from "@/lib/utils";

/** The existing OG Vault catalog is the shared file location, not Forge's local creations gallery.
 * This is navigation only: the destination handles its own Admin/Boss sign-in and permissions.
 */
export const SHARED_GALLERY_URL = "https://vault.ogstreamz.co.uk/category/admin-apps";

export function SharedGalleryLink({ variant = "row" }: { variant?: "row" | "card" }) {
  const card = variant === "card";
  return (
    <a
      href={SHARED_GALLERY_URL}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        "flex min-h-11 min-w-0 max-w-full rounded-xl border border-border bg-card text-foreground transition hover:border-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
        card ? "flex-col items-center gap-1.5 rounded-2xl p-4 text-center" : "w-full items-start gap-3 p-3 text-left",
      )}
    >
      <FolderOpen aria-hidden className={cn("shrink-0 text-primary", card ? "h-7 w-7" : "mt-0.5 h-6 w-6")} />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <span className={cn("block font-semibold", card ? "text-xs" : "text-sm")}>Shared Gallery</span>
        <span className={cn("mt-1 block leading-relaxed text-muted-foreground", card ? "text-[10px]" : "text-xs")}>
          OG Vault Admin Apps · Admin/Boss sign-in required. Opens in a new tab (internet required).
        </span>
      </span>
      <ExternalLink className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
    </a>
  );
}
