import { encodeArtworkImage, MAX_ARTWORK_IMAGE_EDGE } from './artwork.mjs'
import { localizeError, t } from './i18n.mjs'

/**
 * Browser to Host bridge.
 *
 * The Host half registers one exact route under the Web server. That route is
 * public on localhost, so the Host also enforces same-origin trust; the custom
 * header here is the part a cross-site page cannot forge without a preflight
 * the Host refuses.
 */

const API_PATH = '/wechat-studio/api'
const DEFAULT_TIMEOUT_MS = 45000

function hostRequestDeadline(options) {
  const controller = new AbortController()
  const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  return { signal, timedOut: () => controller.signal.aborted, clear: () => clearTimeout(timer) }
}

/**
 * Call one Host action.
 * @param {string} action action name understood by the Host service.
 * @param {object} payload action payload.
 * @param {{ timeoutMs?: number }} options optional timeout.
 * @returns {Promise<any>} the `value` of a successful envelope.
 */
export async function callHost(action, payload = {}, options = {}) {
  if (globalThis.wechatStudioHost?.call) return globalThis.wechatStudioHost.call(action, payload, options)
  const deadline = hostRequestDeadline(options)
  try {
    const response = await fetch(new URL(API_PATH, location.origin).toString(), {
      method: 'POST', redirect: 'error', cache: 'no-store',
      headers: { 'content-type': 'application/json', 'x-wechat-studio': '1' },
      body: JSON.stringify({ action, ...payload }),
      signal: deadline.signal,
    })
    if (response.status === 404) throw bridgeError('host-missing', '排版服务的接口没有注册，插件可能未启用或需要刷新页面')
    if (!response.ok) throw bridgeError('host-http', `排版服务返回 HTTP ${response.status}`)
    return await readHostEnvelope(response)
  } catch (error) {
    if (options.signal?.aborted) throw bridgeError('cancelled', '已取消')
    if (deadline.timedOut()) throw bridgeError('host-timeout', '与排版服务通信超时，请重试')
    if (error instanceof BridgeError) throw error
    throw bridgeError('host-unreachable', '连不上公众号排版服务，确认插件已启用后刷新页面再试')
  } finally {
    deadline.clear()
  }
}

async function readHostEnvelope(response) {
  let envelope
  try {
    envelope = await response.json()
  } catch {
    throw bridgeError('host-format', '排版服务返回了无法解析的内容')
  }
  if (envelope === null || typeof envelope !== 'object') throw bridgeError('host-format', '排版服务返回格式异常')
  if (envelope.ok === false) {
    const error = bridgeError(envelope.code ?? 'host-error', envelope.message ?? '操作失败')
    error.detail = envelope.detail
    throw error
  }
  return envelope.value
}

/**
 * Call a Host action that answers with Server-Sent Events. The Host sends
 * `progress` events while the model writes, then one `done` or `error` event.
 * Falls back to a normal JSON call when streaming is unavailable.
 * @param {string} action action name.
 * @param {object} payload action payload.
 * @param {{ timeoutMs?: number, onProgress?: (chars: number) => void, onReview?: (review: object) => void }} options callbacks.
 * @returns {Promise<any>} final value.
 */
export async function callHostStream(action, payload = {}, options = {}) {
  if (globalThis.wechatStudioHost?.call) return globalThis.wechatStudioHost.call(action === 'aiEditStream' ? 'aiEdit' : action, payload, options)
  const deadline = hostRequestDeadline(options)
  let response
  try {
    response = await fetch(new URL(API_PATH, location.origin).toString(), {
      method: 'POST', redirect: 'error', cache: 'no-store',
      headers: { 'content-type': 'application/json', 'x-wechat-studio': '1', accept: 'text/event-stream' },
      body: JSON.stringify({ action, ...payload }),
      signal: deadline.signal,
    })
  } catch (error) {
    deadline.clear()
    if (options.signal?.aborted) throw bridgeError('cancelled', '已取消')
    if (deadline.timedOut()) throw bridgeError('host-timeout', '工作台等待模型响应超时，请重试。')
    throw bridgeError('host-unreachable', '连不上公众号排版服务，确认插件已启用后刷新页面再试')
  }

  if (/^application\/json\b/i.test(response.headers.get('content-type') ?? '')) {
    try {
      return await readHostEnvelope(response)
    } catch (error) {
      if (options.signal?.aborted) throw bridgeError('cancelled', '已取消')
      if (deadline.timedOut()) throw bridgeError('host-timeout', '工作台等待模型响应超时，请重试。')
      throw error
    } finally {
      deadline.clear()
    }
  }
  if (!response.ok) {
    deadline.clear()
    throw bridgeError('host-http', `排版服务返回 HTTP ${response.status}`)
  }
  const stream = response.body
  if (stream === null || stream === undefined || typeof stream.getReader !== 'function') {
    deadline.clear()
    throw bridgeError('host-format', '工作台未能读取模型响应，请重试。')
  }

  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let value
  let failure
  try {
    for (;;) {
      const { done, value: chunk } = await reader.read()
      if (done === true) break
      buffer += decoder.decode(chunk, { stream: true })
      let boundary = buffer.indexOf('\n\n')
      while (boundary !== -1) {
        const block = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        const line = block.split('\n').find(entry => entry.startsWith('data:'))
        if (line !== undefined) {
          let event
          try {
            event = JSON.parse(line.slice(5).trim())
          } catch {
            event = null
          }
          if (event !== null && typeof event === 'object') {
            if (event.type === 'progress' && typeof event.chars === 'number') options.onProgress?.(event.chars)
            else if (event.type === 'phase' && ['reasoning', 'retry'].includes(event.phase)) options.onPhase?.(event.phase)
            else if (event.type === 'review' && event.review && !deadline.signal.aborted) options.onReview?.(event.review)
            else if (event.type === 'done') value = event.value
            else if (event.type === 'error') failure = bridgeError(event.code ?? 'ai-failed', event.message ?? 'AI 修改失败')
          }
        }
        boundary = buffer.indexOf('\n\n')
      }
    }
  } catch (error) {
    if (options.signal?.aborted) throw bridgeError('cancelled', '已取消')
    if (deadline.timedOut()) throw bridgeError('host-timeout', '工作台等待模型响应超时，请重试。')
    throw bridgeError('host-unreachable', '模型连接中断，请重试。')
  } finally {
    deadline.clear()
  }
  if (failure !== undefined) throw failure
  if (value === undefined) throw bridgeError('host-format', 'AI 流式响应提前结束，请重试')
  return value
}

class BridgeError extends Error {
  constructor(code, message) {
    super(localizeError(code, message))
    this.code = code
  }
}

function bridgeError(code, message) {
  if (code === 'unknown-action') message = '排版服务不支持此操作。升级后请重启 DeepSeek Harness，再打开工作台。'
  return new BridgeError(code, message)
}

/**
 * Copy an HTML fragment to the clipboard with its formatting intact, falling
 * back to a hidden editable selection when the async clipboard API is absent.
 * @param {string} html inline-styled article HTML.
 * @returns {Promise<'rich'|'plain'>} which path succeeded.
 */
export async function copyRichHtml(html) {
  const plain = html.replace(/<[^>]+>/g, '').replace(/\n{3,}/g, '\n\n').trim()
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.write === 'function') {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([plain], { type: 'text/plain' }),
        }),
      ])
      return 'rich'
    } catch {
      // Fall through to the selection path.
    }
  }
  const holder = document.createElement('textarea')
  holder.value = plain
  holder.readOnly = true
  holder.style.cssText = 'position:fixed;left:-9999px;top:0'
  let rich = false
  const copy = event => {
    if (!event.clipboardData) return
    event.clipboardData.setData('text/html', html)
    event.clipboardData.setData('text/plain', plain)
    event.preventDefault()
    rich = true
  }
  const previous = document.activeElement
  document.addEventListener('copy', copy)
  document.body.appendChild(holder)
  try {
    holder.select()
    if (document.execCommand?.('copy') !== true && !rich) throw bridgeError('copy-failed', '浏览器拒绝了复制操作')
    return rich ? 'rich' : 'plain'
  } finally {
    document.removeEventListener('copy', copy)
    holder.remove()
    previous?.focus?.({ preventScroll: true })
  }
}

export async function copyPlainText(text) {
  if (typeof navigator.clipboard?.writeText === 'function') {
    try { await navigator.clipboard.writeText(text); return } catch { /* Fall back to the native selection. */ }
  }
  const previous = document.activeElement
  const field = document.createElement('textarea')
  field.value = text
  field.readOnly = true
  field.style.cssText = 'position:fixed;left:-9999px;top:0'
  document.body.appendChild(field)
  try {
    field.select()
    if (document.execCommand?.('copy') !== true) throw bridgeError('copy-failed', '浏览器拒绝了复制操作')
  } finally {
    field.remove()
    previous?.focus?.({ preventScroll: true })
  }
}

/** Trigger a browser download for generated text or bytes. */
export function downloadFile(filename, content, mimeType) {
  if (globalThis.wechatStudioHost?.download) return globalThis.wechatStudioHost.download(filename, content, mimeType)
  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

export function downloadPng(filename, dataUrl) {
  const bytes = Uint8Array.from(atob(dataUrl.slice('data:image/png;base64,'.length)), character => character.charCodeAt(0))
  return downloadFile(filename, bytes, 'image/png')
}

/** Read a File object as a data URL. */
export function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('读取文件失败'))
    reader.readAsDataURL(file)
  })
}

export const EDITORIAL_IMAGE_TYPES = 'image/png,image/jpeg,image/webp'
// Native file dialogs can require extensions even when the browser accepts image/*.
export const LOCAL_IMAGE_ACCEPT = 'image/*,.png,.jpg,.jpeg,.jpe,.jfif,.webp,.gif,.bmp,.avif,.apng,.svg,.ico'

export async function readEditorialImage(file) {
  if (!EDITORIAL_IMAGE_TYPES.split(',').includes(file.type) || file.size > 12 * 1024 * 1024) {
    throw new Error(t('请选择 12 MB 以内的 PNG、JPEG 或 WebP 图片。'))
  }
  return readFileAsDataUrl(file)
}

export async function loadArtworkImage(file) {
  const source = await loadImage(await readEditorialImage(file))
  const canvas = document.createElement('canvas')
  let edge = Math.min(MAX_ARTWORK_IMAGE_EDGE, Math.max(source.width, source.height))
  const alt = file.name.replace(/\.[^.]+$/, '')
  while (edge >= 1) {
    const scale = edge / Math.max(source.width, source.height)
    canvas.width = Math.max(1, Math.round(source.width * scale))
    canvas.height = Math.max(1, Math.round(source.height * scale))
    const context = canvas.getContext('2d')
    if (context === null) throw new Error(t('当前环境无法处理图片'))
    context.drawImage(source, 0, 0, canvas.width, canvas.height)
    const artwork = encodeArtworkImage(context.getImageData(0, 0, canvas.width, canvas.height), alt)
    if (artwork !== null) return artwork
    edge = Math.floor(edge * 0.8)
  }
  throw new Error(t('装饰图片读取失败'))
}

/**
 * Downscale and re-encode one image data URL so content images fit the WeChat
 * 1 MiB limit while keeping the longest edge at 1080 px.
 * @param {string} dataUrl source image.
 * @returns {Promise<{ dataUrl: string, mimeType: string, bytes: number }>}
 */
export async function compressImage(dataUrl, maxEdge = 1080) {
  const image = await loadImage(dataUrl)
  const scale = Math.min(1, maxEdge / Math.max(image.width, image.height))
  const width = Math.max(1, Math.round(image.width * scale))
  const height = Math.max(1, Math.round(image.height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (context === null) throw new Error('当前环境无法处理图片')
  if (/^data:image\/(?:png|webp);base64,/i.test(dataUrl)) {
    context.drawImage(image, 0, 0, width, height)
    const png = canvas.toDataURL('image/png')
    const bytes = base64Bytes(png)
    if (bytes <= 900 * 1024) return { dataUrl: png, mimeType: 'image/png', bytes }
  }
  context.fillStyle = '#FFFFFF'
  context.fillRect(0, 0, width, height)
  context.drawImage(image, 0, 0, width, height)
  let quality = 0.9
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const out = canvas.toDataURL('image/jpeg', quality)
    const bytes = base64Bytes(out)
    if (bytes <= 900 * 1024 || quality <= 0.5) return { dataUrl: out, mimeType: 'image/jpeg', bytes }
    quality -= 0.1
  }
  const out = canvas.toDataURL('image/jpeg', 0.5)
  return { dataUrl: out, mimeType: 'image/jpeg', bytes: base64Bytes(out) }
}

/** Load one image from a data URL. */
export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('图片解码失败'))
    image.src = src
  })
}

/** Approximate decoded byte length of a base64 data URL. */
export function base64Bytes(dataUrl) {
  const comma = dataUrl.indexOf(',')
  const payload = comma === -1 ? dataUrl : dataUrl.slice(comma + 1)
  return Math.floor((payload.length * 3) / 4 - (payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0))
}
