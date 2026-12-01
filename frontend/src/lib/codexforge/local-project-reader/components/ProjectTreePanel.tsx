import type { CSSProperties } from "react";
import type { ProjectTreeModel } from "../local-project-reader-types";
import { buildLocalProjectReaderStableKey } from "../local-project-reader-types";

export function ProjectTreePanel({
  tree,
  selectedPath,
  onSelectPath,
}: {
  tree: ProjectTreeModel;
  selectedPath: string;
  onSelectPath: (path: string) => void;
}) {
  return (
    <section
      data-codexforge-project-tree-panel="ProjectTreePanel renders real project tree stable keys"
      style={panel}
    >
      <div style={header}>
        <div>
          <h3 style={heading}>Project tree</h3>
          <strong>{tree.summary.fileCount} files</strong>
        </div>
        <span style={pill}>{tree.summary.directoryCount} dirs</span>
      </div>
      <div style={treeList}>
        {tree.flattened.slice(0, 240).map((node, index) => {
          const active = node.path === selectedPath;
          const unavailableExplanationId = node.selectable
            ? undefined
            : `codexforge-files-project-tree-${encodeURIComponent(node.path)}-explanation`;
          return (
            <div
              key={buildLocalProjectReaderStableKey("tree", node.path, index)}
              style={treeItem}
            >
              <button
                type="button"
                disabled={!node.selectable}
                aria-describedby={unavailableExplanationId}
                aria-pressed={node.selectable ? active : undefined}
                onClick={() => node.selectable && onSelectPath(node.path)}
                style={treeRow(active, node.selectable, node.depth)}
                title={node.path}
              >
                <span style={kind}>{node.type === "directory" ? "dir" : node.extension || "file"}</span>
                <span style={pathText}>{node.path}</span>
                <span style={risk}>{node.riskHint}</span>
              </button>
              {unavailableExplanationId ? (
                <p id={unavailableExplanationId} style={unavailableExplanation}>
                  {node.type === "directory"
                    ? `${node.path} is a directory grouping and cannot be selected. Choose a file inside ${node.path} for a read-only preview.`
                    : `${node.path} cannot be selected because read-only preview blocks binary or generated files.`}
                </p>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function treeRow(active: boolean, selectable: boolean, depth: number): CSSProperties {
  return {
    alignItems: "center",
    border: active ? "1px solid rgba(45,212,191,0.42)" : "1px solid rgba(148,163,184,0.12)",
    background: active ? "rgba(20,184,166,0.15)" : "rgba(15,23,42,0.54)",
    borderRadius: 8,
    color: selectable ? "#e2e8f0" : "#afbdce",
    cursor: selectable ? "pointer" : "default",
    display: "grid",
    gap: 8,
    gridTemplateColumns: "minmax(0, 3em) minmax(0, 1fr) auto",
    minWidth: 0,
    minHeight: "var(--shell-target-size)",
    padding: "8px 9px",
    paddingLeft: Math.min(28, depth * 8) + 9,
    textAlign: "left",
  };
}

const panel: CSSProperties = {
  border: "1px solid rgba(148,163,184,0.16)",
  background: "rgba(2,6,23,0.70)",
  borderRadius: 8,
  padding: 12,
  display: "grid",
  gap: 10,
  minWidth: 0,
};

const header: CSSProperties = {
  alignItems: "center",
  display: "flex",
  justifyContent: "space-between",
  gap: 10,
  minWidth: 0,
};

const heading: CSSProperties = {
  color: "var(--shell-ink)",
  fontSize: "1.125rem",
  margin: 0,
};

const pill: CSSProperties = {
  border: "1px solid rgba(125,211,252,0.20)",
  borderRadius: 8,
  color: "#bfdbfe",
  fontSize: "0.875rem",
  fontWeight: 850,
  padding: "5px 7px",
};

const treeList: CSSProperties = {
  display: "grid",
  gap: 6,
  maxHeight: 660,
  minWidth: 0,
  overflow: "auto",
};

const treeItem: CSSProperties = {
  display: "grid",
  gap: 4,
  minWidth: 0,
};

const unavailableExplanation: CSSProperties = {
  color: "#94a3b8",
  fontSize: "0.875rem",
  lineHeight: 1.4,
  margin: 0,
  overflowWrap: "anywhere",
  padding: "0 9px 2px",
};

const kind: CSSProperties = {
  color: "#7dd3fc",
  fontSize: "var(--shell-meta-size)",
  overflowWrap: "anywhere",
};

const pathText: CSSProperties = {
  fontSize: "var(--shell-text-size)",
  fontWeight: 650,
  lineHeight: 1.5,
  overflowWrap: "anywhere",
};

const risk: CSSProperties = {
  color: "#94a3b8",
  fontSize: "var(--shell-meta-size)",
};
