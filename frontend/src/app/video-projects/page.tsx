import type { Metadata } from "next";
import { buildCodexForgeWorkspaceSummary } from "@/lib/codexforge/files/server/project-files";
import VideoProjectsPageClient from "./page-client";

export const metadata: Metadata = {
  title: "Projects",
  description: "Review the repository-configured CodexForge workspace and continue safely in Jarvis.",
};

export default async function VideoProjectsPage() {
  const workspace = await buildCodexForgeWorkspaceSummary();
  return (
    <VideoProjectsPageClient
      workspace={workspace}
    />
  );
}
