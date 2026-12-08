// What the game itself asks: login, profile, inventory, store, matchmaking. Reply shapes come from the game's own JSON reader.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { START_LEVEL } from './store.mjs';
import { LEVELS, gameXp, league, leaguePoints } from './matches.mjs';

export function loadCatalog(file) {
  const catalog = JSON.parse(fs.readFileSync(file, 'utf8'));
  // athletes' own outfits with a store picture (the rest show as white cards in the store)
  const shop = catalog.characters.flatMap((c) => c.styles.map((s) => s.sku)).filter((s) => /\.(bjarne|jackie|justin|levka|toure|violet)\.\w+\.style\d+$/.test(s));
  const styles = catalog.characters.flatMap((c) => c.styles.map((s) => s.sku));
  const skus = [...catalog.characters.flatMap((c) => [c.item.sku, ...c.styles.map((s) => s.sku)]), ...catalog.weapons.flatMap((w) => [w.item.sku, ...w.styles.map((s) => s.sku)]),
    ...catalog.playertitles.map((t) => t.item.sku)];
  // the reward track: one thing per tier that has a reward picture in the game (anything else is a white card), never the same athlete or weapon twice in a row
  const { rewards = styles } = catalog, byOwner = new Map(), track = [];
  for (const s of rewards) { const k = s.split('.').slice(2, 4).join('.'); byOwner.set(k, [...(byOwner.get(k) || []), s]); }
  for (let i = 0; track.length < Math.min(35, rewards.length); i++) for (const l of byOwner.values()) if (l[i]) track.push(l[i]);
  delete catalog.rewards;
  // the game's title list is one store item whose "styles" are the titles
  catalog.playertitles = [{ item: { sku: 'timewatch.items.playertitle', type: 'playertitle' }, styles: catalog.playertitles.map((t) => ({ sku: t.item.sku })) }];
  const tiers = track.slice(0, 35).map((value, i) => ({ pointsRequired: (i + 1) * 100, rewards: [{ type: 'item', value }] }));
  return { catalog, shop, skus, tiers };
}

// Every mode needs its maps: an empty list crashes the game's Custom Match screen.
const MAP_ROTATION = Object.fromEntries(['Casual_1v1', 'Casual_2v2', 'Ranked_1v1', 'Ranked_2v2', 'NewcomerMatch', 'CustomMatch']
  .map((m) => ['ETWMatchType::' + m, LEVELS.map((levelId) => ({ levelId, weight: 1 }))]));

export function createGame(store, matches, cat) {
  const ticketOf = new Map(); // userId -> the accountticket its game has

  const competes = (p) => !!(p.stats.rankedSingleWins || p.stats.rankedSingleLosses || p.stats.rankedDoublesWins || p.stats.rankedDoublesLosses);
  // the Ranked Overview: everyone in this player's league
  const leagueRow = (p, i, self) => ({ userId: p.userId, userName: p.userName, position: i + 1, positionDelta: 0, score: leaguePoints(p.stats.rankedElo), level: league(p.stats.rankedElo), self });
  function leagueTable(me) {
    if (!me || !competes(me)) return [];
    const all = Object.values(store.players).filter((p) => !p.banned && competes(p) && league(p.stats.rankedElo) === league(me.stats.rankedElo)).sort((a, b) => b.stats.rankedElo - a.stats.rankedElo);
    return all.map((p, i) => leagueRow(p, i, p === me)).filter((r, i) => i < 50 || r.self);
  }

  function playerData(p) {
    // level, coins, points and the pass are read from inside stats, not from beside it
    const stats = { ...p.stats, xp: gameXp(p.xp), level: p.level, coins: p.coins, battlePoints: p.battlePoints, timedRewards: { claimedRewardIndex: -1 }, battlePass: { rewardTrackID: 'season1', isPremium: true }, claimedOnboardingRewards: [] };
    if (!ticketOf.has(p.userId)) ticketOf.set(p.userId, crypto.randomBytes(16).toString('hex'));
    return {
      success: true, accountticket: ticketOf.get(p.userId), userId: p.userId,
      profile: { userId: p.userId, userName: p.userName, xp: gameXp(p.xp), level: p.level, coins: p.coins, stats },
      wallet: { coins: p.coins, battlePoints: p.battlePoints }, stats, ...(competes(p) ? { level: league(p.stats.rankedElo) } : {}),   // this "level" is the league
      activeBoost: { condition: '', rewards: [] },
      activeRewardTrack: { rewardTrackID: 'season1', remainingMinutes: 999999, pointsPerPlay: 10, bonusPointsPerWin: 10, season: 1, tiers: cat.tiers },
      onboardingRewards: [], registry: p.registry,
    };
  }
  const serverAccount = { userId: '00000000-0000-0000-0000-000000000000', userName: 'Server', xp: 0, level: START_LEVEL, coins: 0, battlePoints: 0, stats: {}, registry: {} };
  const who = (c) => c.player || (c.server ? serverAccount : null);
  const login = (b, c) => {
    // Any "exitmsg" (even empty) makes the game refuse the login.
    if (!who(c)) return { success: false, exitmsg: 'Please start the game from the launcher again.' };
    if (c.player) { matches.cancelSearches(c.player.userId); store.log(`${c.player.userName} is in the game`); } // an earlier search's game is gone
    return { ...playerData(who(c)), isf2pactive: true, accessstatus: 1, oldaccessstatus: 1, hasnewaccessstatus: false };
  };
  const isCustom = (b) => { try { const d = typeof b.matchData === 'string' ? JSON.parse(b.matchData) : b.matchData; return !!d && (!d.matchType || d.matchType === 'CustomMatch') && !!d.levelName; } catch { return false; } };
  const buy = (b, c) => ({ success: !!c.player, sku: b.sku, balance: c.player?.coins || 0 });

  const routes = {
    'server-gameconfig': () => ({ success: true, maprotation: MAP_ROTATION }),
    'login-userpass': login, 'login-steam': login,
    'player-profile': (b, c) => (who(c) ? playerData(who(c)) : { success: false }),
    // the game asks again without end unless userItems and storeItems are both there; everyone owns everything
    'player-inventory': (b, c) => (who(c) ? { success: true, userItems: cat.skus.map((sku) => ({ sku })), storeItems: cat.catalog } : { success: false }),
    'matchmaking-start': (b, c) => (c.player ? { success: true, TicketId: matches.startSearch(c.player, b.ruleName) } : { success: false }),
    'matchmaking-poll': (b, c) => matches.pollSearch(b.ticketid || b.TicketId, c.player, c),
    'matchmaking-stop': (b, c) => { matches.stopSearch(b.ticketid || b.TicketId, c.player); return { success: true }; },
    // a custom match, or a party searching duos (a rule and no map)
    'lobby-steam': (b, c) => {
      if (!c.player) return { success: false };
      store.log(`${c.player.userName} lobby: ${JSON.stringify({ ...b, accountticket: undefined }).slice(0, 1500)}`);
      const t = isCustom(b) ? matches.startCustom(c.player, b) : matches.startSearch(c.player, b.ruleName || b.queuename);
      return t ? { success: true, matchingticket: t } : { success: false };
    },
    'gamesession-poll': (b, c) => matches.pollCustom(c.player, b.ticketid, c),
    'gamesession-stop': (b, c) => { matches.stopCustom(c.player, b.ticketid); return { success: true }; },
    'server-matchresult': (b, c) => (c.server ? matches.result(c.server, b) : { success: false }),
    'dailystore-list': () => {
      const day = Math.floor(Date.now() / 86400000), left = Math.ceil((day + 1) * 86400 - Date.now() / 1000), pick = (n) => ({ sku: cat.shop[(day * 13 + n * 31) % cat.shop.length], price: 500 });
      return { success: true, expire: { featured: left, general: left }, quarkstore: { show: false }, slots: { general1: pick(1), general2: pick(2), general3: pick(3), general4: pick(4), featured1: pick(5), featured2: pick(6) } };
    },
    'tournament-getleaderboard': (b, c) => ({ success: !!c.player, level: c.player ? league(c.player.stats.rankedElo) : 0, table: leagueTable(c.player) }),
    'tournament-getscore': (b, c) => { const me = leagueTable(c.player).find((r) => r.self); return me ? { success: true, ...me } : { success: false }; },
    'player-news': () => ({ success: true, news: [] }),
    'steammicrotxn-store': () => ({ success: true, items: [] }),
    'player-buyitem': buy, 'dailystore-buy': buy,
    'registry-set': (b, c) => {
      const put = b.registry || b.put;
      if (!c.player || !put || typeof put !== 'object') return { success: !!c.player };
      const next = { ...c.player.registry, ...put };
      if (JSON.stringify(next).length < 65536) { c.player.registry = next; store.savePlayers(); }
      return { success: true };
    },
    'global-topleaderboard': (b, c) => {
      const all = leaderboard(/rank/i.test(b.matchType || 'ranked') ? 'ranked' : 'casual', /doub/i.test(b.teamType || '') ? 'Doubles' : 'Single');
      return { success: true, boardEntries: all.slice(0, 99), ownEntry: all.find((x) => x.userId === c.player?.userId) || {} };
    },
  };
  function leaderboard(kind, size) {
    return Object.values(store.players).filter((p) => !p.banned).sort((a, b) => b.stats[kind + 'Elo'] - a.stats[kind + 'Elo'])
      .map((p, i) => ({ userId: p.userId, userName: p.userName, position: i + 1, rank: i, score: p.stats[kind + 'Elo'], elo: p.stats[kind + 'Elo'], wins: p.stats[`${kind}${size}Wins`] || 0, losses: p.stats[`${kind}${size}Losses`] || 0 }));
  }
  // anything else the game asks is fine with { success: true }
  /** A character and style this catalog has (the style falls back to the character's first one); null otherwise. */
  function look(character, style) {
    const c = cat.catalog.characters.find((x) => x.item.sku === character);
    if (!c) return null;
    return { character, style: c.styles.some((x) => x.sku === style) ? style : c.styles[0]?.sku || '' };
  }
  return { leaderboard, look, handle: (name, body, ctx) => (Object.hasOwn(routes, name) ? routes[name](body, ctx) : { success: true }) };
}
