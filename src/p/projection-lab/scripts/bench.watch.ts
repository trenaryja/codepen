import * as R from 'https://esm.sh/remeda'
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inkOf } from './bench.ink'
import { type BenchJob, type BenchResult, endJumps, prepareJob, searchPops, surveyJob } from './bench.measure'
import { summarize } from './bench.report'
import { SHAPE_MEASURES, excursionOf } from './bench.shape'

/** Frames per second of the clip */
const FPS = 30
/** Width of a clip frame; wider is bytes chat doesn't show */
const CLIP_PX = 480
/** Width of a sheet tile */
const TILE_PX = 400
/** The hair inside each end the sheet shows beside it: the bench's first end check depth */
const HAIR = 1e-6
/** The sheet's evenly spaced frames, ends included, as intervals of t */
const SHEET_INTERVALS = 7
const SHEET_COLUMNS = 5
/** A frame in every this many shows in the table, beside the flagged ones */
const TABLE_EVERY = 8
/** Frames drawn at once; each a magick process */
const PARALLEL = 8
/** The pen's dark theme: the page, and the text color `inkOf`'s share mixes in */
const PAGE = [11, 13, 18] as const
const TEXT = [229, 231, 235] as const
const PAGE_HEX = '#0b0d12'
const TEXT_HEX = '#e5e7eb'
/** magick finds no default font here; the first of these present labels the sheet */
const FONTS = [
	'/System/Library/Fonts/Supplemental/Arial.ttf',
	'/System/Library/Fonts/Helvetica.ttc',
	'/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
]

const run = async (argv: string[]) => {
	const proc = Bun.spawn(argv, { stdout: 'pipe', stderr: 'pipe' })
	const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
	if (await proc.exited) throw new Error(`${argv.join(' ')} exited ${proc.exitCode}: ${(err || out).trim()}`)
}

const tool = (name: string) => {
	const path = Bun.which(name)
	if (!path) throw new Error(`${name} is not installed; the watch verb draws with magick and encodes with img2webp`)
	return path
}

const fmt = (value: number | undefined, digits = 2) =>
	value === undefined || !Number.isFinite(value) ? '·' : value.toFixed(digits)
const kb = (path: string) => `${Math.round(statSync(path).size / 1024)} KB`
const labelOf = (t: number) =>
	t < 0.01 && t > 0 ? `${HAIR}` : t > 0.99 && t < 1 ? `1 - ${HAIR}` : t.toFixed(t % 1 ? 3 : 0)
const row = (cells: readonly (string | number)[]) => `| ${cells.join(' | ')} |`
const table = (head: readonly string[], rows: readonly (readonly (string | number)[])[]) =>
	[row(head), row(head.map(() => '---')), ...rows.map(row)].join('\n')

/** Paints `t`'s frame, as the bench draws it, as a PNG `width` px wide: `inkOf`'s share of the text color over the page */
const paint = async (prepared: ReturnType<typeof prepareJob>, t: number, file: string, width: number) => {
	const [columns, rows] = prepared.size
	const rgb = new Uint8Array(columns * rows * 3)
	for (const [i, share] of inkOf(prepared.frameAt(t).drawing, prepared.size).entries())
		rgb.set(
			PAGE.map((page, c) => Math.round(page + share * ((TEXT[c] ?? 0) - page))),
			i * 3,
		)
	const raw = `${file}.rgb`
	writeFileSync(raw, rgb)
	await run([tool('magick'), '-size', `${columns}x${rows}`, '-depth', '8', `rgb:${raw}`, '-resize', `${width}x`, file])
	rmSync(raw)
}

/** The frames at `ts` painted `width` px wide into `dir`, a few at a time, as their paths */
const paintAll = async (prepared: ReturnType<typeof prepareJob>, ts: readonly number[], dir: string, width: number) => {
	const files = ts.map((_, i) => join(dir, `${width}-${String(i).padStart(4, '0')}.png`))
	for (const batch of R.chunk(R.range(0, ts.length), PARALLEL))
		await Promise.all(batch.map((i) => paint(prepared, ts[i] ?? 0, files[i] ?? '', width)))
	return files
}

/** There and back as a looping WebP, the turn's frames not shown twice so the loop holds nowhere */
const clipOf = async (prepared: ReturnType<typeof prepareJob>, dir: string, path: string) => {
	const { steps } = prepared.job
	const files = await paintAll(
		prepared,
		R.range(0, steps + 1).map((i) => i / steps),
		dir,
		CLIP_PX,
	)
	const loop = [...files, ...files.slice(1, -1).toReversed()]
	await run([
		tool('img2webp'),
		'-loop',
		'0',
		'-d',
		String(Math.round(1000 / FPS)),
		'-lossy',
		'-q',
		'70',
		...loop,
		'-o',
		path,
	])
	return loop.length
}

const SHEET_TS = [0, HAIR, ...R.range(1, SHEET_INTERVALS).map((i) => i / SHEET_INTERVALS), 1 - HAIR, 1]

const sheetOf = async (prepared: ReturnType<typeof prepareJob>, dir: string, path: string) => {
	const font = FONTS.find((x) => existsSync(x))
	if (!font) throw new Error(`no font for the sheet's labels at ${FONTS.join(' or ')}; add one's path to FONTS`)
	const files = await paintAll(prepared, SHEET_TS, dir, TILE_PX)
	await run([
		tool('magick'),
		'montage',
		'-background',
		PAGE_HEX,
		'-fill',
		TEXT_HEX,
		'-font',
		font,
		'-pointsize',
		'16',
		...SHEET_TS.flatMap((t, i) => ['-label', `t = ${labelOf(t)}`, files[i] ?? '']),
		// Few colors and no dither: the strokes are a ramp from the page, and dither's noise doubled the PNG
		'+dither',
		'-colors',
		'48',
		'-define',
		'png:compression-level=9',
		'-tile',
		`${SHEET_COLUMNS}x`,
		'-geometry',
		`${TILE_PX}x+6+6`,
		path,
	])
}

/** What flags each grid frame: an excess fold, overlap or tear (judged against the worse end, as `summarize` does), an open fill, a pop or end jump closing its interval */
const flagsOf = (result: ReturnType<typeof summarize>, steps: number) => {
	const [first, last] = [result.frames[0], result.frames.at(-1)]
	const pops = result.pops.map((pop) => ({
		at: Math.min(steps, Math.max(0, Math.ceil(pop.t * steps - 1e-9))),
		text: `pop ${fmt(pop.px, 1)} px (${pop.where})`,
	}))
	return (frame: BenchResult['frames'][number], i: number) => [
		...(['folds', 'overlaps', 'tears'] as const).filter(
			(kind) => i > 0 && i < steps && frame[kind] > Math.max(first?.[kind] ?? 0, last?.[kind] ?? 0),
		),
		...((frame.open ?? 0) > 0 ? ['open'] : []),
		...pops.filter((pop) => pop.at === i).map((pop) => pop.text),
	]
}

/**
 * Renders one blend as a looping WebP (there and back, dark page), a contact sheet PNG and a markdown table, written beside each other in `out`
 * - the frames are the bench's own: `frameAt` through `drawOnStage`, painted by `inkOf`'s model of the pen's strokes over the pen's dark page
 * - the table is `summarize`'s reading of the same grid: every flagged frame (neighbors with the same flags folded into one row, ranges for each metric), one in TABLE_EVERY otherwise, then each end's check
 * - scaffolding: a CLI verb for an agent or Justin to watch a blend, not the library's surface
 */
export const watch = async (job: BenchJob, out: string) => {
	const started = performance.now()
	mkdirSync(out, { recursive: true })
	const name = [job.from, job.to, job.strategy].map((x) => x.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-')).join('--')
	const [clipPath, sheetPath, tablePath] = ['.webp', '.png', '.md'].map((ext) => join(out, name + ext))
	if (!clipPath || !sheetPath || !tablePath) throw new Error('unreachable')
	const scratch = mkdtempSync(join(tmpdir(), 'watch-'))
	try {
		const prepared = prepareJob(job)
		const { frames, ends } = surveyJob(prepared, true)
		const result = summarize({ ...job, ms: 0, frames, pops: searchPops(prepared), ends })
		const [loop] = await Promise.all([clipOf(prepared, scratch, clipPath), sheetOf(prepared, scratch, sheetPath)])
		const flagsAt = flagsOf(result, job.steps)
		const flagged = frames.map(flagsAt)
		const shown = frames
			.map((frame, i) => ({ frame, i }))
			.filter(({ i }) => i % TABLE_EVERY === 0 || flagged[i]?.length)
		// Neighbors with the same flags are one run: a blend that overlaps for fifty frames is one line, not fifty
		const runs = shown.reduce<(typeof shown)[]>((acc, item) => {
			const last = acc.at(-1)?.at(-1)
			const key = flagged[item.i]?.join(', ')
			if (last && key && last.i + 1 === item.i && flagged[last.i]?.join(', ') === key) acc.at(-1)?.push(item)
			else acc.push([item])
			return acc
		}, [])
		const text = [
			`# ${job.from} → ${job.to}, ${job.strategy}`,
			'',
			`- verdict: ${result.clean ? 'clean' : `flagged (cost ${fmt(result.cost, 3)}: ${result.badFrames} bad frames, ${result.openFrames} open, ${result.pops.length} pops, ${result.seams} seams${result.shape.length ? `, past its shape limit: ${result.shape.join(', ')}` : ''})`}`,
			`- clip: ${clipPath} (${loop} frames at ${FPS} fps, there and back, ${kb(clipPath)})`,
			`- sheet: ${sheetPath} (t = ${SHEET_TS.map(labelOf).join(', ')}; ${kb(sheetPath)})`,
			`- stage ${prepared.size.join('×')}, ${job.steps} steps, view ${job.view.join(',')}, via ${job.via}; prepare ${fmt(prepared.prepareMs, 1)} ms`,
			`- flagged frames: ${
				shown
					.filter(({ i }) => flagged[i]?.length)
					.map(({ i }) => `${i}/${job.steps}`)
					.join(', ') || 'none'
			}`,
			'',
			table(
				[
					't',
					'folds',
					'overlaps',
					'tears',
					'coverage',
					'shown',
					'solidity',
					'size px before fit',
					'size px after fit',
					'open',
					'motion px',
					'ms',
					'flags',
				],
				runs.map((group) => {
					const fs = group.map(({ frame }) => frame)
					const span = (pick: (f: BenchResult['frames'][number]) => number | undefined, digits?: number) => {
						const xs = fs.map(pick).filter((x): x is number => x !== undefined && Number.isFinite(x))
						const [lo, hi] = [Math.min(...xs), Math.max(...xs)]
						return lo === hi || !xs.length
							? fmt(xs.length ? lo : undefined, digits)
							: `${fmt(lo, digits)}-${fmt(hi, digits)}`
					}
					return [
						span((f) => f.t, 3),
						span((f) => f.folds, 0),
						span((f) => f.overlaps, 0),
						span((f) => f.tears, 0),
						span((f) => f.coverage, 3),
						span((f) => f.shown, 3),
						span((f) => f.solidity, 3),
						span((f) => f.sizeBefore, 1),
						span((f) => f.sizeAfter, 1),
						span((f) => f.open ?? 0, 0),
						span((f) => f.motion, 2),
						span((f) => f.buildMs + f.drawMs, 1),
						flagged[group[0]?.i ?? 0]?.join(', ') || '·',
					]
				}),
			),
			'',
			table(
				['measure', 'ends span', 'excursion', 'at t'],
				SHAPE_MEASURES.map((measure) => {
					const [from, to] = [frames[0], frames.at(-1)].map((f) => (f ? measure.pick(f) : undefined))
					const found = excursionOf(frames, measure)
					const unit = measure.relative ? ' (share of the range top)' : ''
					return [
						measure.name,
						`${fmt(from, 3)} - ${fmt(to, 3)}`,
						found ? fmt(found.excursion, 3) + unit : '·',
						found ? fmt(found.t, 3) : '·',
					]
				}),
			),
			'',
			table(
				['end', 'stroke px', 'fit px', 'shape', 'ink', 'jumps'],
				ends.map((end, i) => [
					i ? 'to (t→1)' : 'from (t→0)',
					fmt(end.px),
					fmt(end.fit),
					fmt(end.shape, 1),
					fmt(end.ink, 3),
					endJumps(end) ? 'yes' : 'no',
				]),
			),
			'',
			`wall ${((performance.now() - started) / 1000).toFixed(1)} s`,
		].join('\n')
		writeFileSync(tablePath, `${text}\n`)
		return { text, clipPath, sheetPath, tablePath }
	} finally {
		rmSync(scratch, { recursive: true, force: true })
	}
}
