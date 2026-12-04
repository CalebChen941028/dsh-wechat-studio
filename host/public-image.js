import { lookup } from 'node:dns'
import { BlockList, isIP } from 'node:net'
import { Agent } from 'undici'

const reserved = new BlockList()
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]) reserved.addSubnet(address, bits)
for (const [address, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) {
  reserved.addSubnet(address, bits, 'ipv6')
}
const globalIpv6 = new BlockList()
globalIpv6.addSubnet('2000::', 3, 'ipv6')
const localSuffixes = ['.localhost', '.local', '.internal', '.home.arpa']
const redirects = new Set([301, 302, 303, 307, 308])
const maxRedirects = 5
const timeoutMs = 15000

export class PublicImageError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

function localAddressError() {
  return new PublicImageError('image-url-invalid', '图片地址指向本机或内网，已拒绝下载')
}

function isPublicAddress(address) {
  const version = isIP(address)
  if (version === 4) return !reserved.check(address)
  return version === 6 && globalIpv6.check(address, 'ipv6') && !reserved.check(address, 'ipv6')
}

function checkedUrl(source, previous) {
  let url
  try { url = new URL(source, previous) } catch { throw new PublicImageError('image-url-invalid', '图片地址不合法') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new PublicImageError('image-url-invalid', '图片地址须为不含账号密码的 HTTP 或 HTTPS 链接')
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  if (isIP(host) ? !isPublicAddress(host) : !host.includes('.') || localSuffixes.some(suffix => host.endsWith(suffix))) {
    throw localAddressError()
  }
  if (previous?.protocol === 'https:' && url.protocol !== 'https:') {
    throw new PublicImageError('image-url-invalid', '图片跳转须保持 HTTPS')
  }
  url.hash = ''
  return url
}

/** The socket connects to the checked answers from this lookup. */
export function publicImageLookup(resolve = lookup) {
  return (host, options, callback) => {
    resolve(host, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error)
      if (!addresses?.length || addresses.some(({ address }) => !isPublicAddress(address))) return callback(localAddressError())
      if (options.all) return callback(null, addresses)
      const [{ address, family }] = addresses
      return callback(null, address, family)
    })
  }
}

export function cancelImageResponse(response) {
  return response.body?.cancel().catch(() => {})
}

export function createPublicImageFetch(fetchImpl) {
  // The WeChat proxy may resolve names itself. Public image fetches use a separate agent.
  const dispatcher = new Agent({ connect: { lookup: publicImageLookup() } })
  return async (source, accept) => {
    const signal = AbortSignal.timeout(timeoutMs)
    let url = checkedUrl(source)
    for (let step = 0; ; step++) {
      let response
      try {
        response = await fetchImpl(url.href, {
          dispatcher, redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer',
          headers: { accept }, signal,
        })
      } catch (error) {
        if (error?.cause instanceof PublicImageError) throw error.cause
        if (signal.aborted) throw new PublicImageError('image-fetch-failed', '下载图片超时（15 秒）')
        throw new PublicImageError('image-fetch-failed', '无法连接图片服务器，请检查图片链接')
      }
      if (!redirects.has(response.status)) {
        if (response.ok) return { response, url }
        await cancelImageResponse(response)
        throw new PublicImageError('image-fetch-failed', `图片地址返回 HTTP ${response.status}`)
      }
      await cancelImageResponse(response)
      const next = response.headers.get('location')
      if (!next || step >= maxRedirects) throw new PublicImageError('image-fetch-failed', '图片跳转地址缺失或次数过多')
      url = checkedUrl(next, url)
    }
  }
}
