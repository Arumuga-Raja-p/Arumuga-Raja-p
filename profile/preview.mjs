// Shows README.md in light and dark at GitHub's README width: npm run preview
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'

const root = new URL('../', import.meta.url)
const port = Number(process.env.PORT ?? 4173)

async function page() {
  const readme = await readFile(new URL('README.md', root), 'utf8')
  const pane = (theme) => {
    const html = readme.replace(/<picture>.*?<\/picture>/g, (p) =>
      p.replace(/<source[^>]*>/g, '').replace(/-light\.svg/g, `-${theme}.svg`))
    return `<section class="${theme}"><h2>${theme}</h2><article>${html}</article></section>`
  }
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>README preview</title>
<style>body{margin:0;display:flex;flex-wrap:wrap;font:16px/1.5 system-ui}section{flex:1 0 894px;padding:24px 0}article,h2{width:846px;max-width:100%;margin:0 auto 16px}
p{margin:0 0 16px}img{max-width:100%;box-sizing:content-box}.light{background:#fff;color:#1f2328}.dark{background:#0d1117;color:#f0f6fc}</style>${pane('light')}${pane('dark')}</html>`
}

createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname
    if (path === '/') return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(await page())
    const card = path.match(/^\/profile\/cards\/([\w-]+\.svg)$/)
    if (!card) return res.writeHead(404).end('Not found')
    const svg = await readFile(new URL(`profile/cards/${card[1]}`, root))
    res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' }).end(svg)
  } catch (err) {
    res.writeHead(err.code === 'ENOENT' ? 404 : 500).end(err.message)
  }
}).listen(port, '127.0.0.1', () => console.log(`Preview: http://localhost:${port}`))
