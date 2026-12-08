import { plugin } from 'bun'
import { join } from 'node:path'
import { esmShToNpm } from './esm-sh.ts'

const ROOT = join(import.meta.dir, '..')

/** `bun --preload ./penx/preload.ts <script>` runs a pen module headless: its esm.sh imports load from node_modules */
plugin({
	name: 'esm.sh to node_modules',
	setup: (build) =>
		// Bun's runtime never hands https: specifiers to onResolve, so the source is rewritten as it loads
		void build.onLoad({ filter: /\.tsx?$/ }, async (args) => ({
			loader: args.path.endsWith('x') ? 'tsx' : 'ts',
			contents: (await Bun.file(args.path).text()).replaceAll(/'(https:\/\/esm\.sh\/[^']+)'/g, (_, url: string) =>
				JSON.stringify(Bun.resolveSync(esmShToNpm(url), ROOT)),
			),
		})),
})
