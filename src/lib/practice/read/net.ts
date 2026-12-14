// Outbound-fetch guard (FOR-417). A dad pastes any URL and the server fetches
// it, so every hop (redirects included) must land on a public address: never
// localhost, a private range, link-local (cloud metadata) or an odd port.
import { isIP } from 'node:net'
import { lookup } from 'node:dns/promises'

/** True for an address the open internet can reach. */
export function isPublicAddress(ip: string): boolean {
  const v = isIP(ip)
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number)
    if (a === 0 || a === 10 || a === 127) return false
    if (a === 100 && b >= 64 && b <= 127) return false // CGNAT
    if (a === 169 && b === 254) return false // link-local, cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return false
    if (a === 192 && b === 168) return false
    if (a === 192 && b === 0) return false
    if (a === 198 && (b === 18 || b === 19)) return false
    if (a >= 224) return false // multicast, reserved, broadcast
    return true
  }
  if (v === 6) {
    const g = expand6(ip)
    if (!g) return false
    const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`
    const zero = (from: number, to: number) => g.slice(from, to).every(x => x === 0)
    if (zero(0, 8)) return false // ::
    if (zero(0, 7) && g[7] === 1) return false // ::1
    // IPv4 inside IPv6, in any spelling ([::ffff:127.0.0.1] arrives as ::ffff:7f00:1):
    if (zero(0, 5) && (g[5] === 0xffff || g[5] === 0)) return isPublicAddress(v4(g[6], g[7])) // mapped, compatible
    if (zero(0, 4) && g[4] === 0xffff && g[5] === 0) return isPublicAddress(v4(g[6], g[7])) // ::ffff:0:a.b.c.d
    if (g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6)) return isPublicAddress(v4(g[6], g[7])) // NAT64
    if (g[0] === 0x2002) return isPublicAddress(v4(g[1], g[2])) // 6to4
    if ((g[0] & 0xfe00) === 0xfc00) return false // unique local fc00::/7
    if ((g[0] & 0xffc0) === 0xfe80) return false // link-local fe80::/10
    if ((g[0] & 0xffc0) === 0xfec0) return false // site-local (deprecated)
    if ((g[0] & 0xff00) === 0xff00) return false // multicast
    if (g[0] === 0x2001 && g[1] === 0xdb8) return false // documentation
    return true
  }
  return false
}

/** An IPv6 address as its 8 groups, dotted IPv4 tails included; null if it does not parse. */
function expand6(ip: string): number[] | null {
  let s = ip.toLowerCase().split('%')[0]
  const tail = s.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/)
  if (tail) {
    const b = tail.slice(1).map(Number)
    if (b.some(x => x > 255)) return null
    s = s.slice(0, tail.index) + `${((b[0] << 8) | b[1]).toString(16)}:${((b[2] << 8) | b[3]).toString(16)}`
  }
  const halves = s.split('::')
  if (halves.length > 2) return null
  const part = (h: string) => (h ? h.split(':') : [])
  const head = part(halves[0]), rest = halves.length === 2 ? part(halves[1]) : []
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null
  const groups = [...head, ...Array(fill).fill('0'), ...rest].map(h => (/^[0-9a-f]{1,4}$/.test(h) ? parseInt(h, 16) : NaN))
  return groups.length === 8 && groups.every(n => !Number.isNaN(n)) ? groups : null
}

/** Refuses a URL whose host is not public. Resolves names; every address must be public. */
export async function assertPublicUrl(raw: string, resolve: typeof lookup = lookup): Promise<URL> {
  const u = new URL(raw)
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('scheme')
  if (u.username || u.password) throw new Error('credentials in url')
  if (u.port && u.port !== '80' && u.port !== '443') throw new Error('port')
  const host = u.hostname.replace(/^\[|\]$/g, '')
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) throw new Error('host')
  if (isIP(host)) {
    if (!isPublicAddress(host)) throw new Error('private address')
    return u
  }
  const addrs = await resolve(host, { all: true })
  if (!addrs.length || addrs.some(a => !isPublicAddress(a.address))) throw new Error('private address')
  return u
}

type LookupCb = (err: NodeJS.ErrnoException | null, address: string | { address: string; family: number }[], family?: number) => void

/**
 * A `lookup` for node:http(s) that refuses any non-public answer. It runs for
 * the connection itself, so the address checked is the address dialled: a name
 * that resolves public for the check and private for the fetch (DNS
 * rebinding) cannot get through.
 */
export function publicLookup(resolve: typeof lookup = lookup) {
  return (hostname: string, options: { all?: boolean; family?: number } | number, cb: LookupCb): void => {
    const opts = typeof options === 'number' ? { family: options } : options ?? {}
    resolve(hostname, { all: true, family: opts.family as 0 | 4 | 6 | undefined })
      .then(addrs => {
        if (!addrs.length || addrs.some(a => !isPublicAddress(a.address))) {
          const e = new Error('private address') as NodeJS.ErrnoException
          e.code = 'EPRIVATE'
          return cb(e, '')
        }
        if (opts.all) return cb(null, addrs)
        cb(null, addrs[0].address, addrs[0].family)
      })
      .catch(err => cb(err as NodeJS.ErrnoException, ''))
  }
}
