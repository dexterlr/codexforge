import Link from "next/link";
import type { CSSProperties } from "react";
import type { CodexForgeNavigationRoute } from "../navigation-shell-types";
import { CODEXFORGE_PRIMARY_PRODUCT_AREAS } from "../primary-product-area-model";

export function CodexForgeShellMobileNav({
  routes,
  activeHref,
}: {
  routes: readonly CodexForgeNavigationRoute[];
  activeHref: string;
}) {
  const primaryRoutes = CODEXFORGE_PRIMARY_PRODUCT_AREAS.flatMap((area) => {
    const route = routes.find((candidate) => candidate.href === area.href);
    return route ? [{ area, route }] : [];
  });

  return (
    <>
      <style>{`
        @media (min-width: 860px) {
          [data-codexforge-shell-mobile-nav] {
            display: none !important;
          }
        }
        @media (max-width: 520px) {
          [data-codexforge-mobile-nav-links] {
            display: grid !important;
            grid-template-columns: minmax(0, 1fr) !important;
          }
        }
      `}</style>
      <details
        data-codexforge-shell-mobile-nav="CodexForgeShellMobileNav renders responsive command-deck navigation only on compact screens; desktop shell avoids duplicate top Routes clutter"
        style={details}
      >
        <summary style={summary}>Product navigation</summary>
        <nav aria-label="CodexForge mobile navigation" data-codexforge-mobile-nav-links="all canonical normal routes" style={nav}>
          {primaryRoutes.map(({ area, route }) => (
            <Link
              key={`mobile-${route.href}`}
              href={route.href}
              aria-current={route.href === activeHref ? "page" : undefined}
              style={route.href === activeHref ? activeLink : link}
            >
              {area.label}
            </Link>
          ))}
          <details style={developerDetails} open={activeHref === "/developer-diagnostics-hub-preview" ? true : undefined}>
            <summary style={developerSummary}>Developer Diagnostics</summary>
            <Link
              href="/developer-diagnostics-hub-preview"
              aria-current={activeHref === "/developer-diagnostics-hub-preview" ? "page" : undefined}
              style={activeHref === "/developer-diagnostics-hub-preview" ? activeLink : link}
            >
              Open diagnostics
            </Link>
          </details>
        </nav>
      </details>
    </>
  );
}

const details: CSSProperties = {
  border: "1px solid var(--shell-edge)",
  background: "var(--shell-surface)",
  borderRadius: "var(--shell-radius)",
  color: "var(--shell-ink)",
  minWidth: 0,
};

const summary: CSSProperties = {
  cursor: "pointer",
  fontSize: "var(--shell-text-size)",
  fontWeight: 650,
  lineHeight: 1.4,
  minHeight: "var(--shell-target-size)",
  overflowWrap: "anywhere",
  padding: "11px 13px",
};

const nav: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
  gap: 6,
  margin: "0 8px 8px",
  minWidth: 0,
};

const linkBase: CSSProperties = {
  alignItems: "center",
  borderRadius: 10,
  display: "flex",
  fontSize: "var(--shell-text-size)",
  fontWeight: 600,
  lineHeight: 1.35,
  maxWidth: "100%",
  minHeight: "var(--shell-target-size)",
  minWidth: 0,
  overflowWrap: "anywhere",
  padding: "8px 11px",
  textDecoration: "none",
};

const link: CSSProperties = {
  ...linkBase,
  background: "var(--shell-surface-raised)",
  border: "1px solid var(--shell-edge)",
  color: "var(--shell-ink)",
};

const activeLink: CSSProperties = {
  ...linkBase,
  background: "var(--shell-active)",
  border: "1px solid var(--shell-active-edge)",
  boxShadow: "inset 2px 0 var(--shell-accent)",
  color: "var(--shell-accent)",
};

const developerDetails: CSSProperties = {
  borderTop: "1px solid var(--shell-edge)",
  gridColumn: "1 / -1",
  paddingTop: 2,
};

const developerSummary: CSSProperties = {
  ...summary,
  color: "var(--shell-muted)",
  paddingInline: 11,
};
