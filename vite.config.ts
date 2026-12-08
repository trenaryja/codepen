import babel from '@rolldown/plugin-babel'
import tailwindcss from '@tailwindcss/vite'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { json } from 'node:stream/consumers'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { IconType } from 'react-icons'
import type { Plugin } from 'vite'
import { defineConfig, transformWithOxc } from 'vite'
import { z } from 'zod'
import { penDocument } from './penx/document.ts'
import { esmShToNpm, npmPkgRoot } from './penx/esm-sh.ts'
import { ASKS } from './src/pen-asks.ts'
import { localEvent, localFileName, localNameOf } from './src/pen-local.ts'
import { penMetaSchema } from './src/pen-meta.ts'

const penUrlRe = /^\/(p|t)\/([^#/?]+)\/?(\?.*)?$/

const DEFAULT_ICON = 'https://trenary.dev/icon.svg'

const localFileOf = (dir: string, slug: string, name: string) =>
	resolve(import.meta.dirname, 'src', dir, slug, localFileName(name))
const PEN_ICONS_ID = 'virtual:pen-icons'
const RESOLVED_PEN_ICONS_ID = `\0${PEN_ICONS_ID}`

// Same trick as trenary.dev/icon.svg. react-icons paint with `currentColor`, so setting `color` on
// the root element flips the whole glyph without disturbing lucide's `fill="none"` strokes.
const COLOR_SCHEME_STYLE =
	'<style>svg { color: #000 } @media (prefers-color-scheme: dark) { svg { color: #fff } }</style>'

/** `'lu/LuClock'` → the pack subpath and the component that pack exports. */
function parseIcon(icon: string) {
	const [pack = '', name = ''] = icon.split('/', 2)
	return { pack, name }
}

/**
 * Reads a pen's `meta.ts`. The sidecar is pure data (its only import is a type), so Oxc
 * type-stripping is enough — no bundling, and the same path serves dev and build.
 */
async function readPenMeta(base: string) {
	const metaPath = `${base}/meta.ts`
	if (!existsSync(metaPath)) return

	const { code } = await transformWithOxc(readFileSync(metaPath, 'utf8'), 'meta.ts', { lang: 'ts' })
	const metaModule = z
		.object({ default: penMetaSchema })
		.safeParse(await import(`data:text/javascript,${encodeURIComponent(code)}`))
	if (!metaModule.success) throw new Error(`${metaPath}: ${z.prettifyError(metaModule.error)}`)
	return metaModule.data.default
}

const isIconType = (value: unknown): value is IconType => typeof value === 'function'

/** Renders a pen's icon to an inline data URI for use as its favicon. */
async function resolveIcon(base: string) {
	const meta = await readPenMeta(base)
	if (!meta?.icon) return DEFAULT_ICON

	const { pack, name } = parseIcon(meta.icon)
	const icons = z.record(z.string(), z.unknown()).parse(await import(`react-icons/${pack}`))
	const Icon = icons[name]
	if (!isIconType(Icon)) throw new Error(`${base}/meta.ts: no icon "${name}" in react-icons/${pack}`)

	// An explicit `color` renders as an inline style, which beats the stylesheet; without one the
	// glyph follows the reader's light/dark preference. The `<style>` can't be passed as children —
	// `GenIcon` overwrites them with the icon's own paths.
	const svg = renderToStaticMarkup(createElement(Icon, { size: 32, color: meta.color }))
	return `data:image/svg+xml,${encodeURIComponent(svg.replace('>', () => `>${COLOR_SCHEME_STYLE}`))}`
}

/** Slug → icon, as static named imports so the gallery bundles only the icons it uses. */
async function buildPenIconsModule() {
	const penBase = resolve(import.meta.dirname, 'src', 'p')
	const icons = new Map<string, string>()

	await Promise.all(
		readdirSync(penBase).map(async (slug) => {
			const meta = await readPenMeta(resolve(penBase, slug))
			if (meta?.icon) icons.set(slug, meta.icon)
		}),
	)

	// One import per icon rather than one per pack — duplicate specifiers are legal, and the
	// bundler collapses them, so no grouping is needed.
	const imports = [...new Set(icons.values())].map((icon) => {
		const { pack, name } = parseIcon(icon)
		return `import { ${name} } from 'react-icons/${pack}'`
	})
	const members = [...icons].map(([slug, icon]) => `\t${JSON.stringify(slug)}: ${parseIcon(icon).name},`)

	return `${imports.join('\n')}\n\nexport const penIcons = {\n${members.join('\n')}\n}\n`
}

async function buildWrapper(slug: string, dir: string) {
	const base = resolve(import.meta.dirname, 'src', dir, slug)
	const fragment = existsSync(`${base}/index.html`) ? readFileSync(`${base}/index.html`, 'utf8') : ''
	const icon = await resolveIcon(base)
	return penDocument({
		title: slug,
		head: `  <link rel="icon" type="image/svg+xml" href="${icon}" />
  <link rel="stylesheet" href="/src/index.css" />
  <link rel="stylesheet" href="/src/${dir}/${slug}/style.css" />`,
		fragment,
		script: `/src/${dir}/${slug}/pen.tsx`,
	})
}

function penPlugin(): Plugin {
	return {
		name: 'pen',

		resolveId: (id) => (id === PEN_ICONS_ID ? RESOLVED_PEN_ICONS_ID : undefined),

		load: (id) => (id === RESOLVED_PEN_ICONS_ID ? buildPenIconsModule() : undefined),

		transformIndexHtml: {
			order: 'pre',
			handler(html, ctx) {
				const [, dir, slug] = /\/src\/(p|t)\/([^/]+)\/index\.html$/.exec(ctx.filename) ?? []
				return dir && slug ? buildWrapper(slug, dir) : html
			},
		},

		configureServer(server) {
			server.middlewares.use('/__local', (req, res, next) => {
				const [, dir, slug, name] = /^\/(p|t)\/([\w-]+)\/([\w-]+)$/.exec(req.url ?? '') ?? []
				if (!dir || !slug || !name) return void next()
				const file = localFileOf(dir, slug, name)
				if (req.method === 'PUT')
					return void json(req)
						.then((body) => {
							writeFileSync(file, `${JSON.stringify(body, null, '\t')}\n`)
							res.end()
						})
						.catch(next)
				// No content, not 404: the browser logs every 404 as an error, and a missing file is the normal start
				if (!existsSync(file)) return void res.writeHead(204).end()
				res.setHeader('Content-Type', 'application/json')
				res.end(readFileSync(file))
			})
			const announce = (file: string) => {
				const name = localNameOf(file)
				if (name) server.ws.send(localEvent(name))
			}
			server.watcher.on('add', announce).on('change', announce)

			server.middlewares.use((req, res, next) => {
				const url = req.url ?? ''
				const [, dir, slug] = penUrlRe.exec(url) ?? []
				if (!dir || !slug) return void next()
				if (!existsSync(resolve(import.meta.dirname, 'src', dir, slug))) return void next()

				buildWrapper(slug, dir)
					.then((html) =>
						existsSync(localFileOf(dir, slug, ASKS))
							? html.replace('</body>', '  <script type="module" src="/src/pen-asks-panel.tsx"></script>\n</body>')
							: html,
					)
					.then((html) => server.transformIndexHtml(url, html))
					.then((transformed) => {
						res.setHeader('Content-Type', 'text/html')
						res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
						res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless')
						res.end(transformed)
					})
					.catch(next)
			})
		},

		configurePreviewServer(server) {
			server.middlewares.use((req, _res, next) => {
				const match = penUrlRe.exec(req.url ?? '')
				if (match) req.url = `/src/${match[1]}/${match[2]}/${match[3] ?? ''}`
				next()
			})
		},
	}
}

function esmShToLocal(id: string) {
	const npmSpec = esmShToNpm(id)
	return existsSync(resolve(import.meta.dirname, 'node_modules', npmPkgRoot(npmSpec))) ? npmSpec : undefined
}

function esmShPlugin(): Plugin {
	return {
		name: 'esm-sh-to-local',
		enforce: 'pre',
		resolveId(id, importer, options) {
			if (!id.startsWith('https://esm.sh/')) {
				if (id.startsWith('https://')) return { id, external: true }
				return
			}

			const local = esmShToLocal(id)
			// The compiler's injected `https://esm.sh/react/jsx-runtime` import never passes through `transform`
			return local ? this.resolve(local, importer, { ...options, skipSelf: true }) : { id, external: true }
		},
		transform(code) {
			if (!code.includes('https://esm.sh/')) return

			return code.replaceAll(/(["'])https:\/\/esm\.sh\/([^"']+)\1/g, (match, quote, spec) => {
				const local = esmShToLocal(`https://esm.sh/${spec}`)
				return local ? `${quote}${local}${quote}` : match
			})
		},
	}
}

function discoverPenEntries() {
	const penEntries = ['p', 't'].flatMap((dir) => {
		const base = resolve(import.meta.dirname, 'src', dir)
		if (!existsSync(base)) return []
		return readdirSync(base)
			.map((slug) => [`${dir}/${slug}`, resolve(base, slug, 'index.html')] as const)
			.filter(([, htmlPath]) => existsSync(htmlPath))
	})

	return Object.fromEntries([['main', resolve(import.meta.dirname, 'index.html')], ...penEntries])
}

export default defineConfig({
	// esmShPlugin runs pre, so the compiler's `react/compiler-runtime` import resolves to the pens' local React.
	plugins: [
		tailwindcss(),
		react({ jsxImportSource: 'https://esm.sh/react' }),
		babel({ presets: [reactCompilerPreset()] }),
		esmShPlugin(),
		penPlugin(),
	],
	build: {
		rolldownOptions: {
			input: discoverPenEntries(),
		},
	},
})
