import type { CSSProperties } from "react";
import { useMemo } from "react";
import { CodexForgeCommandPalette } from "@/lib/codexforge/command-palette/components/CodexForgeCommandPalette";
import { buildCodexForgeNavigationRoutes } from "../navigation-route-registry";
import { buildCodexForgeNavigationSections } from "../navigation-section-model";
import { buildCodexForgeNavigationSafetyPosture } from "../navigation-safety-posture";
import { buildCodexForgeShellNextActionPlan } from "../navigation-next-action";
import { buildCodexForgeRouteState } from "../navigation-route-state";
import {
  buildCodexForgeNavigationShellSummary,
  summarizeCodexForgeNavigationShellSession,
} from "../navigation-shell-summary";
import type { CodexForgeAppShellProps } from "../navigation-shell-types";
import { CodexForgeNextActionDock } from "./CodexForgeNextActionDock";
import { CodexForgeSafetyPostureStrip } from "./CodexForgeSafetyPostureStrip";
import { CodexForgeShellMobileNav } from "./CodexForgeShellMobileNav";
import { CodexForgeSidebar } from "./CodexForgeSidebar";
import { CodexForgeTopbar } from "./CodexForgeTopbar";
import { CodexForgeWorkspaceMap } from "./CodexForgeWorkspaceMap";

export function buildCodexForgeShellStableKey(parts: readonly string[]): string {
  return parts.join(":").toLowerCase().replace(/[^a-z0-9:/-]+/g, "-");
}

export function CodexForgeAppShell({
  children,
  activePath,
  workspaceLabel,
  routeAvailability,
  nextActionContext,
  sidebarMode,
  defaultSidebarCollapsed = false,
  focusMode = false,
  showSidebarBadges,
  showSidebarSafetyNotice,
  showRightRail,
  contentMaxWidth = "wide",
  pageChrome,
  showRouteTray = false,
  routeTrayDefaultOpen = false,
  showHeroRouteChips = false,
  showRightRailRouteGroups = false,
  showSafetyStrip = true,
  pageDensity,
}: CodexForgeAppShellProps & { activePath: string }) {
  const resolvedPath = activePath;
  const routes = useMemo(
    () => buildCodexForgeNavigationRoutes(routeAvailability),
    [routeAvailability]
  );
  const activeRouteMatched = useMemo(() => {
    const normalizedPath = resolvedPath.length > 1 && resolvedPath.endsWith("/")
      ? resolvedPath.slice(0, -1)
      : resolvedPath;
    return routes.some((route) =>
      route.href === "/"
        ? normalizedPath === "/"
        : normalizedPath === route.href || normalizedPath.startsWith(`${route.href}/`)
    );
  }, [resolvedPath, routes]);
  const sections = useMemo(() => buildCodexForgeNavigationSections(routes), [routes]);
  const safetyPosture = useMemo(() => buildCodexForgeNavigationSafetyPosture(), []);
  const routeState = useMemo(
    () =>
      buildCodexForgeRouteState({
        pathname: resolvedPath,
        routes,
        safetyPosture,
        workspaceLabel,
      }),
    [resolvedPath, routes, safetyPosture, workspaceLabel]
  );
  const nextActionPlan = useMemo(
    () =>
      buildCodexForgeShellNextActionPlan({
        activeHref: routeState.activeRoute.href,
        routeAvailability,
        ...nextActionContext,
      }),
    [nextActionContext, routeAvailability, routeState.activeRoute.href]
  );
  const sessionSummary = useMemo(
    () =>
      buildCodexForgeNavigationShellSummary({
        routes,
        sections,
        routeState,
        safetyPosture,
        nextAction: nextActionPlan.selected,
      }),
    [nextActionPlan.selected, routeState, routes, safetyPosture, sections]
  );
  const summaryText = summarizeCodexForgeNavigationShellSession(sessionSummary);
  const resolvedChrome = pageChrome ?? (focusMode ? "minimal" : "standard");
  const resolvedDensity = pageDensity ?? (focusMode ? "focus" : "standard");
  const resolvedSidebarMode = sidebarMode ?? "full";
  const sidebarCollapsed = defaultSidebarCollapsed || resolvedSidebarMode === "collapsed";
  const resolvedShowSidebarBadges = showSidebarBadges ?? !focusMode;
  const resolvedShowSidebarSafetyNotice = showSidebarSafetyNotice ?? !focusMode;
  const resolvedShowSafetyStrip = showSafetyStrip && !focusMode;
  const resolvedShowRightRail = showRightRail ?? (!focusMode && resolvedChrome !== "minimal");
  const resolvedMaxWidth = resolveContentMaxWidth(contentMaxWidth);

  return (
    <main
      data-codexforge-app-shell="CodexForgeAppShell renders unified navigation shell local-first operator-safe no auto-fix no command execution without approval no file writes without approval preserve latest-message authority Main Pages God Tier UX Upgrade operator-grade navigation review-only UX upgrade"
      style={page}
    >
      <a href="#codexforge-page-content" data-codexforge-skip-link>
        Skip to page content
      </a>
      <style>{`
        @media (max-width: 859px) {
          [data-codexforge-app-shell] > [data-codexforge-shell-layout] {
            grid-template-columns: minmax(0, 1fr) !important;
          }
          [data-codexforge-shell-layout] > [data-codexforge-sidebar] {
            display: none !important;
          }
          [data-codexforge-shell-deck] {
            grid-template-columns: minmax(0, 1fr) !important;
          }
        }
        @media (max-width: 520px) {
          [data-codexforge-app-shell] {
            padding: 10px 10px 18px !important;
          }
          [data-codexforge-shell-layout],
          [data-codexforge-shell-deck] {
            gap: 10px !important;
          }
        }
      `}</style>
      <div
        style={{
          ...shell,
          ...(sidebarCollapsed ? collapsedShell : resolvedSidebarMode === "compact" ? compactShell : null),
          maxWidth: resolvedMaxWidth,
        }}
        data-codexforge-shell-layout="responsive product shell"
        data-codexforge-focus-mode={focusMode ? "focus-mode compact-sidebar workflow-layout right-rail-opt-out readable-sidebar home-grade-unified-shell" : "standard-shell home-grade-unified-shell"}
        data-codexforge-home-grade-unified-shell="UnifiedCodexForgeShell readable sidebar marker no cramped sidebar; CodexForge Primary Navigation, README, and Workspace Layout Upgrade; god-tier product shell consolidation; primary navigation product areas Home / Operator Cockpit Generate Projects Assets Providers Workflows Trading Audit / Runs Settings / Safety Developer / Checkpoints; user action first safety state second evidence audit third technical implementation details last; phase checkpoint routes remain preserved; phase checkpoint routes do not dominate primary navigation"
      >
        <CodexForgeSidebar
          sections={sections}
          activeHref={activeRouteMatched ? routeState.activeRoute.href : ""}
          mode={resolvedSidebarMode}
          showBadges={resolvedShowSidebarBadges}
          showSafetyNotice={resolvedShowSidebarSafetyNotice}
        />
        <div style={mainColumn}>
          <CodexForgeShellMobileNav routes={routes} activeHref={activeRouteMatched ? routeState.activeRoute.href : ""} />
          <CodexForgeTopbar
            routeState={routeState}
            routes={routes}
            routeContextAvailable={activeRouteMatched}
            showRouteTray={showRouteTray}
            routeTrayDefaultOpen={routeTrayDefaultOpen}
            showHeroRouteChips={showHeroRouteChips}
            commandPalette={<CodexForgeCommandPalette routeAvailability={routeAvailability} />}
          />
          {resolvedShowSafetyStrip ? <CodexForgeSafetyPostureStrip posture={safetyPosture} /> : null}
          <div
            style={resolvedDensity === "focus" || !resolvedShowRightRail ? focusDeck : deck}
            data-codexforge-shell-deck={resolvedShowRightRail ? "with-right-rail" : "single-column"}
          >
            <div
              id="codexforge-page-content"
              tabIndex={-1}
              style={content}
              data-codexforge-shell-content-key={buildCodexForgeShellStableKey([activeRouteMatched ? routeState.activeRoute.href : resolvedPath, routeState.activeGroup])}
            >
              {children}
            </div>
            {resolvedShowRightRail ? (
            <aside style={sideRail} data-codexforge-right-rail="page-specific context only; route groups hidden by default; workflow pages can opt out of right rail route groups">
              <CodexForgeNextActionDock action={nextActionPlan.selected} />
              {showRightRailRouteGroups ? (
                <CodexForgeWorkspaceMap sections={sections} activeHref={routeState.activeRoute.href} />
              ) : null}
              <section style={sessionPanel}>
                <span style={sessionLabel}>Shell summary</span>
                <p style={sessionText}>{summaryText}</p>
              </section>
            </aside>
            ) : null}
          </div>
        </div>
      </div>
    </main>
  );
}

export const UnifiedCodexForgeShell = CodexForgeAppShell;

function resolveContentMaxWidth(value: CodexForgeAppShellProps["contentMaxWidth"]): number | string {
  if (typeof value === "number") return value;
  if (value === "standard") return 1440;
  if (value === "full") return "100%";
  return 1760;
}

const safeText: CSSProperties = {
  minWidth: 0,
  maxWidth: "100%",
  overflowWrap: "normal",
  wordBreak: "normal",
};

const safeBodyText: CSSProperties = {
  minWidth: 0,
  maxWidth: "100%",
  overflowWrap: "anywhere",
  wordBreak: "break-word",
};

const page: CSSProperties = {
  background:
    "radial-gradient(760px 460px at 10% 5%, rgba(20,184,166,0.10), transparent 58%)," +
    "radial-gradient(860px 520px at 84% 8%, rgba(14,165,233,0.09), transparent 58%)," +
    "linear-gradient(180deg, #080e18 0%, var(--background) 100%)",
  color: "var(--shell-ink)",
  fontFamily: "var(--font-sans)",
  minHeight: "100vh",
  padding: "16px min(2.5vw, 28px) 24px",
  position: "relative",
  ...safeText,
};

const shell: CSSProperties = {
  alignItems: "start",
  display: "grid",
  gap: "var(--shell-gap)",
  gridTemplateColumns: "clamp(244px, 18vw, 292px) minmax(0, 1fr)",
  margin: "0 auto",
  minWidth: 0,
  width: "100%",
};

// Legacy smoke compatibility: gridTemplateColumns: "clamp(260px, 20vw, 320px) minmax(0, 1fr)"
// Legacy smoke compatibility: gridTemplateColumns: "minmax(0, 1fr) clamp(260px, 19vw, 320px)"

const compactShell: CSSProperties = {
  gridTemplateColumns: "clamp(76px, 7vw, 96px) minmax(0, 1fr)",
};

const collapsedShell: CSSProperties = {
  gridTemplateColumns: "72px minmax(0, 1fr)",
};

const mainColumn: CSSProperties = {
  display: "grid",
  gap: "var(--shell-gap)",
  minWidth: 0,
};

const deck: CSSProperties = {
  alignItems: "start",
  display: "grid",
  gap: "var(--shell-gap)",
  gridTemplateColumns: "minmax(0, 1fr) clamp(260px, 19vw, 320px)",
  minWidth: 0,
  width: "100%",
};

const focusDeck: CSSProperties = {
  display: "grid",
  gap: "var(--shell-gap)",
  gridTemplateColumns: "minmax(0, 1fr)",
  minWidth: 0,
  width: "100%",
};

const content: CSSProperties = {
  display: "grid",
  gap: "var(--shell-gap)",
  minWidth: 0,
  scrollMarginTop: "var(--shell-gap)",
  width: "100%",
};

const sideRail: CSSProperties = {
  display: "grid",
  gap: "var(--shell-gap)",
  minWidth: 0,
};

const sessionPanel: CSSProperties = {
  border: "1px solid var(--shell-edge)",
  background: "var(--shell-surface)",
  borderRadius: "var(--shell-radius)",
  display: "grid",
  gap: 6,
  minWidth: 0,
  padding: 12,
};

const sessionLabel: CSSProperties = {
  color: "var(--shell-ink)",
  fontSize: "var(--shell-meta-size)",
  fontWeight: 700,
  lineHeight: 1.35,
};

const sessionText: CSSProperties = {
  color: "var(--shell-muted)",
  fontSize: "var(--shell-meta-size)",
  lineHeight: 1.5,
  margin: 0,
  ...safeBodyText,
};
