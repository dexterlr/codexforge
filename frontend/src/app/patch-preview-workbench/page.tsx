import type { Metadata } from "next";
import { buildCodexForgeWorkspaceSummary } from "@/lib/codexforge/files/server/project-files";
import PatchPreviewWorkbenchPageClient from "./page-client";

export const metadata: Metadata = {
  title: "Patch Review",
  description: "Review proposed changes before a separate explicit application approval; no patch is silently applied.",
};

export default async function PatchPreviewWorkbenchPage() {
  const workspace = await buildCodexForgeWorkspaceSummary();
  return (
    <PatchPreviewWorkbenchPageClient
      workspace={{ root: workspace.root, fileCount: workspace.fileCount }}
    />
  );
}
