import type { Metadata } from "next";
import { ExpertReview } from "./ExpertReview";

export const metadata: Metadata = {
  title: "Expert review",
  description: "Preview a compact question and evidence before asking a connected ChatGPT account for a review.",
};

export default async function JarvisChatbotReviewPage({
  searchParams,
}: {
  searchParams: Promise<{ chatgpt?: string | string[] }>;
}) {
  const { chatgpt } = await searchParams;
  const signInOutcome = chatgpt === "connected" || chatgpt === "cancelled" || chatgpt === "failed" ? chatgpt : null;
  return <ExpertReview signInOutcome={signInOutcome} />;
}
