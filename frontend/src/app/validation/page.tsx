import type { Metadata } from "next";
import { buildCodexForgeWorkspaceSummary } from "@/lib/codexforge/files/server/project-files";
import ValidationPageClient from "./page-client";

export const metadata: Metadata = {
  title: "Validation",
  description: "Prepare allowlisted checks, explicitly approve their exact commands, and review supplied output without arbitrary shell execution.",
};

export default async function ValidationPage() {
  const workspace = await buildCodexForgeWorkspaceSummary();
  return (
    <ValidationPageClient
      workspace={{ root: workspace.root, fileCount: workspace.fileCount }}
    />
  );
}
