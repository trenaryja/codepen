import * as R from 'https://esm.sh/remeda'
import { readFileSync } from 'node:fs'
import { pairKey, verdictsSchema } from '../Board.status'
import type { BenchResult } from './bench.measure'
import { type Summary, summarize } from './bench.report'
import { SHAPE_MEASURES, type ShapeMeasure, excursionOf } from './bench.shape'

/** The detectors a verdict is scored against, each reading one `summarize` field, a shape measure by its limit; an end jump is a pop at t = 0 or 1 */
const DETECTORS = {
	'end jump': (x: Summary) => x.pops.some((pop) => pop.where === 'start' || pop.where === 'end'),
	pop: (x: Summary) => x.pops.some((pop) => pop.where === 'middle' || pop.where === 'inside'),
	fold: (x: Summary) => x.folds > 0,
	overlap: (x: Summary) => x.overlaps > 0,
	tear: (x: Summary) => x.tears > 0,
	'open fill': (x: Summary) => x.openFrames > 0,
	...Object.fromEntries(
		SHAPE_MEASURES.filter((m) => m.limit !== undefined).map((m) => [m.name, (x: Summary) => x.shape.includes(m.name)]),
	),
}

/** The shape measures' excursions at each candidate threshold but the limit, which `DETECTORS` scores as the detector */
const SHAPE_DETECTORS = SHAPE_MEASURES.flatMap((measure) =>
	measure.thresholds
		.filter((threshold) => threshold !== measure.limit)
		.map((threshold) => ({
			name: `${measure.name} excursion ≥ ${threshold}${measure.relative ? ' of the range top' : ''}`,
			fires: (x: Summary) => (excursionOf(x.frames, measure)?.excursion ?? 0) >= threshold,
		})),
)

export const readVerdicts = (file: string) => {
	const { verdicts } = verdictsSchema.parse(JSON.parse(readFileSync(file, 'utf8')))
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
		x.folds ? `folds +${x.folds}` : '',
		x.overlaps ? `overlaps +${x.overlaps}` : '',
		x.tears ? `tears +${x.tears}` : '',
		x.openFrames ? `${x.openFrames} frames with a fill open` : '',
		...SHAPE_MEASURES.filter((m) => x.shape.includes(m.name)).map((m) => `${m.name} excursion ${excursionText(x, m)}`),
		...x.pops.map(
			(pop) => `pop ${pop.where} t=${pop.t.toFixed(3)} ${pop.px.toFixed(1)} px, ink ${(pop.ink ?? NaN).toFixed(2)}`,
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
			[...R.entries(DETECTORS).map(([name, fires]) => ({ name, fires })), ...SHAPE_DETECTORS].map(({ name, fires }) => [
				name,
				`${reds.filter((x) => fires(x.summary)).length}/${reds.length}`,
				`${greens.filter((x) => fires(x.summary)).length}/${greens.length}`,
			]),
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
