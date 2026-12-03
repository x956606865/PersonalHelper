import { useState } from 'react';
import { GitDiffView, type DiffLayoutMode } from '../pages/git-diff-view';

export function VersionDiff({ before, after, filename }: { before: string; after: string; filename: string }) {
  const [mode, setMode] = useState<DiffLayoutMode>('inline');
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  return <GitDiffView readOnly diff={{ kind: 'text', oldPath: filename, newPath: filename, oldText: before, newText: after,
    status: 'M', modeChanged: false, oldMode: null, newMode: null }} mode={mode} onModeChange={setMode}
    ignoreWhitespace={ignoreWhitespace} onIgnoreWhitespaceChange={setIgnoreWhitespace} identicalTextHint="两个版本的内容相同。" />;
}
