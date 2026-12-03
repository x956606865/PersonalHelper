import { installIconButtonHints } from './components/icon-button-hints';
import { NavigationContext } from './lib/navigation';
import { api, errorText } from './lib/bridge';
import { useLive } from './lib/live';
import { LoadError, Spinner } from './components/ui';
import './navigation.css';
import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import type { TerminalWorkspace } from '../contracts/terminal-workspace';
import { CoreDiagnostics } from './diagnostics';
import { App } from './app';
import { DockApp } from './dock/dock-app';
import './style.css';
import './app.css';

// Automated desktop smoke runs keep the core diagnostics page; normal launches get the product UI.
const bridge = window.reiPanel;
const testing = bridge.mode === 'tasks' && bridge.testing;
const dock = bridge.mode === 'tasks' && bridge.windowKind === 'dock';
if (!testing) document.body.classList.add('rp-app');
if (dock) document.body.classList.add('rp-dock');
function Desktop() {
  const [workspace, setWorkspace] = useState<TerminalWorkspace | null | undefined>(api.terminal ? undefined : null);
  useEffect(() => { if (api.terminal) void api.terminal.getWorkspace().then(setWorkspace, () => setWorkspace(null)); }, []);
  const prefs = useLive(() => api.navigation.getLayout(), [api.navigation.subscribe], []);
  if (!prefs.data) return prefs.error ? <LoadError message={errorText(prefs.error)} onRetry={prefs.reload} /> : <Spinner />;
  if (workspace === undefined) return <Spinner />;
  return <NavigationContext.Provider value={prefs.data}>{dock ? <DockApp /> : <App initialWorkspace={workspace} />}</NavigationContext.Provider>;
}
installIconButtonHints();
createRoot(document.getElementById('root')!).render(testing ? <CoreDiagnostics /> : <Desktop />);
