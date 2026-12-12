import * as R from 'https://esm.sh/remeda'
import { type PopPlace, pairKey } from '../Board.status'
import { STRATEGY_KEYS } from '../components/GeoMap/GeoMap.interpolate'
import { PROJECTION_CATALOG, PROJECTION_FAMILIES } from '../components/GeoMap/GeoMap.projections'
import { type BenchResult, INK_SHAPE, POP_PX, endJumps } from './bench.measure'
import { readResults } from './bench.parse'
import { SHAPE_MEASURES, excursionOf, shapeFailures } from './bench.shape'

const median = (xs: readonly number[]) => R.sortBy(xs, R.identity())[Math.floor(xs.length / 2)] ?? NaN
const quantile = (xs: readonly number[], q: number) =>
	R.sortBy(xs, R.identity())[Math.floor((xs.length - 1) * q)] ?? NaN
const percent = (part: number, whole: number) => `${Math.round((100 * part) / whole)}%`
const table = (header: readonly string[], rows: readonly (readonly (string | number)[])[]) =>
	[header, header.map(() => '---'), ...rows].map((row) => `| ${row.join(' | ')} |`).join('\n')

/**
 * What a blend's folds, overlaps, tears and pops must reach to fail it: stage px² past the worse end for a fold, overlap or tear (a frame counts only where its count also passes the worse end's), ink change and changed px² for a pop
 * - `thresholds`: the candidates the verdicts verb scores; `limit`: the one in use, scored as the detector itself; a pop needs both its ink and its area
 * - the verdicts verb scores each of these against the 179 verdicts, reds caught / greens wrongly failed; the scores below were read from it at the time each limit was set:
 * - fold, 1000 px²: 0/11, 0/168 (any: 0/11, 4/168; 300: 0/11, 2/168); no red folds, so the limit sits just above the greens' largest, 914
 * - overlap, 3000 px²: 0/11, 3/168 (any: 1/11, 8/168; 300: 1/11, 7/168; 1000: 0/11, 5/168); the red Satellite (vertical perspective) → Craster parabolic (Both) laps 433 px² and stays caught by its pops, solidity and land share
 * - tear: the limit stays 0 and the verdicts verb scores it at 0 of the reds and none of the greens since a tear counts only where the arc the clip draws jumps (8da7b76); read its scores there, not here
 * - pop ink 0.1: 1/11, 4/168 inside, 3/11, 0/168 at an end (0.05: 3/168 at an end, 6/168 inside); under it a stroke pop is a seam, among them three greens' 12 px pop at an end, ink 0.05
 * - pop area, any: scores alike at every threshold from 1 to 3000 px², so none is set; the 0.26-ink pops of 247000-294000 px² it can't tell from the red's 130000-242000
 * - not lowered, left failing for the user: the 0.26-ink pops (Ginzburg IX and Wagner IV → Interrupted sinusoidal, Ginzburg IX → Interrupted Mollweide hemispheres, all Both before); ink 0.3 would pass them and still catch the red's 0.30 pop, 0.04 over the greens' on one red
 */
export const WEIGHED = {
	fold: { thresholds: [1, 10, 30, 100, 300, 1000, 3000], limit: 1000 },
	overlap: { thresholds: [1, 10, 30, 100, 300, 1000, 3000], limit: 3000 },
	tear: { thresholds: [1, 10, 30, 100, 300, 1000, 3000], limit: 0 },
	popInk: { thresholds: [0.02, 0.05, 0.1, 0.2, 0.3, 0.5], limit: 0.1 },
	popArea: { thresholds: [1, 10, 30, 100, 300, 1000, 3000], limit: 0 },
}

/** The frame field each count's area is in */
const AREA_OF = { folds: 'foldArea', overlaps: 'overlapArea', tears: 'tearArea' } as const

/**
 * Each interior frame's `kind` beyond the worse end's: its stage px² past the worse end's where its count also passes the worse end's, else 0
 * - a run before areas were measured has its count beyond stand for unbounded area
 * - the count gates since area alone charged a frame for a bigger stripe or lobe than an end's with as many of them: Ginzburg IX → Cox (Raw) tore as often as both ends, 13857 px² more
 */
const excessesOf = (frames: BenchResult['frames'], kind: 'folds' | 'overlaps' | 'tears') => {
	const area = AREA_OF[kind]
	const measured = frames.every((frame) => frame[area] !== undefined)
	const [first, last] = [frames[0], frames.at(-1)]
	const worse = Math.max(first?.[kind] ?? 0, last?.[kind] ?? 0)
	const worseArea = Math.max(first?.[area] ?? 0, last?.[area] ?? 0)
	return frames
		.slice(1, -1)
		.map((frame) => (frame[kind] <= worse ? 0 : measured ? Math.max(0, (frame[area] ?? 0) - worseArea) : Infinity))
}
/** Whether an excess fails against its limit: any at all when the limit is 0 */
const exceeds = (beyond: number, limit: number) => beyond > 0 && beyond >= limit

const ZOOM_RATE = SHAPE_MEASURES.find((measure) => measure.name === 'zoom rate')

/** Interior frames judged against the worse end, so a map that tears or laps by design isn't charged for it; a shape measure leaving its ends' range by its limit fails too, a stroke pop under WEIGHED's ink and area is a seam, and an end's jump no stroke pop found counts as one; unsearched pops count as none, so cost is a floor */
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
	const seen = placed.filter(
		(pop) => (pop.ink ?? Infinity) >= WEIGHED.popInk.limit && (pop.area ?? Infinity) >= WEIGHED.popArea.limit,
	)
	const missed = ends
		.map((end, i) => ({ ...end, t: i, where: placeOf(i) }))
		.filter((end) => endJumps(end) && seen.every((pop) => pop.where !== end.where))
	const pops = [...seen, ...missed]
	const openFrames = frames.filter((frame) => (frame.open ?? 0) > 0).length
	const shape = shapeFailures(frames)
	const zoom = ZOOM_RATE && excursionOf(frames, ZOOM_RATE)
	const excesses = {
		fold: excessesOf(frames, 'folds'),
		overlap: excessesOf(frames, 'overlaps'),
		tear: excessesOf(frames, 'tears'),
	}
	const weighed = (['fold', 'overlap', 'tear'] as const).filter((kind) =>
		excesses[kind].some((beyond) => exceeds(beyond, WEIGHED[kind].limit)),
	)
	const badFrames = interior.filter((_, i) =>
		(['fold', 'overlap', 'tear'] as const).some((kind) => exceeds(excesses[kind][i] ?? 0, WEIGHED[kind].limit)),
	).length
	const motion = frames.slice(1).map((x) => x.motion ?? NaN)
	return {
		...result,
		host: result.host ?? 'local',
		/** The most folds, overlaps and tears an interior frame counts past the worse end */
		folds: excess('folds'),
		overlaps: excess('overlaps'),
		tears: excess('tears'),
		/** The worst interior frame's px² past the worse end, each kind */
		foldArea: Math.max(0, ...excesses.fold),
		overlapArea: Math.max(0, ...excesses.overlap),
		tearArea: Math.max(0, ...excesses.tear),
		/** The kinds past their limit */
		weighed,
		pops,
		/** Every pop the search found, those under the limits too, and the ends whose jump no stroke pop found */
		allPops: placed,
		missed,
		badFrames,
		seams: placed.length - seen.length,
		openFrames,
		shape,
		/** The fastest zoom of the size after fit, in log size per t, and the t it falls at: a smoothness cost for ranking clean strategies, no limit on it (see `SHAPE_MEASURES`); undefined where the size path is unread */
		zoomRate: zoom?.excursion,
		zoomAt: zoom?.t,
		searched: result.pops !== null,
		clean: result.pops !== null && !result.error && !weighed.length && !pops.length && !openFrames && !shape.length,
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
	const units = [...readResults(file)].map(summarize)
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
			`${units.length} jobs, ${R.keys(pairs).length} pairs, ${units.length - measured.length} errors, ${units.filter((x) => !x.searched).length} with pops unsearched and left out below; steps ${units[0]?.steps}, depth ${units[0]?.depth}, pop ≥ ${POP_PX} px and ink ≥ ${WEIGHED.popInk.limit}, end fit ≥ ${POP_PX} px or shape ≥ ${INK_SHAPE}, ${R.sumBy(units, (x) => x.seams)} under it dismissed as seams`,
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
						share((x) => x.weighed.includes('fold')),
						share((x) => x.weighed.includes('overlap')),
						share((x) => x.weighed.includes('tear')),
						share((x) => x.openFrames > 0),
						share((x) => x.pops.length > 0),
						median(ok.map((x) => x.minCoverage)).toFixed(2),
						median(ok.map((x) => x.meanCoverage)).toFixed(2),
						group.length - ok.length,
					]
				}),
			),
			'',
			'Peak zoom rate of the size after fit (log size per t, the fastest step), over the clean pairs each strategy has: median / p95 / max, and the share of them peaking at an end (t under 0.1 or over 0.9)',
			table(
				['Strategy', 'Median', 'p95', 'Max', 'At an end'],
				strategies.map((key) => {
					const zooms = (byStrategy[key] ?? []).filter((x) => x.clean && x.zoomRate !== undefined)
					const rates = zooms.map((x) => x.zoomRate ?? NaN)
					return [
						key,
						rates.length ? median(rates).toFixed(2) : '–',
						rates.length ? quantile(rates, 0.95).toFixed(2) : '–',
						rates.length ? Math.max(...rates).toFixed(2) : '–',
						zooms.length
							? percent(zooms.filter((x) => (x.zoomAt ?? 0.5) < 0.1 || (x.zoomAt ?? 0.5) > 0.9).length, zooms.length)
							: '–',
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
