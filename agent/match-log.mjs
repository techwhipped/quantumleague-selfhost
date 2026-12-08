// What a match server's own log says about its match.
import fs from 'node:fs';

const L = '/Game/TimeWatch/Levels/';
export const MAPS = Object.fromEntries([
  ['quantum-arena', 'QuantumArena', 'QuantumArena'], ['quantum-arena-night', 'QuantumArenaNight', 'QuantumArenaNight'], ['quantum-arena-night-alt', 'Arena_Night_Alt', 'QuantumArenaNight_Alternative'],
  ['quantum-stadium', 'QuantumStadium', 'QuantumStadium'], ['quantum-stadium-night', 'QuantumStadiumNight', 'QuantumStadiumNight'], ['cargo-ship', 'CargoShip', 'CargoShip'], ['chronos', 'ChronosArena', 'ChronosArena'],
  ['container-yard', 'ContainerYard', 'ContainerYard'], ['museum', 'MuseumArena', 'MuseumArena'], ['museum-day', 'MuseumArena_Day', 'MuseumArena_Day'], ['nordic', 'NordicArena', 'NordicArena'],
  ['overpass', 'Overpass', 'Overpass'], ['overpass-domination', 'Overpass_Domination', 'Overpass_Domination'],
].map(([n, d, m]) => [n, `${L}${d}/${m}.${m}`]));

export const newLog = () => ({ offset: 0, rest: '', loadedAt: 0, joined: new Set(), left: new Set(), started: false, ended: false, crashed: false, controller: '', owner: new Map() });

export function takeLine(l, line) {
  let m;
  if (line.includes('(Engine Initialization) Total time')) l.loadedAt ||= Date.now();
  // A joining player's controller begins, then the server works out that player's team: that ties the two together.
  else if ((m = /FluxPlayerController BeginPlay (\w+),/.exec(line))) l.controller = m[1];
  else if ((m = /Login request: .*[?]Name=([A-Za-z0-9_-]+)/.exec(line))) l.pending = m[1];
  else if ((m = /\[PlayerInfoInit\] .*Player ([A-Za-z0-9_-]+) with userId/.exec(line))) { if (l.controller) l.owner.set(l.controller, m[1]); }
  else if ((m = /Join succeeded: ([A-Za-z0-9_-]+)/.exec(line))) { l.joined.add(m[1]); l.left.delete(m[1]); if (l.controller) l.owner.set(l.controller, m[1]); }
  else if ((m = /Logout for controller (\w+)/.exec(line))) { const name = l.owner.get(m[1]); if (name) l.left.add(name); }
  else if (/Flux capacitor changed state to (START|FORWARD)\b/.test(line)) l.started = true;
  else if (/\*\* EndGame, Reason/.test(line)) l.ended = true;
  else if (/=== Critical error: ===|Fatal error!/.test(line)) l.crashed = true;
}

export function readLines(l, file) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return; }
  try {
    const size = fs.fstatSync(fd).size;
    while (l.offset < size) {
      const buf = Buffer.alloc(Math.min(1 << 20, size - l.offset)), n = fs.readSync(fd, buf, 0, buf.length, l.offset);
      if (!n) break;
      l.offset += n;
      const lines = (l.rest + buf.toString('latin1', 0, n)).split('\n');
      l.rest = lines.pop();
      for (const x of lines) takeLine(l, x);
    }
  } finally { fs.closeSync(fd); }
}
