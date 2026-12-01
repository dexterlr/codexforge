"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { CodexForgeAppShell } from "@/lib/codexforge/navigation-shell";
import { readBrainGraph, type CodexForgeBrainGraph } from "@/lib/codexforge/brain/graph";
import { ProjectMemoryView } from "@/lib/codexforge/brain/learning/components/ProjectMemoryPanel";
import { projectMemoryGraph } from "@/lib/codexforge/brain/learning/project-memory-graph";
import { useProjectMemory } from "@/lib/codexforge/brain/learning/use-project-memory";
import styles from "./brain.module.css";
import { ReviewedGraphRecovery } from "./reviewed-graph-recovery";

const BrainCommandCenter = dynamic(
  () => import("@/lib/codexforge/brain/components/brain-command-center").then(module => module.BrainCommandCenter),
  { loading: () => <p role="status">Loading graph tools…</p> }
);

type ReviewedState = { graph: CodexForgeBrainGraph | null; error: string | null };

export default function BrainPageClient() {
  const memory = useProjectMemory();
  const evidence = useMemo(() => projectMemoryGraph(memory.entries), [memory.entries]);
  const [source, setSource] = useState<"project-memory" | "reviewed-graph">("project-memory");
  const [reviewed, setReviewed] = useState<ReviewedState>({ graph: null, error: null });
  const [selection, setSelection] = useState<string | null>(null);

  useEffect(() => {
    function readReviewed() {
      try {
        setReviewed({ graph: readBrainGraph(), error: null });
      } catch {
        setReviewed({ graph: null, error: "The reviewed graph could not be read from this browser." });
      }
    }
    const frame = window.requestAnimationFrame(readReviewed);
    window.addEventListener("storage", readReviewed);
    window.addEventListener("focus", readReviewed);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("storage", readReviewed);
      window.removeEventListener("focus", readReviewed);
    };
  }, []);

  const usingMemory = source === "project-memory";
  const graph = usingMemory ? evidence : reviewed.graph;
  const loading = usingMemory ? memory.status === "loading" : !reviewed.graph && !reviewed.error;
  const error = usingMemory
    ? (memory.status === "error" ? "Project memory could not be loaded." : null)
    : reviewed.error;
  const selectedNode = graph?.nodes.find(node => node.id === selection) ?? null;

  return (
    <CodexForgeAppShell activePath="/brain" workspaceLabel="Brain" nextActionContext={{ hasMemoryReview: true }}
      contentMaxWidth="wide" pageChrome="standard" showSidebarBadges={false} showRightRail={false}>
      <div className={styles.page} data-codexforge-brain-unified-shell>
        <header className={styles.header}>
          <div>
            <h2>Brain workspace</h2>
            <p>Explore the connections between project decisions and their recorded outcomes.</p>
          </div>
          <Link href="/memory">Review graph memory</Link>
        </header>
        <section className={styles.workspace} aria-label="Brain visualization">
          <div className={styles.sourceRow}>
            <div role="group" aria-label="Graph source" className={styles.sourcePicker}>
              <button type="button" aria-pressed={usingMemory} onClick={() => setSource("project-memory")}>Project memory</button>
              <button type="button" aria-pressed={!usingMemory} onClick={() => setSource("reviewed-graph")}>Reviewed graph</button>
            </div>
            <p className={styles.sourceNote}>{usingMemory
              ? "Connections show which decisions replaced earlier ones and where outcomes were reported."
              : "Nodes and relationships saved in this browser through memory review."}</p>
          </div>
          {!usingMemory && <ReviewedGraphRecovery onRecovered={value => {
            setSelection(null);
            setReviewed({ graph: value, error: null });
          }} />}
          {loading && <p role="status">Loading {usingMemory ? "project memory" : "reviewed graph"}…</p>}
          {error && <div role="alert" className={styles.notice}>{error}
            {usingMemory && <button type="button" onClick={memory.refresh}>Retry loading memory</button>}
          </div>}
          {!loading && !error && graph && (
            <>
              {graph.nodes.length === 0 && (
                <div className={styles.notice} data-codexforge-brain-guarded-empty-state>
                  <strong>{usingMemory ? "No saved decisions or outcomes yet" : "No reviewed graph nodes yet"}</strong>
                  {usingMemory ? <p>Saved project decisions will appear here with their outcomes.</p>
                    : <Link href="/memory">Open Memory Review</Link>}
                </div>
              )}
              <BrainCommandCenter source={source} graph={graph} selectedNodeId={selectedNode?.id ?? null}
                selectedNode={selectedNode} onSelectNode={setSelection}
                memoryStatus={memory.developmentChatStatus} feedStatus={memory.status} />
            </>
          )}
        </section>
        <ProjectMemoryView memory={memory} showMap />
        <nav aria-label="Related Brain tools" className={styles.links}>
          <Link href="/brain-continuity">Continuity</Link>
          <Link href="/brain-governance">Governance</Link>
          <Link href="/brain-snapshots">Snapshots</Link>
        </nav>
      </div>
    </CodexForgeAppShell>
  );
}
