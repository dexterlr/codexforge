"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { isNewsBriefId, newsBriefHref, tradingConversationParam, tradingWorkspaceHref, type DailyBrief } from "@/lib/codexforge/trading-research/daily-brief-types";
import chat from "@/lib/codexforge/jarvis-chat/components/JarvisChatPanel.module.css";
import styles from "./TradingMarketScan.module.css";
import text from "./TradingText.module.css";
import { BriefResearch } from "./BriefResearch";

const day = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });
const instant = new Intl.DateTimeFormat("en-GB", {
  day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  timeZone: "Europe/London", timeZoneName: "short",
});
const price = new Intl.NumberFormat("en-GB", { maximumSignificantDigits: 9 });
const signed = new Intl.NumberFormat("en-GB", { maximumSignificantDigits: 4, signDisplay: "exceptZero" });
const headlineStatus = { new: "New to this scan", seen: "Also in yesterday’s brief", unknown: "No comparison for this source" };

function quoteChange(quote: DailyBrief["quotes"][number]) {
  if (quote.changeStatus === "same-observation") return "Same observation as yesterday’s brief.";
  if (quote.changeStatus === "unchanged") return "Unchanged from yesterday’s observation.";
  if (quote.changeStatus === "changed" && quote.change !== null && quote.changePercent !== null) {
    return `${signed.format(quote.change)} ${quote.unit} (${signed.format(quote.changePercent)}%) since yesterday’s observation.`;
  }
  return "No comparable price change available.";
}

function BriefContents({ brief, conversationId }: { brief: DailyBrief; conversationId: string | null }) {
  const previousDay = day.format(new Date(brief.previousDate));
  return <>
    <p className={chat.panelSummary}>Saved <time dateTime={brief.capturedAt}>{instant.format(new Date(brief.capturedAt))}</time>.</p>
    {brief.baselineStatus === "compared" && brief.previousBriefId ? (
      <p>Compared with the last saved brief on the previous London calendar day,{" "}
        <Link className={styles.source} href={newsBriefHref(brief.previousBriefId, conversationId)} prefetch={false}>{previousDay}</Link>.</p>
    ) : (
      <p>{brief.baselineStatus === "first" ? "First saved brief." : "Gap in saved briefs."} There is no brief for {previousDay}, the previous London calendar day. This capture provides a starting point for a later comparison.</p>
    )}
    {brief.issues.length > 0 && <section className={styles.issues}>
      <h4 className={chat.sectionTitle}>Coverage gaps</h4>
      <ul>{brief.issues.map(issue => <li key={issue.feed}>{issue.message}</li>)}</ul>
    </section>}
    <BriefResearch key={brief.id} brief={brief} />
    <section>
      <h4 className={chat.sectionTitle}>Central-bank headlines</h4>
      <p className={chat.fieldHelp}>Up to three recent releases per source. A new item is one that appeared in this scan and was absent from the compared brief.</p>
      {brief.coverage.filter(feed => feed.current === "available" && feed.previous === "missing").map(feed =>
        <p className={chat.fieldHelp} key={feed.source}>{feed.source} was unavailable in yesterday’s brief. Its headlines have no baseline.</p>
      )}
      {brief.headlines.length === 0 ? <p>{brief.coverage.some(feed => feed.current === "available")
        ? "The available feeds returned no eligible releases from the past 30 days."
        : "Neither news feed was available when this brief was saved."}</p> :
        <ul className={styles.headlines}>{brief.headlines.map(item => (
          <li key={item.url}>
            <a className={styles.source} href={item.url} target="_blank" rel="noreferrer">{item.title}</a>
            <p>{item.source} · <time dateTime={item.publishedAt}>{instant.format(new Date(item.publishedAt))}</time> · {headlineStatus[item.comparison]}
              {item.titleTruncated && " · Title shortened. Open the original for the full title."}</p>
          </li>
        ))}</ul>}
    </section>
    {brief.quotes.length > 0 && <section>
      <h4 className={chat.sectionTitle}>Market observations</h4>
      <ul className={styles.quotes}>{brief.quotes.map(quote => (
        <li className={styles.quote} key={quote.symbol}>
          <strong>{quote.label}</strong>
          <p>{price.format(quote.value)} {quote.unit}</p>
          <p>{quoteChange(quote)}</p>
          <p><a className={styles.source} href={quote.sourceUrl} target="_blank" rel="noreferrer">{quote.source}</a> ·{" "}
            <time dateTime={quote.observedAt}>{quote.precision === "day" ? day.format(new Date(quote.observedAt)) : instant.format(new Date(quote.observedAt))}</time>
            {quote.stale && <strong className={styles.stale}> · Stale observation</strong>}</p>
        </li>
      ))}</ul>
    </section>}
  </>;
}

export function SavedNewsBrief({ id, canAddToDraft, onAddToDraft }: {
  id: string; canAddToDraft: boolean; onAddToDraft: (brief: DailyBrief) => void;
}) {
  const conversationId = tradingConversationParam(useSearchParams());
  const [brief, setBrief] = useState<DailyBrief | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        if (!isNewsBriefId(id)) throw new Error("This saved brief link is invalid.");
        const res = await fetch(`/api/codexforge/trading-research/briefs/${id}`, { cache: "no-store", signal: controller.signal });
        if (res.status === 404) throw new Error("This brief could not be found in local storage.");
        if (!res.ok) throw new Error("The saved brief could not be opened. Reload the page to try again.");
        const result = await res.json();
        if (result.brief?.id !== id) throw new Error("The saved brief did not match this link.");
        if (!controller.signal.aborted) setBrief(result.brief);
      } catch (caught) {
        if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "The saved brief could not be opened.");
      }
    }
    void load();
    return () => controller.abort();
  }, [id]);
  return <section id="news-brief" aria-label="Market news brief" className={`${chat.panel} ${text.reading}`} tabIndex={-1}>
    <h3 className={chat.panelTitle}>Market news brief{brief && <> · <time dateTime={brief.date}>{day.format(new Date(brief.date))}</time></>}</h3>
    {error ? <p role="alert" className={chat.errorNotice}>{error}</p>
      : brief ? <BriefContents brief={brief} conversationId={conversationId} /> : <p role="status">Opening the saved brief…</p>}
    {brief && <button type="button" className={chat.secondaryButton} disabled={!canAddToDraft}
      onClick={() => onAddToDraft(brief)}>Add brief to chat draft</button>}
    <Link href={tradingWorkspaceHref(conversationId)} className={styles.source}>Open the trading workspace</Link>
  </section>;
}
