import { configureWindowsUI } from './windows-release';
configureWindowsUI();

// Keep the original storage diagnostic mode separate from the real task database.
if (process.argv.includes('--storage-spike') || process.argv.includes('--spike-smoke')) {
  require('./spike');
} else {
  require('./app');
}
