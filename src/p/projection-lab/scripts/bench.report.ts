import * as R from 'https://esm.sh/remeda'
import { readFileSync } from 'node:fs'
import { type PopPlace, pairKey, strategyLookup } from '../Board.status'
import { STRATEGY_KEYS } from '../components/GeoMap/GeoMap.interpolate'
import { PROJECTION_CATALOG, PROJECTION_FAMILIES } from '../components/GeoMap/GeoMap.projections'
import { type BenchResult, INK_POP, INK_SHAPE, POP_PX, benchResultSchema, canonical, endJumps } from './bench.measure'
import { shapeFailures } from './bench.shape'

const median = (xs: readonly number[]) => R.sortBy(xs, R.identity())[Math.floor(xs.length / 2)] ?? NaN
const quantile = (xs: readonly number[], q: number) =>
	R.sortBy(xs, R.identity())[Math.floor((xs.length - 1) * q)] ?? NaN
const percent = (part: number, whole: number) => `${Math.round((100 * part) / whole)}%`
const table = (header: readonly string[], rows: readonly (readonly (string | number)[])[]) =>
	[header, header.map(() => '---'), ...rows].map((row) => `| ${row.join(' | ')} |`).join('\n')

/** Interior frames judged against the worse end, so a map that tears or laps by design isn't charged for it; a shape measure leaving its ends' range by its limit fails too, a stroke pop under INK_POP is a seam, and an end's jump no stroke pop found counts as one; unsearched pops count as none, so cost is a floor */
export const summarize = (result: BenchResult) => {
	const { frames, ends } = result
	const [first, last] = [frames[0], frames.at(-1)]
	const interior = frames.slice(1, -1)
	const excess = (kind: 'folds' | 'overlaps' | 'tears') =>
		Math.max(0, ...interior.map((frame) => frame[kind] - Math.max(first?.[kind] ?? 0, last?.[kind] ?? 0)))
	// A pop sits where its settled interval reaches, since the search stops while the interval is still wide
	const near = (t: number, at: number, width: number) => Math.abs(t - at) < 1e-3 + width / 2
	const placeOf = (t: number, width = 0): PopPlace =>
		near(t, 0, width) ? 'start' : near(t, 1, width) ? 'end' : near(t, 0.5, width) ? 'middle' : 'inside'
	const placed = (result.pops ?? []).map((pop) => ({ ...pop, where: placeOf(pop.t, pop.width) }))
	const seen = placed.filter((pop) => (pop.ink ?? Infinity) >= INK_POP)
	const missed = ends
		.map((end, i) => ({ ...end, t: i, where: placeOf(i) }))
		.filter((end) => endJumps(end) && seen.every((pop) => pop.where !== end.where))
	const pops = [...seen, ...missed]
	const openFrames = frames.filter((frame) => (frame.open ?? 0) > 0).length
	const shape = shapeFailures(frames)
	const [folds, overlaps, tears] = [excess('folds'), excess('overlaps'), excess('tears')]
	const badFrames = interior.filter((frame) =>
		(['folds', 'overlaps', 'tears'] as const).some(
			(kind) => frame[kind] > Math.max(first?.[kind] ?? 0, last?.[kind] ?? 0),
		),
	).length
	const motion = frames.slice(1).map((x) => x.motion ?? NaN)
	return {
		...result,
		host: result.host ?? 'local',
		folds,
		overlaps,
		tears,
		pops,
		badFrames,
		seams: placed.length - seen.length,
		openFrames,
		shape,
		searched: result.pops !== null,
		clean:
			result.pops !== null &&
			!result.error &&
			!folds &&
			!overlaps &&
			!tears &&
			!pops.length &&
			!openFrames &&
			!shape.length,
		minCoverage: Math.min(...interior.map((x) => x.coverage)),
		meanCoverage: R.meanBy(interior, (x) => x.coverage),
		frameMs: interior.map((x) => x.buildMs + x.drawMs),
		/** Bad frames, frames with a fill left open, shape measures past their limit and pops, the largest pop's px breaking a tie */
		cost: result.error
			? Infinity
			: badFrames + openFrames + shape.length + pops.length + Math.max(0, ...pops.map((pop) => pop.px)) / 1000,
		/** √(n·Σ motion²): the px the tracked points travel, grown by any stall or rush, equal to the travel at constant speed */
		rmsTravel: Math.sqrt(motion.length * R.sumBy(motion, (x) => x * x)),
	}
}

export type Summary = ReturnType<typeof summarize>

/**
 * A pair's pick: the lowest cost; among those, every strategy within 10% of the smoothest motion; among those, the fastest frame within 15%; then the simplest
 * - the rule Justin's eye settled 6 ties by: Via, stalling then rushing or detouring through its middle map, travels 1.27-2.4× the direct strategies and lost every time; strategies within 4% of each other read alike, so the faster won
 * - returns the smoothest and fastest it measured against too, since those decide the pick as much as the pick itself
 * - one measuring an earlier one's motion to the bit draws as it does and drops out: Edge drawing as Raw does timed 16-21% faster run after it, and took Collignon and Foucaut ↔ Ginzburg IX from Raw
 */
export const pickOf = <T extends Pick<Summary, 'cost' | 'rmsTravel' | 'strategy'>>(
	tried: readonly T[],
	ms: (unit: T) => number,
) => {
	const fewest = Math.min(...tried.map((x) => x.cost))
	const tied = R.uniqueBy(
		R.sortBy(
			tried.filter((x) => x.cost === fewest),
			(x) => STRATEGY_KEYS.indexOf(x.strategy),
		),
		// No motion measured, nothing to match
		(x) => x.rmsTravel || x.strategy,
	)
	const smoothest = R.firstBy(tied, (x) => x.rmsTravel)
	const smooth = tied.filter((x) => !(x.rmsTravel > 1.1 * (smoothest?.rmsTravel ?? NaN)))
	const fastest = R.firstBy(smooth, ms)
	const pick = R.firstBy(
		smooth.filter((x) => !(ms(x) > 1.15 * (fastest ? ms(fastest) : NaN))),
		(x) => STRATEGY_KEYS.indexOf(x.strategy),
	)
	return { pick, smoothest, fastest }
}

/** Each pair's `pickOf`, frame ms per host, scaled by how much slower that host ran every strategy */
export const pickPerPair = <T extends Omit<Summary, 'frames'>>(units: readonly T[]) => {
	const measured = units.filter((x) => !x.error)
	const typicalMs = (group: readonly T[]) => R.median(group.flatMap((x) => x.frameMs)) ?? NaN
	const overall = R.mapValues(
		R.groupBy(measured, (x) => x.strategy),
		typicalMs,
	)
	const slowdown = R.mapValues(
		R.groupBy(measured, (x) => x.host),
		(group) =>
			R.median(
				R.entries(R.groupBy(group, (x) => x.strategy)).map(([key, runs]) => typicalMs(runs) / (overall[key] ?? NaN)),
			) ?? 1,
	)
	const ms = (x: T) => (R.median(x.frameMs) ?? NaN) / (slowdown[x.host] ?? 1)
	return R.mapValues(R.groupBy(measured, pairKey), (tried) => pickOf(tried, ms).pick)
}

export const report = (file: string) => {
	const strategiesBetween = strategyLookup()
	const units = readFileSync(file, 'utf8')
		.split('\n')
		.filter(Boolean)
		.flatMap((line) => canonical(benchResultSchema.parse(JSON.parse(line)), strategiesBetween) ?? [])
		.map(summarize)
	// A strategy's record is whole only where its pops were searched
	const byStrategy = R.groupBy(
		units.filter((x) => x.searched),
		(x) => x.strategy,
	)
	const strategies = R.sortBy(R.keys(byStrategy), [
		(key) => (byStrategy[key] ?? []).filter((x) => x.clean).length,
		'desc',
	])
	const measured = units.filter((x) => !x.error)
	const pairs = R.groupBy(units, pairKey)
	const best = pickPerPair(units)
	const familyOf = new Map(PROJECTION_CATALOG.map((x) => [x.name, x.family]))
	const hosts = R.unique(units.map((x) => x.host))
	const perHost = (timesOf: (unit: (typeof units)[number]) => readonly number[]) =>
		table(
			['Strategy', ...hosts],
			strategies.map((key) => [
				key,
				...hosts.map((host) => {
					const times = (byStrategy[key] ?? []).filter((x) => x.host === host).flatMap(timesOf)
					return times.length ? `${quantile(times, 0.5).toFixed(1)} / ${quantile(times, 0.95).toFixed(1)}` : '–'
				}),
			]),
		)
	console.log(
		[
			`${units.length} jobs, ${R.keys(pairs).length} pairs, ${units.length - measured.length} errors, ${units.filter((x) => !x.searched).length} with pops unsearched and left out below; steps ${units[0]?.steps}, depth ${units[0]?.depth}, pop ≥ ${POP_PX} px and ink ≥ ${INK_POP}, end fit ≥ ${POP_PX} px or shape ≥ ${INK_SHAPE}, ${R.sumBy(units, (x) => x.seams)} under it dismissed as seams`,
			'',
			'Share of pairs each strategy leaves clean (no excess fold, overlap or tear on any interior frame, no fill left open, no pop), and where it fails',
			table(
				[
					'Strategy',
					'Clean',
					'Folds',
					'Overlaps',
					'Tears',
					'Open fills',
					'Pops',
					'Min coverage',
					'Mean coverage',
					'Errors',
				],
				strategies.map((key) => {
					const group = byStrategy[key] ?? []
					const share = (failing: (x: (typeof group)[number]) => boolean) =>
						percent(group.filter(failing).length, group.length)
					const ok = group.filter((x) => !x.error)
					return [
						key,
						share((x) => x.clean),
						share((x) => x.folds > 0),
						share((x) => x.overlaps > 0),
						share((x) => x.tears > 0),
						share((x) => x.openFrames > 0),
						share((x) => x.pops.length > 0),
						median(ok.map((x) => x.minCoverage)).toFixed(2),
						median(ok.map((x) => x.meanCoverage)).toFixed(2),
						group.length - ok.length,
					]
				}),
			),
			'',
			'Pairs with a pop, by where it sits; px is the median of each popping pair’s largest',
			table(
				['Strategy', 'At t = 0', 'At t = 1', 'At t = ½', 'Elsewhere', 'Largest px'],
				strategies.map((key) => {
					const group = byStrategy[key] ?? []
					const at = (where: string) =>
						percent(group.filter((x) => x.pops.some((pop) => pop.where === where)).length, group.length)
					const largest = group.filter((x) => x.pops.length).map((x) => Math.max(...x.pops.map((pop) => pop.px)))
					return [
						key,
						at('start'),
						at('end'),
						at('middle'),
						at('inside'),
						largest.length ? median(largest).toFixed(1) : '–',
					]
				}),
			),
			'',
			'Frame time per interior frame (strategy build, fit, draw), ms, p50 / p95; compare within a host only',
			perHost((x) => x.frameMs),
			'',
			'Prepare time per job (reading the hold over t), ms, p50 / p95',
			perHost((x) => (x.prepareMs === undefined ? [] : [x.prepareMs])),
			'',
			`Best strategy per pair: ${R.values(best).filter((x) => x?.clean).length} of ${R.keys(pairs).length} pairs have a clean one`,
			table(
				['Strategy', 'Best for'],
				R.pipe(
					R.values(best),
					R.filter(R.isDefined),
					R.countBy((x) => x.strategy),
					R.entries(),
					R.sortBy([([, count]) => count, 'desc']),
					R.map(([key, count]) => [key, count]),
				),
			),
			'',
			'Pairs with a clean strategy, by family (rows from, columns to)',
			table(
				['From \\ to', ...PROJECTION_FAMILIES],
				PROJECTION_FAMILIES.map((from) => [
					from,
					...PROJECTION_FAMILIES.map((to) => {
						const cell = R.values(best).filter((x) => x && familyOf.get(x.from) === from && familyOf.get(x.to) === to)
						return cell.length ? `${cell.filter((x) => x?.clean).length}/${cell.length}` : '–'
					}),
				]),
			),
		].join('\n'),
	)
}
