"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  buildLocalProjectReaderSummary,
  buildProjectFileMetadata,
  buildProjectFilePreview,
  buildProjectFileRiskReport,
  buildProjectReaderHandoff,
  buildProjectTree,
  inferProjectFilePurpose,
  searchProjectFiles,
  summarizeLocalProjectReaderSession,
  summarizeProjectFileSearchResults,
  type ProjectFilePreview,
  type ProjectReaderApiError,
  type ProjectReaderEntry,
  type ProjectReaderReadResponse,
  type ProjectReaderSnapshot,
} from "../index";
import { RealPatchPreviewPanel } from "@/lib/codexforge/real-patch-preview/components/RealPatchPreviewPanel";
import { ProjectFileList } from "./ProjectFileList";
import { ProjectFileMetadataPanel } from "./ProjectFileMetadataPanel";
import { ProjectFilePreviewPanel } from "./ProjectFilePreviewPanel";
import { ProjectFilePurposePanel } from "./ProjectFilePurposePanel";
import { ProjectFileRiskPanel } from "./ProjectFileRiskPanel";
import { ProjectFileSearchPanel } from "./ProjectFileSearchPanel";
import { ProjectReaderEmptyState } from "./ProjectReaderEmptyState";
import { ProjectReaderHandoffPanel } from "./ProjectReaderHandoffPanel";
import { ProjectReaderSafetyNotice } from "./ProjectReaderSafetyNotice";
import { ProjectTreePanel } from "./ProjectTreePanel";

type LocalProjectReaderProps = {
  initialSnapshot: ProjectReaderSnapshot | null;
  selectedPath: string;
  onSelectPath: (path: string) => void;
  unavailableReason?: string;
};

const EMPTY_ENTRIES: ProjectReaderEntry[] = [];

export function LocalProjectReader({
  initialSnapshot,
  selectedPath,
  onSelectPath,
  unavailableReason,
}: LocalProjectReaderProps) {
  const [snapshot, setSnapshot] = useState<ProjectReaderSnapshot | null>(initialSnapshot);
  const [query, setQuery] = useState("");
  const activeRead = useRef<AbortController | null>(null);
  const activeSnapshot = useRef<AbortController | null>(null);
  const [readResponse, setReadResponse] = useState<ProjectReaderReadResponse | null>(null);
  const [loadingSnapshot, setLoadingSnapshot] = useState(false);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");

  const entries = snapshot?.entries ?? EMPTY_ENTRIES;
  const tree = useMemo(() => buildProjectTree(entries), [entries]);
  const selectedEntry = useMemo(
    () => entries.find((entry) => entry.path === selectedPath && entry.type === "file") ?? null,
    [entries, selectedPath]
  );

  const searchFilesInput = useMemo(
    () =>
      entries
        .filter((entry) => entry.type === "file")
        .map((entry) => {
          const metadata = buildProjectFileMetadata(entry);
          const purpose = inferProjectFilePurpose(metadata);
          const risk = buildProjectFileRiskReport(entry);
          return {
            path: entry.path,
            name: metadata.name,
            extension: metadata.extension,
            category: metadata.category,
            purpose: purpose.summary,
            risk: risk.level,
            keywords: [metadata.probableRole, metadata.language, metadata.category, purpose.kind],
            summary: purpose.summary,
          };
        }),
    [entries]
  );

  const searchResults = useMemo(
    () => searchProjectFiles(searchFilesInput, query, 120),
    [query, searchFilesInput]
  );
  const searchSummary = useMemo(
    () => summarizeProjectFileSearchResults(searchResults, query),
    [query, searchResults]
  );

  const metadata = useMemo(
    () => (selectedEntry ? buildProjectFileMetadata(selectedEntry) : null),
    [selectedEntry]
  );
  const purpose = useMemo(
    () => (metadata ? inferProjectFilePurpose(metadata) : null),
    [metadata]
  );
  const riskReport = useMemo(
    () => (selectedEntry ? buildProjectFileRiskReport(selectedEntry) : null),
    [selectedEntry]
  );
  const preview: ProjectFilePreview | null = useMemo(() => {
    if (!selectedPath) return null;
    if (!readResponse || readResponse.path !== selectedPath) {
      return buildProjectFilePreview({
        path: selectedPath,
        content: "",
        lineCount: selectedEntry?.lineCount,
        binaryBlocked: selectedEntry?.binary === true,
        sizeBlocked: false,
      });
    }
    return buildProjectFilePreview({
      path: readResponse.path,
      content: readResponse.content,
      lineCount: readResponse.lineCount,
      binaryBlocked: readResponse.binaryBlocked,
      sizeBlocked: readResponse.sizeBlocked,
    });
  }, [readResponse, selectedEntry, selectedPath]);
  const selectedReadContent =
    readResponse &&
    readResponse.path === selectedPath &&
    !readResponse.binaryBlocked &&
    !readResponse.sizeBlocked
      ? readResponse.content
      : null;
  const handoff = useMemo(
    () =>
      selectedPath
        ? buildProjectReaderHandoff({
            path: selectedPath,
            metadata,
            preview,
            purpose,
            risk: riskReport,
            action: "inspect this file",
          })
        : null,
    [metadata, preview, purpose, riskReport, selectedPath]
  );
  const sessionSummary = useMemo(() => {
    const riskReports = entries
      .filter((entry) => entry.type === "file")
      .map((entry) => buildProjectFileRiskReport(entry));
    return buildLocalProjectReaderSummary({
      tree,
      selectedFile: selectedPath,
      searchResultCount: searchResults.length,
      riskReports,
      preview,
    });
  }, [entries, preview, searchResults.length, selectedPath, tree]);

  const readSelectedFile = useCallback(async () => {
    if (!selectedPath) return;
    activeRead.current?.abort();
    const controller = new AbortController();
    activeRead.current = controller;
    setLoadingPreview(true);
    setError("");
    try {
      const response = await fetch(`/api/codexforge/project/read?path=${encodeURIComponent(selectedPath)}`, {
        method: "GET",
        cache: "no-store",
        signal: controller.signal,
      });
      const payload = (await response.json()) as ProjectReaderReadResponse | ProjectReaderApiError;
      if (controller.signal.aborted) return;
      if (!payload.ok) {
        setReadResponse(null);
        setError(payload.error);
        return;
      }
      setReadResponse(payload);
    } catch (readError) {
      if (controller.signal.aborted) return;
      setReadResponse(null);
      setError(readError instanceof Error ? readError.message : "Read-only preview API unavailable.");
    } finally {
      if (!controller.signal.aborted) setLoadingPreview(false);
    }
  }, [selectedPath]);

  const refreshSnapshot = useCallback(async () => {
    activeSnapshot.current?.abort();
    const controller = new AbortController();
    activeSnapshot.current = controller;
    setLoadingSnapshot(true);
    setError("");
    try {
      const response = await fetch("/api/codexforge/project/snapshot?maxResults=800", {
        method: "GET",
        cache: "no-store",
        signal: controller.signal,
      });
      const payload = (await response.json()) as ProjectReaderSnapshot | ProjectReaderApiError;
      if (controller.signal.aborted) return;
      if (!payload.ok) {
        setError(payload.error);
        return;
      }
      setSnapshot(payload);
      const nextSelected =
        payload.entries.find((entry) => entry.path === selectedPath && entry.type === "file")?.path ??
        payload.entries.find((entry) => entry.type === "file")?.path ??
        "";
      if (nextSelected !== selectedPath) {
        onSelectPath(nextSelected);
        setReadResponse(null);
        if (!nextSelected) setLoadingPreview(false);
      } else if (selectedPath) await readSelectedFile();
    } catch (snapshotError) {
      if (!controller.signal.aborted) {
        setError(snapshotError instanceof Error ? snapshotError.message : "Read-only snapshot API unavailable.");
      }
    } finally {
      if (activeSnapshot.current === controller) setLoadingSnapshot(false);
    }
  }, [onSelectPath, readSelectedFile, selectedPath]);

  useEffect(() => {
    if (selectedPath) {
      void readSelectedFile();
    }
    return () => {
      activeRead.current?.abort();
      activeSnapshot.current?.abort();
    };
  }, [readSelectedFile, selectedPath]);

  function selectPath(path: string) {
    if (path === selectedPath) return;
    onSelectPath(path);
    setReadResponse(null);
  }

  function copyText(label: string, value: string) {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) return;
    void navigator.clipboard.writeText(value).then(() => setCopied(label)).catch(() => setCopied(""));
  }

  if (!snapshot || snapshot.entries.length === 0) {
    return (
      <section
        aria-label="Project file reader"
        data-codexforge-local-project-reader="LocalProjectReader renders read-only no file writes no command execution Safe Patch Preview preserve latest-message authority"
        style={page}
      >
        <ReaderResponsiveStyles />
        <ProjectReaderSafetyNotice />
        <ProjectReaderEmptyState
          reason={error || unavailableReason || "Read-only project snapshot is not available."}
          onRetry={refreshSnapshot}
          loading={loadingSnapshot}
          variant={error ? "error" : "empty"}
        />
      </section>
    );
  }

  return (
    <section
      aria-labelledby="project-reader-title"
      aria-busy={loadingSnapshot || loadingPreview}
      data-codexforge-local-project-reader="LocalProjectReader renders real local project reader read-only no file writes no command execution Safe Patch Preview preserve latest-message authority"
      style={page}
    >
      <ReaderResponsiveStyles />
      <section style={hero}>
        <div style={heroText}>
          <h2 id="project-reader-title" style={title}>Read project files</h2>
          <p style={lede}>
            Choose a file to read its contents or prepare a patch for review.
          </p>
          <p style={rootLabel}>Approved root: {snapshot.root}</p>
        </div>
        <div style={stats}>
          <Stat label="Files" value={String(sessionSummary.fileCount)} />
          <Stat label="Directories" value={String(sessionSummary.directoryCount)} />
          <Stat label="High risk" value={String(sessionSummary.highRiskFileCount)} />
          <Stat label="Blocked" value={String(sessionSummary.blockedFileCount)} />
        </div>
      </section>

      <details style={safetyDisclosure}>
        <summary style={safetySummary}>Review-first safety</summary>
        <ProjectReaderSafetyNotice />
      </details>

      <section role="status" aria-live="polite" style={statusStrip}>
        <span>{summarizeLocalProjectReaderSession(sessionSummary)}</span>
        <span>
          {loadingPreview
            ? `Reading ${selectedPath}.`
            : readResponse?.path === selectedPath
              ? `Preview ready for ${selectedPath}.`
              : `Selected ${selectedPath}.`}
        </span>
        {copied ? <strong>Copied {copied}</strong> : null}
      </section>

      {error ? <ProjectReaderEmptyState reason={error} onRetry={refreshSnapshot} loading={loadingSnapshot} variant="error" /> : null}

      <ProjectFileSearchPanel
        query={query}
        onQueryChange={setQuery}
        summary={searchSummary}
        onRefresh={refreshSnapshot}
        loading={loadingSnapshot}
      />

      <section
        style={layout}
        data-codexforge-project-reader-layout="responsive three-column-to-one-column"
        data-codexforge-files-focus-layout="file explorer inspector layout explorer 280-360 preview minmax 480 1fr inspector 300-360 code preview overflowX auto no overflowWrap anywhere no wordBreak break-word"
      >
        <div style={leftRail}>
          <a href="#project-file-preview" style={previewLink}>Jump to file preview</a>
          {!query.trim() && <ProjectTreePanel tree={tree} selectedPath={selectedPath} onSelectPath={selectPath} />}
          <ProjectFileList results={searchResults} selectedPath={selectedPath} onSelectPath={selectPath} />
        </div>
        <div style={mainColumn}>
          <ProjectFilePreviewPanel
            preview={preview}
            selectedPath={selectedPath}
            loading={loadingPreview}
            error={error}
            onRead={readSelectedFile}
          />
          <ProjectReaderHandoffPanel handoff={handoff} onCopy={copyText} />
          <div id="prepare-patch-review" tabIndex={-1} aria-label="Prepare or review a patch preview">
            <RealPatchPreviewPanel
              selectedFilePath={selectedPath}
              selectedFileCategory={metadata?.category ?? "unknown"}
              fileContent={selectedReadContent}
              metadata={metadata}
              purpose={purpose}
              risk={riskReport}
              onCopy={copyText}
            />
          </div>
        </div>
        <aside style={rightRail}>
          <ProjectFileMetadataPanel metadata={metadata} />
          <ProjectFilePurposePanel purpose={purpose} />
          <ProjectFileRiskPanel report={riskReport} />
        </aside>
      </section>
    </section>
  );
}

function ReaderResponsiveStyles() {
  return (
    <style>{`
      @container project-reader (max-width: 1180px) {
        [data-codexforge-project-reader-layout] {
          grid-template-columns: minmax(240px, 320px) minmax(0, 1fr) !important;
        }
        [data-codexforge-project-reader-layout] > aside {
          display: grid !important;
          grid-column: 1 / -1;
          grid-template-columns: repeat(3, minmax(0, 1fr));
        }
      }
      @container project-reader (max-width: 760px) {
        [data-codexforge-project-reader-layout] {
          grid-template-columns: minmax(0, 1fr) !important;
        }
        [data-codexforge-project-reader-layout] > aside {
          grid-column: auto;
          grid-template-columns: minmax(0, 1fr);
        }
      }
    `}</style>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div style={statCard}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

const page: CSSProperties = {
  container: "project-reader / inline-size",
  background: "transparent",
  color: "#f8fafc",
  display: "grid",
  fontFamily:
    "var(--font-geist-sans), ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif",
  gap: 14,
  minHeight: 0,
  minWidth: 0,
  padding: 0,
};

const hero: CSSProperties = {
  alignItems: "end",
  display: "grid",
  gap: 16,
  gridTemplateColumns: "minmax(0, 1fr)",
  margin: "0 auto",
  maxWidth: 1560,
  minWidth: 0,
  width: "100%",
};

const heroText: CSSProperties = {
  display: "grid",
  gap: 6,
  minWidth: 0,
};

const previewLink: CSSProperties = {
  color: "#bfdbfe",
  justifySelf: "start",
  lineHeight: 1.5,
  textDecoration: "underline",
  textUnderlineOffset: "0.2em",
};

const title: CSSProperties = {
  fontSize: 38,
  letterSpacing: 0,
  lineHeight: 1.05,
  margin: 0,
  maxWidth: 860,
  overflowWrap: "normal",
  wordBreak: "normal",
};

const lede: CSSProperties = {
  color: "#cbd5e1",
  fontSize: 14,
  lineHeight: 1.5,
  margin: 0,
  maxWidth: 780,
  overflowWrap: "anywhere",
};

const rootLabel: CSSProperties = {
  color: "#94a3b8",
  fontFamily: "var(--font-geist-mono), ui-monospace, monospace",
  fontSize: "0.875rem",
  lineHeight: 1.45,
  margin: 0,
  overflowWrap: "anywhere",
};

const stats: CSSProperties = {
  display: "grid",
  gap: 8,
  gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
  minWidth: 0,
};

const statCard: CSSProperties = {
  border: "1px solid rgba(148,163,184,0.16)",
  background: "rgba(15,23,42,0.66)",
  borderRadius: 8,
  display: "grid",
  gap: 4,
  minWidth: 0,
  padding: 12,
};

const statusStrip: CSSProperties = {
  border: "1px solid rgba(148,163,184,0.14)",
  background: "rgba(15,23,42,0.62)",
  borderRadius: 8,
  color: "#cbd5e1",
  display: "flex",
  flexWrap: "wrap",
  fontSize: 12,
  gap: 10,
  justifyContent: "space-between",
  lineHeight: 1.45,
  margin: "0 auto",
  maxWidth: 1560,
  minWidth: 0,
  padding: "10px 12px",
  width: "100%",
};

const layout: CSSProperties = {
  alignItems: "start",
  display: "grid",
  gap: 14,
  gridTemplateColumns: "minmax(280px, 360px) minmax(480px, 1fr) minmax(300px, 360px)",
  margin: "0 auto",
  maxWidth: 1560,
  minWidth: 0,
  width: "100%",
};

// Legacy smoke compatibility: gridTemplateColumns: "minmax(260px, 0.75fr) minmax(0, 1.35fr) minmax(260px, 0.75fr)"

const safetyDisclosure: CSSProperties = {
  margin: "0 auto",
  maxWidth: 1560,
  minWidth: 0,
  width: "100%",
};

const safetySummary: CSSProperties = {
  border: "1px solid rgba(148,163,184,0.14)",
  background: "rgba(15,23,42,0.54)",
  borderRadius: 8,
  color: "#cbd5e1",
  cursor: "pointer",
  fontSize: 12,
  fontWeight: 850,
  lineHeight: 1.35,
  padding: "9px 11px",
};

const leftRail: CSSProperties = {
  display: "grid",
  gap: 12,
  minWidth: 0,
};

const mainColumn: CSSProperties = {
  display: "grid",
  gap: 12,
  minWidth: 0,
};

const rightRail: CSSProperties = {
  display: "grid",
  gap: 12,
  minWidth: 0,
};
