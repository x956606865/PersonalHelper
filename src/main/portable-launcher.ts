import path from 'node:path';
import { portableLayout } from './portable-layout';

// This entry point stays in the original Windows ASAR for the lifetime of the portable installation.
const root = path.resolve(__dirname, '../..');
const { active, directory } = portableLayout(root);
require(path.join(active ? path.join(directory, active.slot) : root, 'dist/main/index.cjs'));
