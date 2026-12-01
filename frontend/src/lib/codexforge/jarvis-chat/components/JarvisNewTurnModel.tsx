"use client";

import { useEffect, useState } from "react";
import { fetchJarvisChatRuntimeStatus } from "../jarvis-chat-api-client";

export function JarvisNewTurnModel({ className }: { className?: string }) {
  const [model, setModel] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    let active = true;
    void fetchJarvisChatRuntimeStatus()
      .then((status) => { if (active) setModel(status.runtimeModel); })
      .catch(() => { if (active) setModel(null); });
    return () => { active = false; };
  }, []);

  return (
    <p className={className} role="status">
      Model for new messages · {model ?? (model === undefined ? "Loading…" : "Unavailable")}
    </p>
  );
}
