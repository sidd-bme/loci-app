import { useEffect, useState } from "react";
import type { SetupChoice } from "../shared/setup";

export function useSetupPreferences(): SetupChoice | null {
  const [choice, setChoice] = useState<SetupChoice | null>(null);
  useEffect(() => {
    let acceptRead = true;
    const changed = (event: Event) => {
      const saved = (event as CustomEvent<SetupChoice>).detail;
      if (saved?.schema !== "loci.setup/v1" || !Array.isArray(saved.tools)) return;
      acceptRead = false;
      setChoice(saved);
    };
    window.addEventListener("loci-setup-changed", changed);
    // Let StrictMode replay the effect before reading the local choice. A later save wins.
    void Promise.resolve().then(async () => {
      if (!acceptRead) return;
      try {
        const preferences = await window.lociSetup?.preferences();
        if (acceptRead && preferences) setChoice(preferences.saved);
      } catch {
        // Tool discovery remains available in its standard order without setup.
      }
    });
    return () => {
      acceptRead = false;
      window.removeEventListener("loci-setup-changed", changed);
    };
  }, []);
  return choice;
}
