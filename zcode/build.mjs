import { copyFile, readFile, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = fileURLToPath(new URL('../', import.meta.url))
const marketplace = join(root, 'dist', 'zcode-marketplace')
const plugin = join(marketplace, 'plugins', 'wechat-studio')
const manifest = JSON.parse(await readFile(join(root, 'zcode', 'plugin.json'), 'utf8'))
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const define = { STUDIO_VERSION: JSON.stringify(version), 'process.env.NODE_ENV': '"production"' }
await Promise.all([
  mkdir(join(plugin, '.zcode-plugin'), { recursive: true }),
  mkdir(join(plugin, 'commands'), { recursive: true }),
])

const [browser, , studio] = await Promise.all([
  build({ entryPoints: [join(root, 'zcode', 'client.mjs')], platform: 'browser', format: 'iife', bundle: true, minify: true, define, write: false }),
  build({ entryPoints: [join(root, 'zcode', 'server.mjs')], platform: 'node', target: 'node22', format: 'cjs', bundle: true, define, outfile: join(plugin, 'server.cjs') }),
  readFile(join(root, 'client.js'), 'utf8'),
])
const inline = script => script.replace(/<\/script/gi, '<\\/script')
const page = `<!doctype html>
<html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  :root{color-scheme:light;--dsw-alias-bg-base:#f5f4ef;--dsw-alias-bg-layer-1:#fbfaf6;--dsw-alias-bg-layer-2:#edece5;--dsw-alias-bg-overlay:#fffdf9;--dsw-alias-label-primary:#222824;--dsw-alias-label-secondary:#5a625d;--dsw-alias-border-l1:#d9ddd6;--dsw-alias-border-l2:#b9c1b9;--dsw-alias-brand-primary:#27645d;--dsw-alias-state-error-primary:#a13832;--dsw-alias-state-success-primary:#266744}
  :root[data-theme=dark]{color-scheme:dark;--dsw-alias-bg-base:#181e1c;--dsw-alias-bg-layer-1:#202725;--dsw-alias-bg-layer-2:#2b3431;--dsw-alias-bg-overlay:#242c29;--dsw-alias-label-primary:#edf0ed;--dsw-alias-label-secondary:#b0beb5;--dsw-alias-border-l1:#3d4843;--dsw-alias-border-l2:#536159;--dsw-alias-brand-primary:#9acabd;--dsw-alias-state-error-primary:#ef958a;--dsw-alias-state-success-primary:#9bcaaa}
  html,body,#studio{width:100%;height:100%;min-width:0;margin:0;overflow:hidden}body{font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
  #connection-status:not(:empty){position:fixed;z-index:50;inset:auto 8px 8px;padding:8px;background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l1);font-size:12px}
</style></head>
<body><div id="studio"></div><div id="connection-status" role="status"></div>
<script>${inline(browser.outputFiles[0].text)}</script><script>${inline(studio)}</script></body></html>`

await Promise.all([
  copyFile(join(root, 'zcode', 'commands', 'wechat-layout.md'), join(plugin, 'commands', 'wechat-layout.md')),
  writeFile(join(plugin, 'studio.html'), page),
  writeFile(join(plugin, '.zcode-plugin', 'plugin.json'), JSON.stringify({ ...manifest, version }, null, 2) + '\n'),
  writeFile(join(marketplace, 'marketplace.json'), JSON.stringify({
    name: 'wechat-studio-local',
    plugins: [{ name: manifest.name, source: './plugins/wechat-studio', version, description: manifest.description, displayName: 'WeChat Studio', displayName_i18n: { 'zh-CN': '公众号排版' }, category: 'productivity' }],
  }, null, 2) + '\n'),
])
console.log(`ZCode marketplace: ${marketplace}`)
