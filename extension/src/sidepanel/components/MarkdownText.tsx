import { Fragment, type ReactNode } from "react";
import { type InlineToken, type ListItem, parseMarkdown } from "../markdown.ts";

function renderInline(tokens: InlineToken[], prefix: string): ReactNode[] {
  return tokens.map((tok, i) => {
    const key = `${prefix}-${i}`;
    switch (tok.kind) {
      case "text":
        return <Fragment key={key}>{tok.value}</Fragment>;
      case "strong":
        return <strong key={key}>{renderInline(tok.children, key)}</strong>;
      case "em":
        return <em key={key}>{renderInline(tok.children, key)}</em>;
      case "code":
        return <code key={key}>{tok.value}</code>;
      case "link":
        return (
          <a key={key} href={tok.href} target="_blank" rel="noreferrer noopener" title={tok.href}>
            {tok.label}
          </a>
        );
      default:
        return null;
    }
  });
}

function renderListItems(items: ListItem[], prefix: string): ReactNode[] {
  return items.map((item, i) => {
    const key = `${prefix}-${i}`;
    return (
      <li key={key} value={item.marker}>
        {renderInline(item.tokens, key)}
        {item.children.length > 0 && (
          <ul className="sn-md-sublist">{renderListItems(item.children, `${key}-sub`)}</ul>
        )}
      </li>
    );
  });
}

export function MarkdownText({ text }: { text: string }) {
  const blocks = parseMarkdown(text);
  return (
    <div className="sn-md">
      {blocks.map((block, i) => {
        const key = `b-${i}`;
        if (block.kind === "heading") {
          const content = renderInline(block.tokens, key);
          if (block.level <= 2) return <h2 key={key}>{content}</h2>;
          return <h3 key={key}>{content}</h3>;
        }
        if (block.kind === "code") {
          return (
            <pre key={key}>
              <code>{block.value}</code>
            </pre>
          );
        }
        if (block.kind === "list") {
          if (block.ordered) {
            return <ol key={key}>{renderListItems(block.items, key)}</ol>;
          }
          return <ul key={key}>{renderListItems(block.items, key)}</ul>;
        }
        return (
          <p key={key}>
            {block.lines.map((lineTokens, li) => {
              const lineKey = `${key}-l${li}`;
              return (
                <Fragment key={lineKey}>
                  {li > 0 && <br />}
                  {renderInline(lineTokens, lineKey)}
                </Fragment>
              );
            })}
          </p>
        );
      })}
    </div>
  );
}
