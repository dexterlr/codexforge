import "server-only";
import { compile } from "html-to-text";

// This parser works on strings. It never navigates links, executes scripts or loads remote images.
export const plainEmailHtml = compile({
  wordwrap: false,
  limits: { maxDepth: 64, maxInputLength: 2 * 1024 * 1024 },
  selectors: [
    { selector: "a", options: { ignoreHref: true } },
    { selector: "img", format: "skip" },
    { selector: "script", format: "skip" },
    { selector: "style", format: "skip" },
    { selector: "iframe", format: "skip" },
    { selector: "object", format: "skip" },
    { selector: "template", format: "skip" },
    { selector: "[hidden]", format: "skip" },
  ],
});
