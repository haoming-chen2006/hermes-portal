#!/usr/bin/env node
// One command for local development: rebuild on change + static server + mock portal.
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..');
const run = (args) => spawn(process.execPath, args, { cwd: WEB, stdio: 'inherit' });
const kids = [run(['build.mjs', '--watch']), run(['dev/serve.mjs']), run(['dev/mock-portal.mjs'])];
setTimeout(() => console.log('\nopen http://localhost:5810/gateway/?base=http://127.0.0.1:4811  (password: hermes)\n'), 400);
const stop = () => { kids.forEach((k) => k.kill()); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
