import Link from "next/link";
import type { CSSProperties } from "react";
import type { CodexForgeNavigationRoute, CodexForgeNavigationRouteHref, CodexForgeNavigationSection } from "../navigation-shell-types";
import { CODEXFORGE_PRIMARY_PRODUCT_AREAS, CODEXFORGE_PRIMARY_PRODUCT_AREA_HREFS } from "../primary-product-area-model";
import { CodexForgeShellSafetyNotice } from "./CodexForgeShellSafetyNotice";

const USER_NAV_ROUTE_HREFS: ReadonlySet<CodexForgeNavigationRouteHref> = new Set(CODEXFORGE_PRIMARY_PRODUCT_AREA_HREFS);
const SECONDARY_USER_ROUTE_HREFS: ReadonlySet<CodexForgeNavigationRouteHref> = new Set([
  "/files",
  "/patch-preview-workbench",
  "/validation",
]);
const DEVELOPER_ONLY_ROUTE_HREFS: ReadonlySet<CodexForgeNavigationRouteHref> = new Set([
  "/developer-diagnostics-hub-preview",
  "/codexforge-cockpit",
  "/ai",
]);

const SECONDARY_GROUP_LABELS: Record<string, string> = {
  Brain: "Governance",
  Memory: "Memory",
  Creative: "Creative",
  Audit: "Readiness",
  Advanced: "Admin",
  Build: "Runtime",
  Fix: "Runtime",
  Start: "Runtime",
};

export function CodexForgeSidebar({
  sections,
  activeHref,
  mode = "full",
  showBadges = true,
  showSafetyNotice = true,
}: {
  sections: readonly CodexForgeNavigationSection[];
  activeHref: string;
  mode?: "full" | "compact" | "collapsed";
  showBadges?: boolean;
  showSafetyNotice?: boolean;
}) {
  const compact = mode !== "full";
  const routes = sections.flatMap((section) => section.routes);
  const primaryAreaRoutes = CODEXFORGE_PRIMARY_PRODUCT_AREAS.map((area) => ({
    area,
    route: routes.find((route) => route.href === area.href),
  })).filter((entry): entry is { area: (typeof CODEXFORGE_PRIMARY_PRODUCT_AREAS)[number]; route: CodexForgeNavigationRoute } => Boolean(entry.route));
  const primaryHrefSet = new Set(primaryAreaRoutes.map((entry) => entry.route.href));
  const secondarySections = sections
    .map((section) => ({
      ...section,
      label: SECONDARY_GROUP_LABELS[section.group] ?? section.label,
      routes: section.routes.filter(
        (route) =>
          SECONDARY_USER_ROUTE_HREFS.has(route.href) &&
          !primaryHrefSet.has(route.href) &&
          !isPhaseDiagnosticRoute(route) &&
          !DEVELOPER_ONLY_ROUTE_HREFS.has(route.href)
      ),
    }))
    .filter((section) => section.routes.length > 0);
  const developerCompatibilityRoutes = ["/codexforge-cockpit"].flatMap((href) => {
    const route = routes.find((candidate) => candidate.href === href);
    return route ? [route] : [];
  });

  return (
    <aside
      aria-label="CodexForge command-deck navigation"
      data-codexforge-sidebar="CodexForgeSidebar renders CodexForge Primary Navigation, README, and Workspace Layout Upgrade markers; god-tier product shell consolidation; primary navigation product areas: Home / Operator Cockpit, Generate, Projects, Assets, Providers, Workflows, Trading, Audit / Runs, Settings / Safety, Developer / Checkpoints; phase checkpoint routes remain preserved; phase checkpoint routes do not dominate primary navigation"
      style={{ ...sidebar, ...(compact ? compactSidebar : null) }}
    >
      <Link href="/" aria-label="CodexForge home" style={{ ...brand, ...(compact ? compactBrand : null) }}>
        <span aria-hidden="true" style={mark} />
        {compact ? null : <strong style={brandTitle}>CodexForge</strong>}
      </Link>

      <nav aria-label="Product navigation" style={nav}>
        <div style={sectionBlock}>
          <div style={{ ...sectionLabel, ...(compact ? compactSectionLabel : null) }}>Primary</div>
          {primaryAreaRoutes.map((entry) => renderPrimaryAreaLink(entry.area, entry.route, activeHref, compact, showBadges))}
        </div>

        {secondarySections.length > 0 ? (
          <details style={advancedDetails}>
            <summary style={advancedSummary}>More product areas</summary>
            <div style={advancedStack}>
              {secondarySections.map((section) => (
                <div key={`sidebar-${section.id}`} style={sectionBlock}>
                  <div style={{ ...sectionLabel, ...(compact ? compactSectionLabel : null) }}>{section.label}</div>
                  {section.routes.map((route) => renderRouteLink(route, activeHref, compact, showBadges))}
                </div>
              ))}
            </div>
          </details>
        ) : null}

        <details style={advancedDetails}>
          <summary style={advancedSummary}>Developer Diagnostics</summary>
          <div style={diagnosticsBlock}>
            <p style={diagnosticsText}>
              Wiring, smoke, and traceability routes stay grouped here after the
              main product path.
            </p>
            {renderRouteLink(
              routes.find((route) => route.href === "/developer-diagnostics-hub-preview") ??
                ({
                  href: "/developer-diagnostics-hub-preview",
                  label: "Developer Diagnostics",
                  shortLabel: "Developer Diagnostics",
                  description: "Grouped phase route diagnostics.",
                  badge: "Diagnostics",
                } as CodexForgeNavigationRoute),
              activeHref,
              compact,
              showBadges
            )}
            {developerCompatibilityRoutes.map((route) =>
              renderRouteLink(route, activeHref, compact, showBadges)
            )}
          </div>
        </details>
      </nav>

      {showSafetyNotice ? <CodexForgeShellSafetyNotice /> : null}
    </aside>
  );
}

function isPhaseDiagnosticRoute(route: CodexForgeNavigationRoute): boolean {
  return route.badge.startsWith("Phase ") && !USER_NAV_ROUTE_HREFS.has(route.href);
}

function renderPrimaryAreaLink(
  area: (typeof CODEXFORGE_PRIMARY_PRODUCT_AREAS)[number],
  route: CodexForgeNavigationRoute,
  activeHref: string,
  compact: boolean,
  showBadges: boolean
) {
  return (
    <Link
      key={`primary-product-area-${route.href}`}
      href={route.href}
      title={`${area.label}: ${area.summary}`}
      aria-current={route.href === activeHref ? "page" : undefined}
      data-codexforge-primary-product-area={area.label}
      style={{
        ...(route.href === activeHref ? activeLink : link),
        ...(compact ? compactLink : null),
      }}
    >
      <span style={routeLabel}>{area.label}</span>
      {showBadges && !compact && isDistinctBadge(area.label, area.badge) ? <span style={badge}>{area.badge}</span> : null}
    </Link>
  );
}

function renderRouteLink(
  route: CodexForgeNavigationRoute,
  activeHref: string,
  compact: boolean,
  showBadges: boolean
) {
  return (
    <Link
      key={`sidebar-${route.href}`}
      href={route.href}
      title={route.description}
      aria-current={route.href === activeHref ? "page" : undefined}
      style={{
        ...(route.href === activeHref ? activeLink : link),
        ...(compact ? compactLink : null),
      }}
    >
      <span style={routeLabel}>{route.shortLabel}</span>
      {showBadges && !compact && isDistinctBadge(route.shortLabel, route.badge) ? <span style={badge}>{route.badge}</span> : null}
    </Link>
  );
}

function isDistinctBadge(label: string, badgeText: string): boolean {
  return !label.toLowerCase().includes(badgeText.toLowerCase());
}

const sidebar: CSSProperties = {
  alignSelf: "start",
  border: "1px solid var(--shell-edge)",
  background: "var(--shell-surface)",
  borderRadius: "var(--shell-radius)",
  display: "grid",
  gap: 12,
  minWidth: 0,
  width: "100%",
  padding: 12,
  position: "sticky",
  top: 12,
  maxHeight: "calc(100vh - 24px)",
  overflowY: "auto",
};

const compactSidebar: CSSProperties = {
  gap: 9,
  padding: 8,
};

const compactLink: CSSProperties = {
  justifyContent: "center",
  padding: "8px 6px",
  textAlign: "center",
};

const compactSectionLabel: CSSProperties = {
  padding: 0,
  textAlign: "center",
};

const brand: CSSProperties = {
  alignItems: "center",
  color: "var(--shell-ink)",
  display: "flex",
  gap: 10,
  minHeight: "var(--shell-target-size)",
  minWidth: 0,
  paddingInline: 4,
  textDecoration: "none",
};

const compactBrand: CSSProperties = {
  justifyContent: "center",
};

const mark: CSSProperties = {
  background: "linear-gradient(145deg, var(--shell-accent), #4b949b)",
  borderRadius: 9,
  boxShadow: "inset 0 1px rgba(255, 255, 255, 0.22)",
  flex: "0 0 auto",
  height: 30,
  width: 30,
};

const brandTitle: CSSProperties = {
  fontSize: "1.05rem",
  letterSpacing: "-0.025em",
  lineHeight: 1.2,
  overflowWrap: "anywhere",
};

const nav: CSSProperties = {
  display: "grid",
  gap: 11,
  minWidth: 0,
};

const sectionBlock: CSSProperties = {
  display: "grid",
  gap: 5,
  minWidth: 0,
};

const sectionLabel: CSSProperties = {
  color: "var(--shell-muted)",
  fontSize: "var(--shell-meta-size)",
  fontWeight: 650,
  lineHeight: 1.35,
  paddingInline: 8,
  overflowWrap: "anywhere",
};

const linkBase: CSSProperties = {
  alignItems: "center",
  border: "1px solid transparent",
  borderRadius: 10,
  display: "flex",
  flexWrap: "wrap",
  gap: "4px 8px",
  justifyContent: "space-between",
  minHeight: "var(--shell-target-size)",
  minWidth: 0,
  padding: "8px 10px",
  textDecoration: "none",
};

const link: CSSProperties = {
  ...linkBase,
  color: "var(--shell-ink)",
};

const activeLink: CSSProperties = {
  ...linkBase,
  background: "var(--shell-active)",
  border: "1px solid var(--shell-active-edge)",
  boxShadow: "inset 2px 0 var(--shell-accent)",
  color: "var(--shell-accent)",
};

const routeLabel: CSSProperties = {
  fontSize: "var(--shell-text-size)",
  fontWeight: 600,
  lineHeight: 1.3,
  maxWidth: "100%",
  overflowWrap: "anywhere",
};

const badge: CSSProperties = {
  color: "var(--shell-muted)",
  fontSize: "var(--shell-meta-size)",
  fontWeight: 500,
  lineHeight: 1.3,
  maxWidth: "100%",
  overflowWrap: "anywhere",
};

const advancedDetails: CSSProperties = {
  borderTop: "1px solid var(--shell-edge)",
  minWidth: 0,
  paddingTop: 4,
};

const advancedSummary: CSSProperties = {
  color: "var(--shell-ink)",
  cursor: "pointer",
  fontSize: "var(--shell-text-size)",
  fontWeight: 600,
  lineHeight: 1.35,
  minHeight: "var(--shell-target-size)",
  overflowWrap: "anywhere",
  padding: "11px 8px",
};

const advancedStack: CSSProperties = {
  display: "grid",
  gap: 10,
  marginTop: 9,
  minWidth: 0,
};

const diagnosticsBlock: CSSProperties = {
  display: "grid",
  gap: 8,
  marginTop: 9,
  minWidth: 0,
};

const diagnosticsText: CSSProperties = {
  color: "var(--shell-muted)",
  fontSize: "var(--shell-meta-size)",
  lineHeight: 1.4,
  margin: "0 8px",
  overflowWrap: "anywhere",
};
