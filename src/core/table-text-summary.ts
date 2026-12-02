export function tableTextSummary(text: string): string {
  return text
    .replace(/^```rei-table\r?\n[0-9a-f-]+\/[0-9a-f-]+\/\d+\r?\n```[ \t]*$/gm, '表格引用')
    .replace(/^\s{0,3}(?:#{1,6}|>|[-+*](?: \[[ xX]\])?|\d+[.)])\s+/gm, '')
    .replace(/!?\[([^\]\n]+)\]\([^\s)]+\)/g, '$1')
    .replace(/(\*\*|__|~~|`)([^\n]+?)\1/g, '$2')
    .replace(/\s+/g, ' ').trim();
}
