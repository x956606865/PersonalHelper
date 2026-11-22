import { fromMarkdown } from 'mdast-util-from-markdown';
import type { Nodes } from 'mdast';
import { forEachChild, parse, type SyntaxNode } from 'unbash';

export function isShellLanguage(language: string) {
  return /^(zsh|bash|sh|shell)$/i.test(language);
}

// Keep original spelling, quoting and continuations. A pipeline or compound statement is one choice.
function splitStatements(source: string): string[] {
  const script = parse(source);
  // Some zsh-only forms (such as glob qualifiers) are outside the Bash grammar.
  if (script.errors?.length) return /[\n;&]/.test(source) ? [] : [source];
  const commands: string[] = [];
  for (const [i, statement] of script.commands.entries()) {
    let end = statement.end;
    // Heredoc bodies follow their redirection, outside the statement's ordinary source range.
    function includeHereDocs(node: SyntaxNode) {
      if (node.type === 'HereDoc') {
        end = Math.max(end, node.closing?.end ?? source.length);
      } else {
        forEachChild(node, includeHereDocs);
      }
    }
    if (source.includes('<<')) includeHereDocs(statement);
    if (end > (script.commands[i + 1]?.pos ?? source.length)) return [];
    commands.push(source.slice(statement.pos, end));
  }
  return commands;
}

export function commandBlocks(answer: string) {
  const blocks = new Map<string, string[]>();
  function visit(node: Nodes) {
    if (node.type === 'code' && isShellLanguage(node.lang ?? '') && node.position) {
      const raw = answer.slice(node.position.start.offset, node.position.end.offset);
      const opening = /^(`{3,}|~{3,})/.exec(raw)?.[1];
      // Markdown also accepts an unclosed fence at EOF. Only offer finished snippets.
      const closing = /^[\s>]*(`{3,}|~{3,})[ \t]*$/.exec(raw.slice(raw.lastIndexOf('\n') + 1))?.[1];
      if (opening && closing?.startsWith(opening) && node.value.trim()) {
        const commands = splitStatements(node.value);
        if (commands.length) blocks.set(node.value, commands);
      }
    } else if ('children' in node) {
      node.children.forEach(visit);
    }
  }
  visit(fromMarkdown(answer));
  return blocks;
}
