"use client";

import type { Route } from "next";
import Link from "next/link";
import { useState } from "react";
import {
  JarvisChatPanel,
  type JarvisChatDraftHandoff,
} from "@/lib/codexforge/jarvis-chat/components/JarvisChatPanel";
import { JarvisAdvancedToolsPanel } from "./JarvisAdvancedToolsPanel";
import styles from "./JarvisUnifiedProductShell.module.css";

type JarvisReviewDestination = Readonly<{
  href: Route;
  summary: string;
  title: string;
}>;

const JARVIS_FLOW_LANDMARKS = [
  { href: "#jarvis-task-workspace", label: "Conversation" },
  { href: "#jarvis-result-output", label: "Messages" },
  { href: "#jarvis-current-run", label: "Current turn" },
  { href: "#jarvis-model-data-boundary", label: "Model and data" },
  { href: "#jarvis-activity-audit", label: "Chat audit" },
  { href: "#jarvis-advanced-tools", label: "Advanced tools" },
] as const;

const JARVIS_REVIEW_DESTINATIONS = [
  {
    href: "/jarvis-websites",
    summary: "Plan, preview, and export a static website or browser app.",
    title: "Static Website Creator",
  },
  {
    href: "/files",
    summary: "Browse and read files in the active workspace.",
    title: "Project Files",
  },
  {
    href: "/patch-preview-workbench",
    summary: "See how to prepare and approve proposed changes in Project Files.",
    title: "Patch Review",
  },
  {
    href: "/validation",
    summary: "Review available project checks and approve a validation run.",
    title: "Validation",
  },
  {
    href: "/jarvis-audit",
    summary: "Look up saved runs, approvals, and results.",
    title: "Activity & Audit",
  },
  {
    href: "/jarvis-safety",
    summary: "Check execution controls, approval rules, and data storage.",
    title: "Safety & Settings",
  },
  {
    href: "/video-workflows",
    summary: "Explore video planning workflows and their limits.",
    title: "Video planning",
  },
  {
    href: "/provider-adapters",
    summary: "See provider setup and local execution requirements.",
    title: "Provider details",
  },
] as const satisfies readonly JarvisReviewDestination[];

export function AthenaLiveCommandCenterPanel() {
  const [draftHandoff, setDraftHandoff] = useState<JarvisChatDraftHandoff | null>(null);

  return (
    <div
      className={styles.liveAthenaCommandCenter}
      data-codexforge-jarvis-product-experience="canonical"
    >
      <section
        className={styles.liveAthenaHeader}
        aria-labelledby="jarvis-workspace-title"
        data-codexforge-athena-display-mode="live-product"
      >
        <div className={styles.jarvisWorkspaceHeroLayout}>
          <div className={styles.jarvisWorkspaceHeroCopy}>
            <h1 id="jarvis-workspace-title" className={styles.liveAthenaTitle}>
              Jarvis Chat
            </h1>
            <p className={styles.liveAthenaSummary}>
              Chats stay on this machine. Ask Jarvis here and see what went into each reply.
            </p>
            <nav className={styles.jarvisReviewShortcuts} aria-label="Jarvis review destinations">
              <a
                className={styles.jarvisComposeShortcut}
                href="#jarvis-chat-composer"
                onClick={() => document.getElementById("jarvis-chat-composer")?.focus({ preventScroll: true })}
              >
                Write a message
              </a>
              <a className={styles.jarvisReviewShortcut} href="#jarvis-review-tools">
                Project tools
              </a>
              <Link className={styles.jarvisReviewShortcut} href="/work-assistant" prefetch={false}>
                Work Assistant
              </Link>
              <Link className={styles.jarvisReviewShortcut} href="/jarvis-chatbot/review" prefetch={false}>
                Expert review
              </Link>
            </nav>
          </div>

          <details className={styles.privateAlphaTechnicalDetails}>
            <summary className={styles.privateAlphaDetailsSummary}>
              About local chat
            </summary>
            <div className={styles.privateAlphaDetailsBody}>
              <p className={styles.liveAthenaSupport}>
                Open Model and data to see the local model and output limit for new messages.
                Choose whether to include earlier messages each time you write.
              </p>
              <nav className={styles.jarvisFlowNavigation} aria-label="Jarvis workspace sections">
                <ul className={styles.jarvisFlowList}>
                  {JARVIS_FLOW_LANDMARKS.map((landmark) => (
                    <li key={landmark.href} className={styles.jarvisFlowItem}>
                      <a className={styles.jarvisFlowLink} href={landmark.href}>
                        {landmark.label}
                      </a>
                    </li>
                  ))}
                </ul>
              </nav>
            </div>
          </details>
        </div>
      </section>

      <JarvisChatPanel draftHandoff={draftHandoff} />

      <section
        id="jarvis-review-tools"
        className={styles.jarvisReviewTools}
        aria-labelledby="jarvis-review-tools-title"
        tabIndex={-1}
      >
        <div className={styles.jarvisReviewToolsHeader}>
          <h2 id="jarvis-review-tools-title" className={styles.panelTitle}>Project tools</h2>
          <a className={styles.jarvisReviewShortcut} href="#jarvis-task-workspace">Back to chat</a>
        </div>

        <nav
          className={styles.liveAthenaQuickLinks}
          aria-label="Jarvis project and review tools"
          data-codexforge-athena-quick-links="true"
        >
          {JARVIS_REVIEW_DESTINATIONS.map((destination) => {
            const titleId = `jarvis-tool-title-${destination.href.slice(1)}`;
            const summaryId = `jarvis-tool-summary-${destination.href.slice(1)}`;

            return (
              <Link
                key={destination.href}
                className={styles.liveAthenaQuickLink}
                href={destination.href}
                aria-labelledby={titleId}
                aria-describedby={summaryId}
                prefetch={false}
              >
                <h3 id={titleId} className={styles.liveAthenaQuickLinkTitle}>{destination.title}</h3>
                <p id={summaryId} className={styles.liveAthenaQuickLinkSummary}>{destination.summary}</p>
              </Link>
            );
          })}
        </nav>
      </section>

      <JarvisAdvancedToolsPanel onUsePrompt={setDraftHandoff} />
    </div>
  );
}
