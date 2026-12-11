import * as R from 'https://esm.sh/remeda'
import { z } from 'https://esm.sh/zod'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pairKey, strategyLookup, verdictsSchema } from '../Board.status'
import { type BenchResult, benchResultSchema, canonical } from './bench.measure'
import { type Summary, WEIGHED, summarize } from './bench.report'
import { SHAPE_MEASURES, type ShapeMeasure, excursionOf } from './bench.shape'

/** The places a pop sits, by the detector that reads them: an end jump is a pop at t = 0 or 1 */
const ENDS = ['start', 'end']
const INSIDE = ['middle', 'inside']

/** Whether a blend has a pop at `places` reaching `ink` and `area` px²; an end an end check failed without a stroke pop counts at any */
const popping = (x: Summary, places: readonly string[], ink: number, area: number) =>
	x.allPops.some(
		(pop) => places.includes(pop.where) && (pop.ink ?? Infinity) >= ink && (pop.area ?? Infinity) >= area,
	) || x.missed.some((end) => places.includes(end.where))

/** The detectors a verdict is scored against, each reading one `summarize` field, a shape measure by its limit; an end jump is a pop at t = 0 or 1 */
const DETECTORS = {
	'end jump': (x: Summary) => popping(x, ENDS, WEIGHED.popInk.limit, WEIGHED.popArea.limit),
	pop: (x: Summary) => popping(x, INSIDE, WEIGHED.popInk.limit, WEIGHED.popArea.limit),
	fold: (x: Summary) => x.weighed.includes('fold'),
	overlap: (x: Summary) => x.weighed.includes('overlap'),
	tear: (x: Summary) => x.weighed.includes('tear'),
	'open fill': (x: Summary) => x.openFrames > 0,
	...Object.fromEntries(
		SHAPE_MEASURES.filter((m) => m.limit !== undefined).map((m) => [m.name, (x: Summary) => x.shape.includes(m.name)]),
	),
}

/** Each weighed measure at each candidate threshold but its limit, which `DETECTORS` scores as the detector: stage px² past the worse end for folds, overlaps and tears; ink change and changed px² for a pop at an end and inside */
const WEIGHED_DETECTORS = [
	...(['fold', 'overlap', 'tear'] as const).flatMap((kind) =>
		WEIGHED[kind].thresholds
			.filter((threshold) => threshold !== WEIGHED[kind].limit)
			.map((threshold) => ({
				name: `${kind} area ≥ ${threshold} px²`,
				fires: (x: Summary) => x[`${kind}Area`] >= threshold,
			})),
	),
	...(
		[
			['end jump', ENDS],
			['pop', INSIDE],
		] as const
	).flatMap(([name, places]) => [
		...WEIGHED.popInk.thresholds
			.filter((ink) => ink !== WEIGHED.popInk.limit)
			.map((ink) => ({
				name: `${name} ink ≥ ${ink}`,
				fires: (x: Summary) => popping(x, places, ink, WEIGHED.popArea.limit),
			})),
		...WEIGHED.popArea.thresholds
			.filter((area) => area !== WEIGHED.popArea.limit)
			.map((area) => ({
				name: `${name} changed area ≥ ${area} px²`,
				fires: (x: Summary) => popping(x, places, WEIGHED.popInk.limit, area),
			})),
	]),
]

/** The shape measures' excursions at each candidate threshold but the limit, which `DETECTORS` scores as the detector */
const SHAPE_DETECTORS = SHAPE_MEASURES.flatMap((measure) =>
	measure.thresholds
		.filter((threshold) => threshold !== measure.limit)
		.map((threshold) => ({
			name: `${measure.name} excursion ≥ ${threshold}${measure.relative ? ' of the range top' : ''}`,
			fires: (x: Summary) => (excursionOf(x.frames, measure)?.excursion ?? 0) >= threshold,
		})),
)

/** A refusal the caller can act on: the message to stderr, exit 1 */
export function refuse(message: string): never {
	console.error(message)
	process.exit(1)
}

const causeOf = (error: unknown) => {
	const issue = error instanceof z.ZodError ? error.issues[0] : undefined
	return issue
		? `${issue.path.join('.') || 'the value'}: ${issue.message}`
		: error instanceof Error
			? error.message
			: String(error)
}

type FileKind = { what: string; repair: string }

const readText = (file: string, kind: FileKind) => {
	try {
		return readFileSync(file, 'utf8')
	} catch (error) {
		refuse(`${file} is not ${kind.what}: ${causeOf(error)}. ${kind.repair}`)
	}
}

const parseText = <T extends z.ZodType>(place: string, text: string, schema: T, kind: FileKind): z.infer<T> => {
	try {
		return schema.parse(JSON.parse(text))
	} catch (error) {
		refuse(`${place} is not ${kind.what}: ${causeOf(error)}. ${kind.repair}`)
	}
}

/** Every file a verb reads parses through `parseFile` (one JSON value) or `parseLines` (one per non-empty line, a line at a time), each refusing with `file` or `file:line`, the field or syntax that failed, and the repair */
export const parseFile = <T extends z.ZodType>(file: string, schema: T, kind: FileKind) =>
	parseText(file, readText(file, kind), schema, kind)

export function* parseLines<T extends z.ZodType>(file: string, schema: T, kind: FileKind): Generator<z.infer<T>> {
	for (const [index, line] of readText(file, kind).split('\n').entries())
		if (line) yield parseText(`${file}:${index + 1}`, line, schema, kind)
}

/** One result at a time, as its pair's board cell takes it, so a full matrix's file never sits parsed in memory whole */
export function* readResults(file: string) {
	const strategiesBetween = strategyLookup()
	const kind = {
		what: 'a results file',
		repair: 'pass --out a file this verb wrote (JSON lines of results), or a path that does not exist yet to start one',
	}
	for (const parsed of parseLines(file, benchResultSchema, kind)) {
		const result = canonical(parsed, strategiesBetween)
		if (result) yield result
	}
}

/** The verdicts file in the main checkout, which a worktree reads by this path since the file is gitignored */
export const mainVerdicts = (root: string) => {
	const common = Bun.spawnSync(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root })
	return join(common.stdout.toString().trim(), '..', 'src/p/projection-lab/verdicts.local.json')
}

export const readVerdicts = (file: string) => {
	const { verdicts } = parseFile(file, verdictsSchema, {
		what: 'a verdicts file',
		repair: 'pass --verdicts the JSON file the pen saves, an object with a verdicts record',
	})
	return R.entries(verdicts).map(([key, verdict]) => {
		const [from = '', to = ''] = key.split(' → ', 2)
		return { key, from, to, ...verdict }
	})
}
export type Judged = ReturnType<typeof readVerdicts>[number]

/** The glossary entries in vision.md whose bold name a verdict's note mentions, as their one-line definitions */
const glossaryFor = (note: string, vision: string) =>
	vision
		.split('\n')
		.filter((line) => {
			const name = /^- \*\*([^*]+)\*\*/.exec(line)?.[1]
			return name && note.toLowerCase().includes(name.toLowerCase())
		})
		.map((line) => line.slice(2))
		.join(' / ')

/** A measure's excursion with its t */
const excursionText = (x: Summary, measure: ShapeMeasure) => {
	const found = excursionOf(x.frames, measure)
	return found ? `${found.excursion.toFixed(3)} at t=${found.t.toFixed(3)}` : '·'
}

const reasonOf = (x: Summary) =>
	[
		x.error ? `error: ${x.error}` : '',
		x.weighed.includes('fold') ? `folds +${x.folds} (${x.foldArea.toFixed(0)} px²)` : '',
		x.weighed.includes('overlap') ? `overlaps +${x.overlaps} (${x.overlapArea.toFixed(0)} px²)` : '',
		x.weighed.includes('tear') ? `tears +${x.tears} (${x.tearArea.toFixed(0)} px²)` : '',
		x.openFrames ? `${x.openFrames} frames with a fill open` : '',
		...SHAPE_MEASURES.filter((m) => x.shape.includes(m.name)).map((m) => `${m.name} excursion ${excursionText(x, m)}`),
		...x.pops.map(
			(pop) =>
				`pop ${pop.where} t=${pop.t.toFixed(3)} ${pop.px.toFixed(1)} px, ink ${(pop.ink ?? NaN).toFixed(2)}, ${('area' in pop ? (pop.area ?? NaN) : NaN).toFixed(0)} px² changed`,
		),
		x.searched ? '' : 'pops unsearched (another detector had already failed it)',
	]
		.filter(Boolean)
		.join('; ')

/** Each shape measure's excursion, as one line */
const excursionsOf = (x: Summary) => SHAPE_MEASURES.map((m) => `${m.name} ${excursionText(x, m)}`).join(', ')

const row = (cells: readonly (string | number)[]) => `| ${cells.join(' | ')} |`
const table = (header: readonly string[], rows: readonly (readonly (string | number)[])[]) =>
	[row(header), row(header.map(() => '---')), ...rows.map(row)].join('\n')

/**
 * Each verdict scored against the bench's check of the pair and strategy it judged, as markdown
 * - clean is `summarize`'s: no excess fold, overlap or tear, no open fill, no pop, no shape measure past its limit; a pair with an error or no result is listed apart and left out of the counts
 */
export const verdictsReport = ({
	judged,
	results,
	keyOf,
	wall,
	vision,
}: {
	judged: readonly Judged[]
	results: ReadonlyMap<string, BenchResult>
	keyOf: (pair: Judged) => string
	wall: { ms: number; cpuMs: number }
	vision: string
}) => {
	const scored = judged.map((verdict) => {
		const result = results.get(keyOf(verdict))
		return { verdict, summary: result && !result.error ? summarize(result) : undefined, result }
	})
	const measured = R.filter(scored, (x): x is typeof x & { summary: Summary } => !!x.summary)
	const unmeasured = scored.filter((x) => !x.summary)
	const count = (color: string, clean: boolean) =>
		measured.filter((x) => x.verdict.color === color && x.summary.clean === clean).length
	const unsearched = measured.filter((x) => !x.summary.searched).length
	const unshaped = measured.filter((x) => SHAPE_MEASURES.every((m) => !excursionOf(x.summary.frames, m))).length
	const disagreements = measured.filter((x) => (x.verdict.color === 'green') !== x.summary.clean)
	const reds = measured.filter((x) => x.verdict.color === 'red')
	const greens = measured.filter((x) => x.verdict.color === 'green')
	return [
		`${measured.length} of ${judged.length} verdicts measured, ${disagreements.length} disagree; wall time ${(wall.ms / 1000).toFixed(0)} s this run, ${(wall.cpuMs / 1000).toFixed(0)} cpu s over all results`,
		'',
		table(
			['verdict', 'clean', 'not clean'],
			[
				['green', count('green', true), count('green', false)],
				['red', count('red', true), count('red', false)],
			],
		),
		'',
		'## Per detector',
		'',
		table(
			['detector', 'reds caught', 'greens wrongly failed'],
			[...R.entries(DETECTORS).map(([name, fires]) => ({ name, fires })), ...WEIGHED_DETECTORS, ...SHAPE_DETECTORS].map(
				({ name, fires }) => [
					name,
					`${reds.filter((x) => fires(x.summary)).length}/${reds.length}`,
					`${greens.filter((x) => fires(x.summary)).length}/${greens.length}`,
				],
			),
		),
		...(unshaped
			? [
					'',
					`${unshaped} of ${measured.length} carry no shape excursion (an end jumped and the grid was skipped, or the run predates the measures): the excursion rows count only the rest`,
				]
			: []),
		...(unsearched
			? [
					'',
					`${unsearched} of ${measured.length} have pops unsearched, another detector having failed them first: the end jump and pop rows count only the searched`,
				]
			: []),
		'',
		'## Disagreements',
		'',
		...(disagreements.length
			? R.sortBy(
					disagreements,
					(x) => x.verdict.color,
					(x) => x.verdict.key,
				).flatMap(({ verdict, summary }) => [
					`- ${verdict.color === 'green' ? 'GREEN, not clean' : 'RED, clean'}: ${pairKey(verdict)} · ${verdict.strategy}${verdict.note ? ` · note: ${verdict.note}` : ''}`,
					`  - ${verdict.color === 'green' ? reasonOf(summary) : `no detector fires; excursions: ${excursionsOf(summary)}`}`,
					...(glossaryFor(verdict.note, vision) ? [`  - glossary: ${glossaryFor(verdict.note, vision)}`] : []),
				])
			: ['none']),
		'',
		'## Not measured',
		'',
		...(unmeasured.length
			? unmeasured.map(
					({ verdict, result }) =>
						`- ${verdict.color}: ${verdict.key} · ${verdict.strategy}: ${result?.error ?? 'no result (the strategy does not apply between these ends, or the run has not reached it)'}`,
				)
			: ['none']),
	].join('\n')
}
