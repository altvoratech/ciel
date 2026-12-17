import { memo } from "react";
import type { ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { CollapsibleCode } from "./primitives.tsx";

// Sem rehype-raw, o react-markdown converte HTML do modelo em texto. Links só
// recebem http, https ou mailto; o resto fica como texto, sem href.
export function safeUrl(url: string): string | null {
  if (!/^(?:https?:\/\/|mailto:)/i.test(url)) return null;
  try { return new URL(url).href; }
  catch { return null; }
}

type HastNode = { type: string; value?: string; tagName?: string; properties?: { className?: unknown }; children?: HastNode[] };
const textOf = (node: HastNode | undefined): string =>
  node?.type === "text" ? node.value ?? "" : (node?.children ?? []).map(textOf).join("");

type Level = "h2" | "h3" | "h4" | "h5" | "h6";
// A página tem um só h1: títulos do modelo começam em h2, sem pular níveis.
const heading = (Tag: Level) => ({ children }: { children?: ReactNode }) => <Tag>{children}</Tag>;

const components: Components = {
  h1: heading("h2"), h2: heading("h3"), h3: heading("h4"), h4: heading("h5"), h5: heading("h6"), h6: heading("h6"),
  a: ({ href, children }) => href
    ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
    : <span>{children}</span>,
  // Imagens externas não são carregadas: o leitor vê o texto alternativo.
  img: ({ alt }) => <span className="text-subtle">[imagem{alt ? `: ${alt}` : ""}]</span>,
  pre: ({ node }) => {
    const code = (node as unknown as HastNode | undefined)?.children?.find(child => child.tagName === "code");
    const classes = code?.properties?.className;
    const language = Array.isArray(classes) ? String(classes.find(c => String(c).startsWith("language-")) ?? "").slice(9) : "";
    return <CollapsibleCode text={textOf(code).replace(/\n$/, "")} language={language} />;
  },
};

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={[remarkGfm]} urlTransform={safeUrl} components={components}>{text}</ReactMarkdown>
    </div>
  );
});
