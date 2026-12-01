import "server-only";
import { promises as fs } from "node:fs";
import { NextResponse } from "next/server";
import { CODEXFORGE_PROJECT_ROOT, resolveCodexForgeProjectPath } from "@/lib/codexforge/server-safe-paths";
import { DEFAULT_PROJECT_SNAPSHOT_LIMIT, readProjectSnapshot } from "@/lib/codexforge/local-project-reader/server/snapshot";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PROJECT_ROOT = CODEXFORGE_PROJECT_ROOT;
const MAX_RESULTS = 1000;
function resolveProjectPath(requestedPath = "."): string | null {
  try {
    return resolveCodexForgeProjectPath(requestedPath, {
      outsideBaseError: "Path traversal guard rejected the requested path.",
      unsafeRelativeError: "Path traversal guard rejected the requested path.",
    }).absolutePath;
  } catch {
    return null;
  }
}

function parseMaxResults(url: URL): number {
  const value = Number(url.searchParams.get("maxResults") ?? DEFAULT_PROJECT_SNAPSHOT_LIMIT);
  if (!Number.isFinite(value)) return DEFAULT_PROJECT_SNAPSHOT_LIMIT;
  return Math.max(1, Math.min(Math.floor(value), MAX_RESULTS));
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const requestedPath = url.searchParams.get("path")?.trim() || ".";
  const rootAbs = resolveProjectPath(requestedPath);

  if (!rootAbs) {
    return NextResponse.json({ ok: false, error: "Path traversal guard rejected the requested path." }, { status: 400 });
  }

  const stat = await fs.stat(rootAbs).catch(() => null);
  if (!stat || !stat.isDirectory()) {
    return NextResponse.json({ ok: false, error: "Requested project path is not a directory." }, { status: 400 });
  }

  const maxResults = parseMaxResults(url);
  const result = await readProjectSnapshot(rootAbs, maxResults);
  const fileCount = result.entries.filter((entry) => entry.type === "file").length;
  const directoryCount = result.entries.filter((entry) => entry.type === "directory").length;

  return NextResponse.json({
    ok: true,
    root: PROJECT_ROOT,
    entries: result.entries,
    fileCount,
    directoryCount,
    capped: result.capped,
    maxResults,
    safety: "Read-only project snapshot with path traversal guard, file size cap, binary guard, and no command execution.",
  });
}
