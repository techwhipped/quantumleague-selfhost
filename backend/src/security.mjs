// Who is asking, over what, and what they may do: client addresses behind trusted proxies, https detection, the plain-HTTP policy, address lists.
import crypto from 'node:crypto';
import net from 'node:net';

const bare = (ip) => String(ip || '').replace(/^::ffff:/i, '').replace(/^\[|\]$/g, '').trim();

/** IPv4 as a number, or null. */
function v4(ip) {
  if (!net.isIPv4(ip)) return null;
  return ip.split('.').reduce((n, x) => n * 256 + Number(x), 0);
}

/** "10.0.0.0/8", "192.168.1.5", "::1", "fd00::/8": does the address fall in it? IPv6 ranges compare whole 16-bit groups. */
export function inRange(ip, range) {
  ip = bare(ip);
  const [base, bitsText] = String(range).trim().split('/');
  if (net.isIPv4(ip) && net.isIPv4(base)) {
    const bits = bitsText === undefined ? 32 : Number(bitsText);
    if (!(bits >= 0 && bits <= 32)) return false;
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return ((v4(ip) & mask) >>> 0) === ((v4(base) & mask) >>> 0);
  }
  if (net.isIPv6(ip) && net.isIPv6(base)) {
    const groups = (x) => {
      const [head, tail = ''] = x.toLowerCase().split('::');
      const h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
      if (!x.includes('::')) return h.map((g) => parseInt(g, 16));
      return [...h, ...Array(8 - h.length - t.length).fill('0'), ...t].map((g) => parseInt(g, 16));
    };
    const a = groups(ip), b = groups(base), bits = bitsText === undefined ? 128 : Number(bitsText);
    if (!(bits >= 0 && bits <= 128)) return false;
    for (let i = 0; i < 8 && i * 16 < bits; i++) {
      const take = Math.min(16, bits - i * 16), mask = (0xffff << (16 - take)) & 0xffff;
      if ((a[i] & mask) !== (b[i] & mask)) return false;
    }
    return true;
  }
  return false;
}
export const inAny = (ip, ranges) => (Array.isArray(ranges) ? ranges : []).some((r) => inRange(ip, r));

export const isLoopback = (ip) => inAny(ip, ['127.0.0.0/8', '::1']);
/** Home and VPN networks: private IPv4, carrier-grade NAT (Tailscale), IPv6 unique-local and link-local. Not the internet. */
export const PRIVATE = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', '169.254.0.0/16', 'fc00::/7', 'fe80::/10'];
export const isPrivate = (ip) => isLoopback(ip) || inAny(ip, PRIVATE);

/**
 * The real client address and whether the connection was https.
 * Forwarded headers count only when the direct peer is a configured trusted proxy (config.trustedProxies). The address is the right-most
 * X-Forwarded-For entry that is not itself a trusted proxy, so a client cannot choose its own address by adding entries.
 */
export function clientOf(req, config) {
  const peer = bare(req.socket.remoteAddress);
  const proxies = trustedProxies(config);
  let remote = peer, secure = !!req.socket.encrypted, viaProxy = false;
  if (proxies.length && inAny(peer, proxies)) {
    const chain = String(req.headers['x-forwarded-for'] || '').split(',').map(bare).filter((x) => net.isIP(x));
    if (chain.length) {
      viaProxy = true;
      remote = peer;
      for (let i = chain.length - 1; i >= 0; i--) { remote = chain[i]; if (!inAny(chain[i], proxies)) break; }
    }
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    if (proto === 'https') secure = true;
    else if (proto === 'http') secure = false;
  }
  return { remote, peer, secure, viaProxy };
}

/** config.trustedProxies, or the old switch trustProxy (= a proxy on this PC). */
export function trustedProxies(config) {
  if (Array.isArray(config.trustedProxies)) return config.trustedProxies.filter((x) => typeof x === 'string');
  return config.trustProxy ? ['127.0.0.1', '::1'] : [];
}

/**
 * Plain HTTP from another PC is allowed only as config.remoteHttp says:
 *   "allow"   (older installs, until the host sets up https: see SECURITY-DEPLOYMENT.md)
 *   "private" home and VPN networks only (Tailscale, Radmin VPN on 26.x must be listed in httpNetworks)
 *   "deny"    https only
 * This PC itself may always use plain HTTP.
 */
export function plainHttpAllowed(config, remote) {
  if (isLoopback(remote)) return true;
  const mode = config.remoteHttp || 'allow';
  if (mode === 'allow') return true;
  if (mode === 'private') return isPrivate(remote) || inAny(remote, config.httpNetworks);
  return inAny(remote, config.httpNetworks);
}

/** config.adminNetworks (a list of addresses or ranges): when set, the admin page and its API answer only those, and this PC. */
export const adminAllowed = (config, remote) => !Array.isArray(config.adminNetworks) || !config.adminNetworks.length || isLoopback(remote) || inAny(remote, config.adminNetworks);

/** The admin page's Content-Security-Policy: only its own inline script (by hash) runs; styles may be inline (the page uses style attributes); nothing loads from elsewhere. */
export function pageHeaders(html) {
  const hashes = (tag) => [...html.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => `'sha256-${crypto.createHash('sha256').update(m[1]).digest('base64')}'`).join(' ');
  return {
    'Content-Security-Policy': `default-src 'none'; script-src ${hashes('script')}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
  };
}

/** Same as ===, in a time that does not depend on how much of it matches. */
export function sameSecret(a, b) {
  const x = crypto.createHash('sha256').update(String(a ?? '')).digest(), y = crypto.createHash('sha256').update(String(b ?? '')).digest();
  return crypto.timingSafeEqual(x, y) && String(a ?? '').length > 0;
}
