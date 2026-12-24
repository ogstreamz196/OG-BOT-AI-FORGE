import { useEffect, useState } from "react";
import "./signature-design.css";

const KEY = "og-forge-design";

export function useSignatureDesign() {
  const [signature, setSignature] = useState(false);
  useEffect(() => {
    try {
      setSignature(localStorage.getItem(KEY) === "signature");
    } catch {
      // Original design remains available when storage is blocked.
    }
  }, []);
  useEffect(() => {
    const root = document.documentElement;
    if (signature) root.dataset["forgeDesign"] = "signature";
    else delete root.dataset["forgeDesign"];
    return () => { delete root.dataset["forgeDesign"]; };
  }, [signature]);
  function change(next: boolean) {
    setSignature(next);
    try { localStorage.setItem(KEY, next ? "signature" : "original"); } catch {
      // Session-only preference.
    }
  }
  return { signature, change };
}

export function SignatureDesign({ signature, change }: ReturnType<typeof useSignatureDesign>) {
  return (
    <section className="mb-4 rounded-xl border border-border bg-card p-4">
      <h3 className="text-sm font-semibold">Studio appearance</h3>
      <p className="mt-1 text-xs text-muted-foreground">Visual preference for this browser only. No effect on AI engines or gaming mode.</p>
      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Studio appearance">
        {([false, true] as const).map((value) => (
          <button key={String(value)} type="button" aria-pressed={signature === value}
            onClick={() => change(value)}
            className={signature === value ? "min-h-11 rounded-lg bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground" : "min-h-11 rounded-lg border border-border px-3 py-2 text-sm"}>
            {value ? "ChatGPT Signature" : "Claude Original"}
          </button>
        ))}
      </div>
    </section>
  );
}
