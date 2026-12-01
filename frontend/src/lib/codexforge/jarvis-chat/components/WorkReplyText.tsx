import type { CSSProperties } from "react";
import styles from "./JarvisWorkConversation.module.css";

const fencedCode = /(```[\s\S]*?(?:```|$))/g;
const inlineMarkup = /(`[^`\n]+`|\*\*[^*\n]+\*\*)/g;
const listLine = /^([ \t]*)([-+*•]|\d{1,5}[.)])[ \t]+(\S.*)$/u;

function inlineText(part: string) {
  return part.startsWith("`") ? part.slice(1, -1) : part.slice(2, -2);
}

export function plainWorkText(text: string) {
  return text.split(fencedCode).map((block, index) =>
    index % 2 ? block : block.replace(inlineMarkup, inlineText)
  ).join("");
}

function inlineContent(text: string) {
  return text.split(inlineMarkup).map((part, index) => {
    if (index % 2 === 0) return part;
    return part.startsWith("`")
      ? <code key={index}>{inlineText(part)}</code>
      : <strong key={index}>{inlineText(part)}</strong>;
  });
}

export function WorkReplyText({ text }: { text: string }) {
  return (
    <p>
      {text.split(fencedCode).map((block, index) => {
        if (index % 2) return block;
        return block.split(/(\r?\n)/u).map((line, lineIndex) => {
          const item = listLine.exec(line);
          if (!item) return inlineContent(line);
          const indent = item[1].replace(/\t/gu, "    ").length;
          return <span key={lineIndex} className={styles.replyItem}
            style={{ "--item-indent": `${indent}ch`, "--marker-width": `${item[2].length + .6}ch` } as CSSProperties}>
            <span className={styles.replyMarker}>{item[2]} </span><span>{inlineContent(item[3])}</span>
          </span>;
        });
      })}
    </p>
  );
}
