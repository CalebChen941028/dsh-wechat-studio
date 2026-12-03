#!/usr/bin/env node
/**
 * Check article fidelity on a test Official Account.
 * --connection-only checks credentials and draft access without reading articles.
 * --artwork checks only the two background layouts. Real runs keep no draft or
 * cover on success. WX_FIDELITY_DRY_RUN=1 performs local checks without a network.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import { createWechatClient, isTokenInvalidError, mapWechatError } from '../host/wechat.js'
import { editorialArtwork, renderArtworkPng } from '../src/artwork.mjs'
import { compareSavedDraft } from '../src/draft-proof.mjs'
import { THEMES } from '../src/themes.mjs'
import { COMPOSITION_CASES, compareCompositionHtml, compareHtml, compositionFixture, fidelitySuite, summarizeFidelity, themeHtml } from './fidelity-lib.mjs'
import { collectDataImages, isWechatImage, rewriteImageSources, serializeNodes } from '../src/render.mjs'

const ARTWORK_CASES = ['article-artwork', 'article-artwork-inline']

function chooseSuite(all, artworkOnly) {
  return {
    name: artworkOnly ? 'artwork' : all ? 'all' : 'sample',
    themes: artworkOnly ? [] : fidelitySuite(all),
    compositions: artworkOnly ? ARTWORK_CASES : COMPOSITION_CASES,
  }
}

function testStamp(date) {
  return date.toISOString().replace(/[-:TZ.]/g, '').slice(0, 14)
}

function pngBytes(dataUrl) {
  return Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64')
}

function coverBytes(coverPath) {
  if (coverPath) return readFileSync(coverPath)
  const artwork = { ...editorialArtwork('writing', { accent: '#38564D' }), aspect: 'wide', grain: false }
  return pngBytes(renderArtworkPng(artwork).dataUrl)
}

function safeIssue(stage, error) {
  const mapped = mapWechatError(error)
  return { stage, code: mapped.code, errcode: error?.errcode ?? null,
    ...(mapped.detail?.ip ? { ip: mapped.detail.ip } : {}) }
}

export function runDryFidelity({ all = false, artworkOnly = false, now = new Date() } = {}) {
  const suite = chooseSuite(all, artworkOnly)
  const stamp = testStamp(now)
  const imageUrl = 'https://mmbiz.qpic.cn/mmbiz_png/test/0'
  const report = suite.themes.map(([themeId, variantId]) => {
    const html = themeHtml(themeId, variantId, imageUrl, stamp)
    const theme = THEMES.find(entry => entry.id === themeId)
    const expects = {
      background: true,
      backgroundImage: Boolean(theme?.surface?.pattern && theme.surface.pattern !== 'none'),
      svg: Boolean(theme?.surface?.ornament && theme.surface.ornament !== 'none'),
    }
    const hasBackgroundImage = /background-image\s*:/i.test(html)
    const hasSvg = /<svg[\s>]/i.test(html)
    const compared = compareHtml(`${themeId}/${variantId}`, html, html)
    return {
      ...compared,
      ok: compared.ok && hasBackgroundImage === expects.backgroundImage && hasSvg === expects.svg,
      bytes: html.length,
      expects,
      hasSvg,
      hasBackgroundImage,
    }
  })
  for (const name of suite.compositions) {
    const { nodes } = compositionFixture(name, imageUrl)
    const sources = new Map(collectDataImages(nodes).map((source, index) => [source, `https://mmbiz.qpic.cn/mmbiz_png/artwork-${index}/0`]))
    rewriteImageSources(nodes, sources)
    const html = serializeNodes(nodes, { compact: true })
    report.push(compareCompositionHtml(name, html, html))
  }
  return { ...summarizeFidelity(report, suite.name, now.toISOString()), dryRun: true }
}

export async function runWechatFidelity({
  appId, appSecret, coverPath = '', all = false, artworkOnly = false, connectionOnly = false,
  now = new Date(), client = createWechatClient(),
} = {}) {
  const suite = chooseSuite(all, artworkOnly)
  const stamp = testStamp(now)
  const connection = { credentials: false, draftAccess: false }
  const cleanup = { draftsCreated: 0, draftsDeleted: 0, coverCreated: false, coverDeleted: false, issues: [] }
  const report = []
  const drafts = []
  const proofView = connectionOnly ? null : new JSDOM().window
  let stage = '微信鉴权'
  let failure
  let coverId
  let accessToken
  const authenticate = async () => {
    const grant = await client.getAccessToken({ appId, appSecret })
    accessToken = grant.accessToken
  }
  const remove = async (removeAsset, label) => {
    try {
      try { await removeAsset(accessToken) } catch (error) {
        if (!isTokenInvalidError(error)) throw error
        await authenticate()
        await removeAsset(accessToken)
      }
      return true
    } catch (error) {
      cleanup.issues.push(safeIssue(label, error))
      return false
    }
  }
  try {
    await authenticate()
    connection.credentials = true
    stage = '检查草稿权限'
    await client.countDrafts({ accessToken })
    connection.draftAccess = true

    if (!connectionOnly) {
      stage = '上传临时封面'
      const cover = coverBytes(coverPath)
      const uploadedCover = await client.uploadPermanentImage({
        accessToken, bytes: cover, mimeType: 'image/png', filename: `排版测试-${stamp}.png`,
      })
      coverId = uploadedCover.mediaId
      cleanup.coverCreated = true
      const images = new Map()
      const upload = async (bytes, filename) => {
        const { url } = await client.uploadContentImage({ accessToken, bytes, mimeType: 'image/png', filename })
        if (!isWechatImage(url)) throw new Error('微信未返回可用的 CDN 图片地址')
        return url
      }
      const compareDraft = async (name, content, compare) => {
        const title = `排版回读 ${stamp} ${drafts.length + 1}`
        const author = 'DSH'
        const digest = '版式回读用的临时测试草稿。'
        stage = `保存 ${name}`
        const { mediaId } = await client.createDraft({ accessToken, article: {
          title, author, digest,
          content, thumb_media_id: coverId, need_open_comment: 0, only_fans_can_comment: 0,
        } })
        drafts.push({ title, mediaId })
        cleanup.draftsCreated += 1
        stage = `回读 ${name}`
        const { items } = await client.getDraft({ accessToken, mediaId })
        const comparison = compare(name, content, items[0]?.content ?? '')
        const proof = compareSavedDraft([{ title, author, digest, content, thumbMediaId: coverId }], items, proofView.document)
        report.push({ ...comparison, proof, ok: comparison.ok && proof.ok })
      }

      stage = '上传普通测试配图'
      const photo = artworkOnly ? '' : await upload(cover, 'fidelity-content.png')
      for (const [themeId, variantId] of suite.themes) {
        await compareDraft(`${themeId}/${variantId}`, themeHtml(themeId, variantId, photo, stamp), compareHtml)
      }
      for (const name of suite.compositions) {
        stage = `上传 ${name} 图片`
        const { nodes } = compositionFixture(name, photo)
        for (const data of collectDataImages(nodes)) {
          if (!images.has(data)) images.set(data, await upload(pngBytes(data), `artwork-${images.size + 1}.png`))
        }
        rewriteImageSources(nodes, images)
        await compareDraft(name, serializeNodes(nodes, { compact: true }), compareCompositionHtml)
      }
    }
  } catch (error) {
    failure = safeIssue(stage, error)
  } finally {
    proofView?.close()
    for (const { mediaId, title } of drafts) {
      if (await remove(token => client.deleteDraft({ accessToken: token, mediaId }), title)) cleanup.draftsDeleted += 1
    }
    if (coverId && cleanup.draftsDeleted === cleanup.draftsCreated) {
      cleanup.coverDeleted = await remove(token => client.deletePermanentMaterial({ accessToken: token, mediaId: coverId }), `测试封面 ${stamp}`)
    }
  }
  const summary = summarizeFidelity(report, connectionOnly ? 'connection' : suite.name, now.toISOString())
  return {
    ...summary, ok: summary.ok && failure === undefined && cleanup.issues.length === 0,
    connection, cleanup, ...(failure ? { failure } : {}),
  }
}

async function main() {
  const args = process.argv.slice(2)
  const artworkOnly = args.includes('--artwork')
  const connectionOnly = args.includes('--connection-only')
  const all = process.env.WX_FIDELITY_ALL === '1'
  const dryRun = process.env.WX_FIDELITY_DRY_RUN === '1'
  const appId = process.env.WX_APPID?.trim()
  const appSecret = process.env.WX_SECRET?.trim()
  if (!dryRun && (!appId || !appSecret)) {
    console.error('请从本机测试账号配置加载 WX_APPID 和 WX_SECRET。')
    process.exitCode = 2
    return
  }
  const summary = dryRun ? runDryFidelity({ all, artworkOnly })
    : await runWechatFidelity({ appId, appSecret, all, artworkOnly, connectionOnly, coverPath: process.env.WX_COVER_PATH })
  const json = JSON.stringify(summary, null, 2)
  if (process.env.WX_FIDELITY_OUT) writeFileSync(process.env.WX_FIDELITY_OUT, json, { mode: 0o600 })
  console.log(json)
  process.exitCode = summary.ok ? 0 : 1
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main()
