// Builds backend/data/catalog.json (which athletes, weapons, outfits and titles exist) from the host's OWN copy of the game. Nothing from the game
// is in this repository or in a kit; the installers run this. Reads the game's pak file, changes nothing in it.
// usage: node backend/make-catalog.mjs <TimeWatch-Win64-Shipping.exe or the .pak> [output.json]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** A UE4.24 (version 8) pak: { names, read(name) }. */
export function openPak(file) {
  const fd = fs.openSync(file, 'r'), size = fs.fstatSync(fd).size;
  const at = (off, len) => { const b = Buffer.alloc(len); let n = 0; while (n < len) { const got = fs.readSync(fd, b, n, len - n, off + n); if (!got) throw new Error('the game file ends too early'); n += got; } return b; };
  const foot = at(size - 221, 221);   // guid 16, encrypted 1, magic 4, version 4, index offset 8, index size 8, hash 20, 5 compression names of 32
  if (foot.readUInt32LE(17) !== 0x5a6f12e1 || foot.readUInt32LE(21) !== 8) throw new Error('this is not the game build this works with');
  const idx = at(Number(foot.readBigUInt64LE(25)), Number(foot.readBigUInt64LE(33)));
  let p = 0;
  const u64 = () => { const v = Number(idx.readBigUInt64LE(p)); p += 8; return v; }, u32 = () => { const v = idx.readUInt32LE(p); p += 4; return v; };
  const str = () => { const n = idx.readInt32LE(p); p += 4; const len = n < 0 ? -n * 2 : n, s = idx.toString(n < 0 ? 'utf16le' : 'latin1', p, p + len); p += len; return s.replace(/\0+$/, ''); };
  str();   // mount point
  const files = new Map();
  for (let n = u32(); n > 0; n--) {
    const name = str(), e = { off: u64(), size: u64(), full: u64(), method: u32(), blocks: [] };
    p += 20;
    if (e.method) for (let k = u32(); k > 0; k--) e.blocks.push([u64(), u64()]);
    e.locked = idx[p++] & 1; p += 4;
    files.set(name, e);
  }
  return {
    names: [...files.keys()],
    read(name) {
      const e = files.get(name);
      if (!e || e.locked) return Buffer.alloc(0);
      return e.method ? Buffer.concat(e.blocks.map(([a, b]) => zlib.inflateSync(at(a, b - a)))) : at(e.off + 53, e.full);
    },
    close: () => fs.closeSync(fd),
  };
}

export function makeCatalog(pakFile) {
  const pak = openPak(pakFile);
  try {
    // the game's own item list, in order: each athlete and weapon, then its outfits
    const list = pak.names.find((n) => /\/twstoreglobalsbp\.uexp$/i.test(n));
    if (!list) throw new Error('the item list is not in this game copy');
    const ids = [...new Set((pak.read(list).toString('latin1').match(/timewatch\.items\.[A-Za-z0-9_.]+/gi) || []).map((x) => x.toLowerCase()))];
    const group = (kind, style, type) => ids.filter((i) => i.startsWith(`timewatch.items.${kind}.`)).map((sku) => ({ item: { sku, type }, styles: ids.filter((i) => i.startsWith(`timewatch.items.${style}.${sku.split('.')[3]}.`)).map((s) => ({ sku: s })) }));
    const catalog = {
      characters: group('char', 'style', 'character'), weapons: group('weapon', 'wpnstyle', 'weapon'),
      playertitles: ids.filter((i) => i.startsWith('timewatch.items.playertitle.')).map((sku) => ({ item: { sku, type: 'playertitle' } })),
    };
    // outfits with a picture of their own for the reward track (the others show as white cards)
    const have = new Set([...catalog.characters, ...catalog.weapons].flatMap((c) => c.styles.map((s) => s.sku)));
    const weapon = { GLauncher: 'grenade', GrenadeLauncher: 'grenade', LaserBeam: 'laser', Pistol: 'blaster', SMG: 'smg', Shotgun: 'shotgun', SniperRifle: 'sniper' };
    catalog.rewards = [];
    for (const n of pak.names.sort()) {
      const m = /\/0\d_(\w+)\/dataassets\/Style_([A-Za-z]+)_(?:\w+_)?([A-Za-z0-9]+)\.uasset$/i.exec(n);
      if (!m || !pak.read(n).includes('\0RewardIcon\0')) continue;
      const v = /^(?:St|Style)(\d+)$/i.exec(m[3]), name = v ? `style${Number(v[1])}` : m[3].toLowerCase();
      const sku = weapon[m[2]] ? `timewatch.items.wpnstyle.${weapon[m[2]]}.${m[1].toLowerCase()}.${name}` : `timewatch.items.style.${m[2].toLowerCase()}.${m[1].toLowerCase()}.${name}`;
      if (have.has(sku) && !catalog.rewards.includes(sku)) catalog.rewards.push(sku);
    }
    if (!catalog.characters.length || !catalog.weapons.length) throw new Error('no items found in this game copy');
    return catalog;
  } finally { pak.close(); }
}

export const pakOf = (exe) => /\.pak$/i.test(exe) ? exe : path.join(path.dirname(exe), '..', '..', 'Content', 'Paks', 'TimeWatch-WindowsNoEditor.pak');

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [game, out = path.join(path.dirname(fileURLToPath(import.meta.url)), 'data', 'catalog.json')] = process.argv.slice(2);
  if (!game) { console.error('usage: node make-catalog.mjs <TimeWatch-Win64-Shipping.exe or the .pak> [output.json]'); process.exit(2); }
  try {
    const c = makeCatalog(pakOf(game));
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(c));
    console.log(`Items from your game: ${c.characters.length} athletes, ${c.weapons.length} weapons, ${c.playertitles.length} titles, ${c.rewards.length} rewards`);
  } catch (e) { console.error(`The game's item list could not be read: ${e.message}`); process.exit(1); }
}
