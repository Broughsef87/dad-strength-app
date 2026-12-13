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
    const s = ip.toLowerCase()
    if (s === '::' || s === '::1') return false
    const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
    if (mapped) return isPublicAddress(mapped[1])
    if (/^(fc|fd)/.test(s)) return false // unique local
    if (/^fe[89ab]/.test(s)) return false // link-local
    if (/^ff/.test(s)) return false // multicast
    return true
  }
  return false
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
