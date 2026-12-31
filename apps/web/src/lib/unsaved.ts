import { createContext, type RefObject, useContext, useEffect } from "react";

export const UnsavedContext = createContext<RefObject<string | null> | null>(
  null,
);

export function useUnsavedChanges(label: string | null) {
  const current = useContext(UnsavedContext);
  useEffect(() => {
    if (!label || !current) return;
    current.current = label;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      current.current = null;
      window.removeEventListener("beforeunload", beforeUnload);
    };
  }, [label, current]);
}
