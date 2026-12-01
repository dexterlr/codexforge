import type { Metadata } from "next";
import { buildCodexForgeWorkspaceSummary } from "@/lib/codexforge/files/server/project-files";
import OperatorHomeContent from "./page-client";

export const metadata: Metadata = {
  title: "Home",
  description: "Start a bounded local-first task with Jarvis and reach Projects, Files, Patch Review, Validation, Audit, and Safety.",
};

export default async function OperatorHomePage() {
  const workspace = await buildCodexForgeWorkspaceSummary();
  return (
    <OperatorHomeContent
      workspace={workspace}
    />
  );
}
