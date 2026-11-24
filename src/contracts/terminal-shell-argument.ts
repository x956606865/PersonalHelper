export function quoteShellArgument(value: string): string {
  // Keep literal control keys (including Return and Escape) out of the terminal input stream.
  const escaped = value.replace(/['\x00-\x1f\x7f]/g, char => char === "'" ? "'\\''"
    : "'$'\\x" + char.charCodeAt(0).toString(16).padStart(2, '0') + "''");
  return "'" + escaped + "'";
}
