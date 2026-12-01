import type { Metadata } from "next";
import { buildCodexForgeWorkspaceSummary } from "@/lib/codexforge/files/server/project-files";
import VideoAssetsPageClient from "./page-client";

export const metadata: Metadata = {
  title: "Assets",
  description: "Review honest project asset availability and planning metadata without generation or upload claims.",
};

export default async function VideoAssetsPage() {
  const workspace = await buildCodexForgeWorkspaceSummary();
  return (
    <VideoAssetsPageClient
      workspace={{ root: workspace.root, fileCount: workspace.fileCount }}
    />
  );
}
