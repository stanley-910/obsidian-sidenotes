// Copy a built plugin into a vault's plugin directories.
//
//   node install-vault.mjs                 # default vault, below
//   VAULT=/path/to/other/vault node install-vault.mjs
//
// The repo deliberately does not track main.js (see .gitignore), and the vault
// no longer holds the source, so this is how a build gets installed. Desktop
// and mobile config dirs are both updated when they exist.

import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const DEFAULT_VAULT = join(
	homedir(),
	'Library/Mobile Documents/iCloud~md~obsidian/Documents/花园',
);

const vault = process.env.VAULT ?? DEFAULT_VAULT;
const artifacts = ['main.js', 'manifest.json', 'styles.css'];
const configDirs = ['.obsidian', '.obsidian-mobile'];

if (!existsSync(vault)) {
	console.error(`vault not found: ${vault}`);
	console.error('set VAULT=/path/to/vault to install elsewhere');
	process.exit(1);
}

const missing = artifacts.filter((f) => !existsSync(f));
if (missing.length > 0) {
	console.error(`missing build artifacts: ${missing.join(', ')}`);
	console.error('run `npm run build` first');
	process.exit(1);
}

let installed = 0;
for (const configDir of configDirs) {
	const root = join(vault, configDir);
	if (!existsSync(root)) continue;

	const dest = join(root, 'plugins', 'sidenotes');
	mkdirSync(dest, { recursive: true });
	for (const file of artifacts) {
		copyFileSync(file, join(dest, file));
	}
	console.log(`installed → ${dest}`);
	installed++;
}

if (installed === 0) {
	console.error(`no .obsidian or .obsidian-mobile directory under ${vault}`);
	process.exit(1);
}

console.log('reload Obsidian (or use Hot Reload) to pick up the new build');
