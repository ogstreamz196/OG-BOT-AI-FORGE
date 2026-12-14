import { Download } from "lucide-react";
import { Btn } from "./ui";
import { downloadDriveSetup } from "@/lib/drive-setup";

/** The 1-click drive setup, downloadable from anywhere the drive is missed. */
export function DriveSetupButton({
  variant,
  className,
}: {
  variant?: "primary" | "ghost";
  className?: string;
}) {
  return (
    <Btn
      variant={variant ?? "primary"}
      className={className ?? ""}
      onClick={() => void downloadDriveSetup()}
    >
      <Download className="mr-1 inline h-4 w-4" /> Download 1-click setup
    </Btn>
  );
}
