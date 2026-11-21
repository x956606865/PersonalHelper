import { NavigationContext } from './lib/navigation';
import { api, errorText } from './lib/bridge';
import { useLive } from './lib/live';
import { LoadError, Spinner } from './components/ui';
import './navigation.css';
import { createRoot } from 'react-dom/client';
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
  const prefs = useLive(() => api.navigation.get(), [api.navigation.subscribe], []);
  if (!prefs.data) return prefs.error ? <LoadError message={errorText(prefs.error)} onRetry={prefs.reload} /> : <Spinner />;
  return <NavigationContext.Provider value={prefs.data}>{dock ? <DockApp /> : <App />}</NavigationContext.Provider>;
}
createRoot(document.getElementById('root')!).render(testing ? <CoreDiagnostics /> : <Desktop />);
