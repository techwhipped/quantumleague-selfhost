// Enrolls the server machine on this PC with the backend on this PC (the installers run it): the machine gets its own credential, written
// straight into agent/data/agent.json, so no key or code has to travel anywhere.   node backend/enroll.mjs
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { hashToken } from './src/store.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const data = process.env.QL_DATA || path.join(here, 'data');
const agentFile = process.env.QL_AGENT_FILE || path.join(here, '..', 'agent', 'data', 'agent.json');
const machinesFile = path.join(data, 'machines.json');
const write = (f, x) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(x, null, 1), { mode: 0o600 }); fs.renameSync(f + '.tmp', f); };

let agent = {};
try { agent = JSON.parse(fs.readFileSync(agentFile, 'utf8').replace(/^﻿/, '')); } catch { /* a new machine */ }
if (!/^[A-Za-z0-9_-]{1,64}$/.test(agent.id || '')) agent.id = crypto.randomUUID();
let machines = {};
try { machines = JSON.parse(fs.readFileSync(machinesFile, 'utf8')); } catch { /* none yet */ }

const token = crypto.randomBytes(32).toString('base64url');
machines[agent.id] = { name: String(agent.name || 'This PC').slice(0, 40), tokenHash: hashToken(token), created: Date.now(), by: 'installer on this PC', usedToken: 0 };
write(machinesFile, machines);
Object.assign(agent, { token, key: '', code: '' });
write(agentFile, agent);
console.log(`Server machine ${agent.id} enrolled on this PC.`);
