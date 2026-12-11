import * as R from 'https://esm.sh/remeda'
import { diagnoseProjection } from '../components/GeoMap/GeoMap.diagnose'
import { type EndFrames, endFrames, prepareJob, searchPops, surveyJob } from './bench.measure'
import { KINDS, type Meter, meterOf } from './bench.meter'
import { type PairJob, jobsOf } from './bench.pair'

/** The check's stages in the order a job meets them */
const STAGES = [
	['prepare', 'the strategy reading both projections, and the hold timed on two draws'],
	['frame build', "the grid frames' projections built (`buildMs`)"],
	['draw', 'the grid frames fitted and drawn (`drawMs`)'],
	['diagnosis', 'folds, overlaps, tears and coverage read on each grid frame'],
	[
		'ink and end checks',
		"what is left of the survey once build, draw and diagnosis are taken out: both ends and their depths built, drawn, sampled and inked, and each grid frame's tracked-point motion",
	],
	['pop bisection', 'every grid interval bisected, on each job whose ends held'],
] as const
type Stage = (typeof STAGES)[number][0]

/** The two stages the meter splits, and what each kind of work is: `other` is what the stage spends outside every metered kind */
const SPLIT = ['ink and end checks', 'pop bisection'] as const
const PARTS = [...KINDS, 'other'] as const
type Part = (typeof PARTS)[number]
const PART_NAMES: Record<Part, string> = {
	build: 'projection build',
	draw: 'draw',
	sample: 'stroke sampling',
	compare: 'stroke compare',
	raster: 'raster compare',
	other: 'other',
}
type Split = Record<(typeof SPLIT)[number], Record<Part, number>>

const ms = (value: number) => value.toFixed(value >= 100 ? 0 : 1)
/** Each stage's value, from `of` */
const perStage = (of: (name: Stage) => number) => ({
	prepare: of('prepare'),
	'frame build': of('frame build'),
	draw: of('draw'),
	diagnosis: of('diagnosis'),
	'ink and end checks': of('ink and end checks'),
	'pop bisection': of('pop bisection'),
})
const row = (cells: readonly (string | number)[]) => `| ${cells.join(' | ')} |`

/** One job's wall time per stage; the survey reports its own diagnoses, and the remainder after build, draw and diagnosis is what it leaves */
const profileJob = (job: ReturnType<typeof jobsOf>[number], ends: EndFrames) => {
	const meter = ends.meter ?? meterOf()
	const [prepared, prepare] = timed(() => prepareJob(job, ends))
	const since = (from: Meter): Meter => ({
		build: meter.build - from.build,
		draw: meter.draw - from.draw,
		sample: meter.sample - from.sample,
		compare: meter.compare - from.compare,
		raster: meter.raster - from.raster,
	})
	const beforeSurvey = { ...meter }
	let diagnosis = 0
	const [survey, surveyed] = timed(() =>
		surveyJob(prepared, false, (projection) => {
			const [read, took] = timed(() => diagnoseProjection(projection))
			diagnosis += took
			return read
		}),
	)
	const build = R.sumBy(survey.frames, (x) => x.buildMs)
	const draw = R.sumBy(survey.frames, (x) => x.drawMs)
	const surveyMeter = since(beforeSurvey)
	const beforePops = { ...meter }
	// A job whose end jumped has its pops decided already, as the check leaves it
	const [, pops] = timed(() => (survey.pops ? [] : searchPops(prepared)))
	const popMeter = since(beforePops)
	const inkTime = surveyed - build - draw - diagnosis
	// The grid frames' build and draw are the stages above, so the survey's metered build and draw lose them
	const inked = { ...surveyMeter, build: surveyMeter.build - build, draw: surveyMeter.draw - draw }
	const parts = (of: Meter, stage: number): Record<Part, number> => ({ ...of, other: stage - R.sum(Object.values(of)) })
	const split: Split = { 'ink and end checks': parts(inked, inkTime), 'pop bisection': parts(popMeter, pops) }
	const stages: Record<Stage, number> = {
		prepare,
		'frame build': build,
		draw,
		diagnosis,
		'ink and end checks': inkTime,
		'pop bisection': pops,
	}
	return { stages, split, skipped: survey.frames.length === 0 }
}

const timed = <T>(f: () => T) => {
	const start = performance.now()
	const value = f()
	return [value, performance.now() - start] as const
}

/**
 * Where the check spends its time, as markdown: per pair and over all, each stage's wall time and share of the total
 * - `startMs`: the process's time before this call, module loading and the catalog included; a row of the all-pairs table only
 * - each pair's strategies all run in full, pops searched on every one whose ends held: `measurePair` searches them only where a pick hinges on them, so the share of `pop bisection` here is its ceiling
 */
export const profile = (pairs: readonly PairJob[], startMs: number) => {
	const total = perStage(() => 0)
	const totalSplit = splitOf(() => 0)
	const lines: string[] = []
	let skipped = 0
	let jobs = 0
	let hits = 0
	for (const pair of pairs) {
		// As `measurePair` holds them: the end a turn rests in drawn once over the pair's jobs
		const ends = endFrames(meterOf())
		const each = jobsOf(pair).map((job) => profileJob(job, ends))
		const sums = perStage((name) => R.sumBy(each, (x) => x.stages[name]))
		hits += ends.hits
		skipped += each.filter((x) => x.skipped).length
		jobs += each.length
		for (const [name] of STAGES) total[name] += sums[name]
		const split = splitOf((stage, part) => R.sumBy(each, (x) => x.split[stage][part]))
		for (const stage of SPLIT) for (const part of PARTS) totalSplit[stage][part] += split[stage][part]
		lines.push(...section(`${pair.from} → ${pair.to}`, `${pair.strategies.length} strategies`, { sums, split }))
	}
	const all = section(
		'All pairs',
		`${pairs.length} pairs, ${jobs} jobs (${skipped} skipped their grid on an end jump), ${hits} end draws shared between jobs`,
		{ sums: total, split: totalSplit, startMs },
	)
	const legend = [
		'- process start: the process up to its first pair, module loading and the catalog included',
		...STAGES.map(([name, what]) => `- ${name}: ${what}`),
		"- inside a stage: wall time by kind of work, each call timed at its outermost; projection build is `draw(t)`, draw the stage fit and drawing, stroke sampling `sampleDrawing`, stroke compare the pop search's Hausdorff reads, raster compare the ink rasterized and compared (`inkOf`, `changedRegion`, `inkChange`, the stroke-moved reads, the shape line-up, the grid frames' land share), other what no kind covers",
	]
	return [...all, ...lines, ...legend].join('\n')
}

const share = (part: number, whole: number) => `${((100 * part) / (whole || 1)).toFixed(1)}%`

/** Each part's value, from `of` */
const byPart = (of: (part: Part) => number): Record<Part, number> => ({
	build: of('build'),
	draw: of('draw'),
	sample: of('sample'),
	compare: of('compare'),
	raster: of('raster'),
	other: of('other'),
})
const splitOf = (of: (stage: (typeof SPLIT)[number], part: Part) => number): Split => ({
	'ink and end checks': byPart((part) => of('ink and end checks', part)),
	'pop bisection': byPart((part) => of('pop bisection', part)),
})

/** `startMs`: a row of the process's own start, which a single pair has no share of */
const section = (
	title: string,
	note: string,
	{ sums, split, startMs }: { sums: Record<Stage, number>; split: Split; startMs?: number },
) => {
	const whole = R.sum(Object.values(sums)) + (startMs ?? 0)
	return [
		`## ${title}`,
		note,
		'',
		row(['stage', 'ms', 'share']),
		row(['---', '---', '---']),
		...(startMs === undefined ? [] : [row(['process start', ms(startMs), share(startMs, whole)])]),
		...STAGES.map(([name]) => row([name, ms(sums[name]), share(sums[name], whole)])),
		row(['total', ms(whole), '100.0%']),
		'',
		row(['inside a stage', 'ms', 'share of total', 'share of stage']),
		row(['---', '---', '---', '---']),
		...SPLIT.flatMap((stage) =>
			PARTS.map((part) =>
				row([
					`${stage}: ${PART_NAMES[part]}`,
					ms(split[stage][part]),
					share(split[stage][part], whole),
					share(split[stage][part], sums[stage]),
				]),
			),
		),
		'',
	]
}
