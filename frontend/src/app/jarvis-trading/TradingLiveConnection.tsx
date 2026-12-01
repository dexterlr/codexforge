"use client";

import { useEffect, useRef, useState } from "react";
import chat from "@/lib/codexforge/jarvis-chat/components/JarvisChatPanel.module.css";
import styles from "./TradingPracticePanel.module.css";
import text from "./TradingText.module.css";

const endpoint = "/api/codexforge/trading-research/live-account";
const messages = {
  loading: "Checking local setup…",
  unconfigured: "Live credentials needed",
  unverified: "Ready to verify",
  verifying: "Verifying with Trading 212…",
  "verified-gbp": "GBP account verified",
  "verified-non-gbp": "Connected. The account’s primary currency is not GBP.",
  "authentication-failed": "Check the key and secret. Trading 212 could not authenticate this pair.",
  "permission-denied": "Account access needed. Check the live key’s account-data permission and IP restrictions.",
  "rate-limited": "Trading 212 has requested a pause. Wait a moment before verifying again.",
  unavailable: "The live connection could not be checked. Try again.",
} as const;
type Status = keyof typeof messages;

export function TradingLiveConnection() {
  const [status, setStatus] = useState<Status>("loading");
  const pending = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    pending.current = controller;
    async function checkLocalSetup() {
      try {
        const res = await fetch(endpoint, { cache: "no-store", signal: controller.signal });
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (!controller.signal.aborted) setStatus(data.status === "unconfigured" || data.status === "unverified" ? data.status : "unavailable");
      } catch {
        if (!controller.signal.aborted) setStatus("unavailable");
      } finally {
        if (pending.current === controller) pending.current = null;
      }
    }
    void checkLocalSetup();
    return () => pending.current?.abort();
  }, []);

  async function verify() {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setStatus("verifying");
    try {
      const res = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "verify" }),
        cache: "no-store", signal: controller.signal,
      });
      if (!res.ok) throw new Error();
      const data = await res.json();
      const outcome: unknown = data.status;
      if (!controller.signal.aborted) {
        setStatus(typeof outcome === "string" && Object.hasOwn(messages, outcome) &&
          outcome !== "verifying" && outcome !== "loading" && outcome !== "unverified" ? outcome as Status : "unavailable");
      }
    } catch {
      if (!controller.signal.aborted) setStatus("unavailable");
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }

  return (
    <section id="live-account" className={`${chat.panel} ${text.reading}`} aria-labelledby="live-account-title">
      <header className={chat.panelHeader}>
        <div>
          <h2 id="live-account-title" className={chat.panelTitle}>Trading 212 live connection</h2>
          <p className={chat.panelSummary}>Read-only. Verify that Jarvis can read your real account summary and confirm its currency. Orders and transfers are unavailable here.</p>
        </div>
        <button className={chat.secondaryButton} type="button" disabled={status === "loading" || status === "verifying"} onClick={() => void verify()}>
          Verify live account
        </button>
      </header>
      <p className={chat.fieldHelp} role="status">{messages[status]}</p>
      <details className={chat.boundaryStrip} open={status === "unconfigured" || undefined}>
        <summary className={chat.boundarySummary}>Set up a read-only live key</summary>
        <ol className={styles.setup}>
          <li>In your real Trading 212 Invest or Stocks ISA account, open <strong>Menu → Settings → API (Beta) → Generate API key</strong>. Enable only the permission to read account data. <a href="https://helpcentre.trading212.com/hc/en-us/articles/14584770928157-Trading-212-API-key" target="_blank" rel="noreferrer">Trading 212 key guide</a></li>
          <li>On the PC running Jarvis, open PowerShell in the Jarvis frontend folder and run <code>.\scripts\setup-trading212-live.ps1</code>. Enter the API key and secret at the two masked prompts. Windows protects them for your user account.</li>
          <li>Return here and select <strong>Verify live account</strong>. A deposit is unnecessary for this check.</li>
        </ol>
      </details>
    </section>
  );
}
