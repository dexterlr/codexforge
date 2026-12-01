import type { Metadata } from "next";
import { buildCodexForgeWorkspaceSummary } from "@/lib/codexforge/files/server/project-files";
import VideoWorkflowsPageClient from "./page-client";

export const metadata: Metadata = {
  title: "Workflows",
  description: "Understand planning and approval boundaries while no connected workflow or template inventory is available.",
};

export default async function VideoWorkflowsPage() {
  const workspace = await buildCodexForgeWorkspaceSummary();
  return (
    <VideoWorkflowsPageClient
      workspace={{ root: workspace.root, fileCount: workspace.fileCount }}
    />
  );
}
