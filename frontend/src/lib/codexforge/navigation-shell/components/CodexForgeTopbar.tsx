import type { CSSProperties, ReactNode } from "react";
import type { CodexForgeRouteState } from "../navigation-shell-types";
import { CodexForgeRouteSwitcher } from "./CodexForgeRouteSwitcher";
import { CodexForgeShellBreadcrumbs } from "./CodexForgeShellBreadcrumbs";
import type { CodexForgeNavigationRoute } from "../navigation-shell-types";
import { CODEXFORGE_PRIMARY_PRODUCT_AREAS } from "../primary-product-area-model";

export function CodexForgeTopbar({
  routeState,
  routes,
  showRouteTray = false,
  routeTrayDefaultOpen = false,
  showHeroRouteChips = false,
  routeContextAvailable = true,
  commandPalette,
}: {
  routeState: CodexForgeRouteState;
  routes: readonly CodexForgeNavigationRoute[];
  showRouteTray?: boolean;
  routeTrayDefaultOpen?: boolean;
  showHeroRouteChips?: boolean;
  routeContextAvailable?: boolean;
  commandPalette?: ReactNode;
}) {
  const normalProductArea = CODEXFORGE_PRIMARY_PRODUCT_AREAS.find(
    (area) => area.href === routeState.activeRoute.href
  );
  const readinessLabel = !routeContextAvailable
    ? "Route unavailable"
    : normalProductArea
    ? normalCapabilityLabel(normalProductArea.capabilityState)
    : routeState.activeRoute.readiness;
  const subtitleText = routeContextAvailable
    ? normalProductArea?.summary ?? routeState.activeRoute.description
    : "This address is not a current CodexForge product route. Continue from Home or Jarvis.";

  return (
    <header data-codexforge-topbar="CodexForgeTopbar renders route switcher safety posture active route collapsed by default" style={topbar}>
      <style>{`
        @media (max-width: 620px) {
          [data-codexforge-topbar] {
            grid-template-columns: minmax(0, 1fr) !important;
          }
          [data-codexforge-topbar-actions] {
            justify-items: stretch !important;
            width: 100% !important;
          }
        }
      `}</style>
      <div style={copy}>
        <CodexForgeShellBreadcrumbs
          breadcrumbs={routeContextAvailable ? routeState.breadcrumbs : [{ label: "CodexForge", href: "/" }]}
        />
        <div style={titleRow}>
          <p style={title}>{routeState.workspaceLabel}</p>
          <span style={pill}>{readinessLabel}</span>
        </div>
        <p style={subtitle}>{subtitleText}</p>
        {showHeroRouteChips ? (
          <div style={demotedChipsNotice}>
            Route chips are available from the Command Palette or optional Routes disclosure.
          </div>
        ) : null}
      </div>
      <div data-codexforge-topbar-actions="true" style={actions}>
        {commandPalette}
        {showRouteTray ? (
          <details open={routeTrayDefaultOpen} style={routeDetails}>
            <summary style={routeSummary}>Routes</summary>
            <CodexForgeRouteSwitcher routes={routes} activeHref={routeContextAvailable ? routeState.activeRoute.href : ""} />
          </details>
        ) : null}
      </div>
    </header>
  );
}

function normalCapabilityLabel(state: (typeof CODEXFORGE_PRIMARY_PRODUCT_AREAS)[number]["capabilityState"]): string {
  if (state === "working") return "Available";
  if (state === "partial") return "Available with limits";
  if (state === "review-only") return "Review only";
  return "Research only";
}

const safeText: CSSProperties = {
  minWidth: 0,
  overflowWrap: "anywhere",
};

const topbar: CSSProperties = {
  alignItems: "start",
  border: "1px solid var(--shell-edge)",
  background: "var(--shell-surface)",
  borderRadius: "var(--shell-radius)",
  display: "grid",
  gap: 12,
  gridTemplateColumns: "minmax(0, 1fr) max-content",
  minWidth: 0,
  padding: "clamp(12px, 2vw, 16px)",
};

const copy: CSSProperties = {
  display: "grid",
  gap: 7,
  minWidth: 0,
};

const titleRow: CSSProperties = {
  alignItems: "center",
  display: "flex",
  flexWrap: "wrap",
  gap: 8,
  minWidth: 0,
};

const title: CSSProperties = {
  color: "var(--shell-ink)",
  fontSize: "clamp(1.25rem, 2vw, 1.55rem)",
  fontWeight: 650,
  letterSpacing: "-0.03em",
  lineHeight: 1.16,
  margin: 0,
  ...safeText,
};

const subtitle: CSSProperties = {
  color: "var(--shell-muted)",
  fontSize: "var(--shell-text-size)",
  lineHeight: 1.5,
  margin: 0,
  maxWidth: "70ch",
  ...safeText,
};

const pill: CSSProperties = {
  border: "1px solid var(--shell-active-edge)",
  background: "var(--shell-active)",
  borderRadius: 999,
  color: "var(--shell-accent)",
  fontSize: "var(--shell-meta-size)",
  fontWeight: 600,
  lineHeight: 1.3,
  padding: "4px 9px",
  ...safeText,
};

const actions: CSSProperties = {
  alignItems: "end",
  display: "grid",
  gap: 8,
  justifyItems: "end",
  minWidth: 0,
};

const routeDetails: CSSProperties = {
  border: "1px solid var(--shell-edge)",
  background: "var(--shell-surface-raised)",
  borderRadius: "var(--shell-radius)",
  color: "var(--shell-ink)",
  width: 220,
  maxWidth: "100%",
};

const routeSummary: CSSProperties = {
  cursor: "pointer",
  fontSize: "var(--shell-text-size)",
  fontWeight: 600,
  lineHeight: 1.4,
  minHeight: "var(--shell-target-size)",
  padding: "11px 12px",
};

const demotedChipsNotice: CSSProperties = {
  color: "var(--shell-muted)",
  fontSize: "var(--shell-meta-size)",
  lineHeight: 1.4,
  ...safeText,
};
