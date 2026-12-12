#!/usr/bin/env node
import { spawn } from 'child_process';

const noOpen = process.argv.includes('--no-open');
const port = Number(process.env.PORT) || 7878;
const url = `http://localhost:${port}`;

await import('../server.js');

if (!noOpen) {
    const cmd = process.platform === 'darwin' ? 'open'
        : process.platform === 'win32' ? 'cmd'
        : 'xdg-open';
    const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
    setTimeout(() => {
        try {
            const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
            child.unref();
        } catch {}
    }, 800);
}
