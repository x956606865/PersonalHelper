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
createRoot(document.getElementById('root')!).render(testing ? <CoreDiagnostics /> : dock ? <DockApp /> : <App />);
