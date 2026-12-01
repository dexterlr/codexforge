"use client";

import { usePathname } from "next/navigation";
import type { CodexForgeAppShellProps } from "../navigation-shell-types";
import { CodexForgeAppShell as ShellAtPath } from "./CodexForgeAppShell";

export function CodexForgeAppShell(props: CodexForgeAppShellProps) {
  const pathname = usePathname();
  return <ShellAtPath {...props} activePath={props.activePath ?? pathname ?? "/"} />;
}

export const UnifiedCodexForgeShell = CodexForgeAppShell;
