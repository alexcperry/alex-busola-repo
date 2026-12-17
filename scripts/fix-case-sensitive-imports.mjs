/** Linux compatibility for simli-client 3.0.2, whose dist/index.js requires "./Client"
 * while the file is dist/client.js. macOS file systems ignore the case difference; Linux
 * (Docker, servers) does not, so the build fails there. Fixed upstream in simli-client
 * 3.0.3; until the app upgrades, the Docker build runs this to add a "Client" alias.
 * Does nothing where the file name already resolves (macOS) or the package is fixed. */
import { readdirSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'node_modules', 'simli-client', 'dist');
if (!existsSync(dist)) { console.log('simli-client not installed; nothing to do'); process.exit(0); }
const names = new Set(readdirSync(dist));
if (names.has('Client.js') || !names.has('client.js')) { console.log('simli-client: no case fix needed'); process.exit(0); }
writeFileSync(path.join(dist, 'Client.js'), '"use strict";\nmodule.exports = require("./client.js");\n');
if (names.has('client.d.ts')) writeFileSync(path.join(dist, 'Client.d.ts'), 'export * from "./client";\n');
console.log('simli-client: added Client alias for case-sensitive file systems');
