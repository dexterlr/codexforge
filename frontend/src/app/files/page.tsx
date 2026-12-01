import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { buildCodexForgeFilesContext } from "@/lib/codexforge/files/file-context";
import { collectCodexForgeProjectFiles } from "@/lib/codexforge/files/server/project-files";
import type { CodexForgeFileNode } from "@/lib/codexforge/files/types";
import type { ProjectReaderEntry, ProjectReaderSnapshot } from "@/lib/codexforge/local-project-reader";
import { DEFAULT_PROJECT_SNAPSHOT_LIMIT, readProjectSnapshot } from "@/lib/codexforge/local-project-reader/server/snapshot";
import { CODEXFORGE_PROJECT_ROOT } from "@/lib/codexforge/server-safe-paths";
import FilesPageClient from "./page-client";

export const metadata: Metadata = {
  title: "Project Files",
  description:
    "Browse and preview files inside the bounded project root, then continue to explicit Patch Review and allowlisted Validation.",
};

function toReaderEntry(file: CodexForgeFileNode): ProjectReaderEntry {
  return {
    path: file.path,
    name: file.name,
    type: "file",
    extension: file.extension,
    lineCount: file.lineCount,
    sizeLabel: "indexed",
  };
}

export default async function FilesPage({
  searchParams,
}: {
  searchParams: Promise<{ file?: string | string[] }>;
}) {
  const { file } = await searchParams;
  if (file !== undefined && (typeof file !== "string" || !file.trim())) notFound();
  const initialData = await buildCodexForgeFilesContext({ limit: 80 });
  const entries = initialData.files.map(toReaderEntry);
  let selectedPath = initialData.selectedFile?.path ?? null;
  if (file) {
    if (!entries.some(entry => entry.path === file)) {
      // The refreshed reader also lists assets and files too large for a text preview.
      const refreshed = await readProjectSnapshot(CODEXFORGE_PROJECT_ROOT, DEFAULT_PROJECT_SNAPSHOT_LIMIT, file);
      const exact = refreshed.entries.find(entry => entry.path === file);
      if (exact) {
        entries.push(exact);
      } else {
        const result = await collectCodexForgeProjectFiles({ path: file, limit: 1 });
        const indexed = result.files.find(entry => entry.path === file);
        if (!indexed) notFound();
        entries.push(toReaderEntry(indexed));
      }
    }
    selectedPath = file;
  }
  const snapshot: ProjectReaderSnapshot | null = entries.length ? {
    ok: true,
    root: initialData.summary.root,
    entries,
    fileCount: entries.length,
    directoryCount: 0,
    capped: initialData.summary.truncated,
    maxResults: initialData.summary.maxFileCount,
    safety: "Initial server context is read-only and bounded.",
  } : null;
  return (
    <FilesPageClient
      key={selectedPath}
      snapshot={snapshot}
      workspace={{
        root: initialData.summary.root,
        fileCount: initialData.summary.totalFiles,
        selectedFile: selectedPath,
      }}
    />
  );
}
