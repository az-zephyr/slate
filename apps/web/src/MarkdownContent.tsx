import { Children, cloneElement, isValidElement, type ReactNode, useMemo } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { MermaidBlock } from './MermaidBlock';

interface MarkdownContentProps {
  content: string;
  compact?: boolean;
  mentionNames?: string[];
  className?: string;
}

interface MdastNode {
  type: string;
  value?: string;
  children?: MdastNode[];
}

/**
 * Convert single line breaks inside Markdown text nodes into hard `<br />`
 * breaks (matching GitHub Issues / Linear / Slack behavior) without affecting
 * fenced code blocks or structural list/table whitespace.
 */
function remarkSoftBreaks() {
  return (tree: MdastNode) => {
    const visit = (node: MdastNode) => {
      if (!node.children) return;
      const nextChildren: MdastNode[] = [];
      for (const child of node.children) {
        if (child.type === 'text' && typeof child.value === 'string' && child.value.includes('\n')) {
          const lines = child.value.split(/\r?\n/);
          lines.forEach((line, idx) => {
            if (line) nextChildren.push({ type: 'text', value: line });
            if (idx < lines.length - 1) nextChildren.push({ type: 'break' });
          });
        } else {
          visit(child);
          nextChildren.push(child);
        }
      }
      node.children = nextChildren;
    };
    visit(tree);
  };
}

const REMARK_PLUGINS = [remarkGfm, remarkSoftBreaks];

function isSafeHref(href: string | undefined): href is string {
  if (!href) return false;
  return /^https?:\/\//i.test(href) || /^mailto:/i.test(href);
}

function buildMentionRegex(mentionNames: string[] | undefined): RegExp | null {
  if (!mentionNames || mentionNames.length === 0) return null;
  const escaped = mentionNames
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (escaped.length === 0) return null;
  return new RegExp(`(@(?:${escaped.join('|')}))`, 'g');
}

function highlightMentionsInNode(node: ReactNode, re: RegExp, validNames: Set<string>): ReactNode {
  if (typeof node === 'string') {
    const parts = node.split(re);
    if (parts.length <= 1) return node;
    let offset = 0;
    return parts.map(part => {
      const key = `${offset}-${part.length}`;
      offset += part.length;
      if (part.startsWith('@') && validNames.has(part.slice(1))) {
        return (
          <span key={key} className="inline-mention">
            {part}
          </span>
        );
      }
      return part;
    });
  }
  if (Array.isArray(node)) {
    return Children.map(node, child => highlightMentionsInNode(child, re, validNames));
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    // Never rewrite inside inline code, pre blocks, or links
    if (node.type === 'code' || node.type === 'pre' || node.type === 'a') {
      return node;
    }
    if (node.props.children === undefined) return node;
    return cloneElement(node, undefined, highlightMentionsInNode(node.props.children, re, validNames));
  }
  return node;
}

function extractMermaidCode(children: ReactNode): string | null {
  const items = Children.toArray(children);
  if (items.length !== 1) return null;
  const only = items[0];
  if (!isValidElement<{ className?: string; children?: ReactNode }>(only)) return null;
  if (only.type !== 'code') return null;
  const className = typeof only.props.className === 'string' ? only.props.className : '';
  if (!/\blanguage-mermaid\b/i.test(className)) return null;
  const raw = Array.isArray(only.props.children)
    ? only.props.children.map(item => (typeof item === 'string' ? item : '')).join('')
    : typeof only.props.children === 'string'
      ? only.props.children
      : '';
  const trimmed = raw.replace(/\n$/, '');
  return trimmed.trim() ? trimmed : null;
}

export function MarkdownContent({ content, compact = false, mentionNames, className }: MarkdownContentProps) {
  const components = useMemo<Components>(() => {
    const mentionRegex = buildMentionRegex(mentionNames);
    const validNames = new Set(mentionNames ?? []);
    const wrapMentions = (children: ReactNode) =>
      mentionRegex ? highlightMentionsInNode(children, mentionRegex, validNames) : children;

    return {
      a: ({ href, children }) => {
        if (!isSafeHref(href)) {
          return <span>{children}</span>;
        }
        return (
          <a href={href} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()}>
            {children}
          </a>
        );
      },
      pre: ({ children }) => {
        const mermaidCode = extractMermaidCode(children);
        if (mermaidCode) {
          return <MermaidBlock code={mermaidCode} />;
        }
        return <pre>{children}</pre>;
      },
      table: ({ children }) => (
        <div className="md-table-wrap">
          <table>{children}</table>
        </div>
      ),
      p: ({ children }) => <p>{wrapMentions(children)}</p>,
      li: ({ children }) => <li>{wrapMentions(children)}</li>,
    };
  }, [mentionNames]);

  return (
    <div className={`md-body${compact ? ' compact' : ''}${className ? ` ${className}` : ''}`}>
      <Markdown remarkPlugins={REMARK_PLUGINS} components={components}>
        {content}
      </Markdown>
    </div>
  );
}
