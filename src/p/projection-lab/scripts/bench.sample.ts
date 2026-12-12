import * as R from 'https://esm.sh/remeda'
import { z } from 'https://esm.sh/zod'
import {
	PROJECTION_CATALOG,
	type ProjectionEntry,
	resolveProjectionEntry,
} from '../components/GeoMap/GeoMap.projections'
import { type BenchResult, INK_SHAPE, POP_PX, endJumps } from './bench.measure'
import { parseFile } from './bench.parse'
import { WEIGHED, pickOf, summarize } from './bench.report'
import { SHAPE_MEASURES, excursionOf } from './bench.shape'
import { FAR_PX } from './bench.strokes'

/** How a projection opens the sphere, limited or not, read from its entry and never from its name or family */
const classOf = ({ cut, limited }: ProjectionEntry) =>
	`${[cut.rim === undefined ? '' : 'rim', cut.seams ? 'seams' : ''].filter(Boolean).join('+') || 'antimeridian'}${limited ? ' limited' : ''}`

const sameAspect = (a: ProjectionEntry['aspect'], b: ProjectionEntry['aspect']) =>
	a.every((x, i) => Math.abs(x - (b[i] ?? NaN)) < 1e-6)

/** Every unordered pair of the catalog by trait class: the class is the unordered two ends' classes (`classOf`) and whether their aspects are equal */
const catalogClasses = () => {
	const built = new Map<string, ProjectionEntry>()
	const entries = PROJECTION_CATALOG.map((x) => resolveProjectionEntry(x.name, built))
	const byClass = new Map<string, { from: string; to: string; traits: string; hash: number }[]>()
	for (const [i, from] of entries.entries())
		for (const to of entries.slice(i + 1)) {
			const traits = `${[classOf(from), classOf(to)].toSorted().join(' × ')} · aspects ${sameAspect(from.aspect, to.aspect) ? 'equal' : 'differ'}`
			const pairs = byClass.get(traits) ?? []
			pairs.push({ from: from.name, to: to.name, traits, hash: Bun.hash.crc32(`${from.name}|${to.name}`) })
			byClass.set(traits, pairs)
		}
	return byClass
}

/**
 * The `perClass` pairs of each trait class, in catalog order, the same pairs on every run
 * - every class the catalog has is covered, none it lacks invented
 * - a class's pairs are those with the lowest crc32 of their names, so a rerun draws them again and a new projection moves a pair only where it makes a lower hash in its class; `perClass` 1 draws the first of them, a class with fewer pairs gives what it has
 */
export const samplePairs = (classes = Infinity, perClass = 1) =>
	// The first `classes` by the hash of the class, so a part of the sample is the same part every run
	R.pipe(
		catalogClasses().entries().toArray(),
		R.sortBy(([traits]) => Bun.hash.crc32(traits)),
		R.take(classes),
		R.sortBy(([traits]) => traits),
		R.flatMap(([, pairs]) =>
			R.pipe(
				pairs,
				R.sortBy((x) => x.hash),
				R.take(perClass),
			),
		),
		R.map(({ hash: _, ...pair }) => pair),
	)

const triedSchema = z.object({
	clean: z.boolean(),
	/** Whether its pops were searched; a strategy another had already failed the pick over is left unsearched and reads unclean */
	searched: z.boolean().default(true),
	cost: z.number().nullable(),
	ms: z.number().nullable(),
})
/** A sample run kept for the next to diff against: per pair, its traits, its pick and each strategy's record */
export const savedSampleSchema = z.object({
	at: z.string(),
	steps: z.number(),
	depth: z.number(),
	pairs: z.record(
		z.string(),
		z.object({
			traits: z.string(),
			ms: z.number(),
			pick: z.string().nullable(),
			clean: z.boolean(),
			/** What the pick fails on, empty for a pass; absent from runs before it was kept */
			fails: z.array(z.string()).default([]),
			tried: z.record(z.string(), triedSchema),
		}),
	),
})
export type SavedSample = z.infer<typeof savedSampleSchema>

/** An earlier sample run's file, refused with its path and cause when it is not one */
export const readSavedSample = (file: string) =>
	parseFile(file, savedSampleSchema, {
		what: 'a saved sample',
		repair: 'pass --against a file an earlier sample run wrote with --out',
	})

/** What a strategy's run fails on, by name: its error, the kinds past their limit, pops, open fills and shape measures */
const failsOf = (unit: ReturnType<typeof summarize>) =>
	[
		unit.error ? `error ${unit.error.slice(0, 80).split('\n', 1)[0]}` : '',
		...unit.weighed,
		unit.pops.length ? `${unit.pops.length} pop${unit.pops.length > 1 ? 's' : ''}` : '',
		unit.openFrames ? `${unit.openFrames} open fill${unit.openFrames > 1 ? 's' : ''}` : '',
		...unit.shape,
		unit.searched ? '' : 'unsearched',
	].filter(Boolean)

/** A run's results as a saved sample, a pair passing when its pick is clean */
export const savedOf = (
	results: readonly BenchResult[],
	traitsOf: ReadonlyMap<string, string>,
	options: { steps: number; depth: number },
): SavedSample => {
	const pairs = R.groupBy(results.map(summarize), (x) => `${x.from} → ${x.to}`)
	return {
		at: new Date().toISOString(),
		...options,
		pairs: R.mapValues(pairs, (units, key) => {
			const measured = units.filter((x) => !x.error)
			const { pick } = pickOf(measured, (x) => R.median(x.frameMs) ?? NaN)
			const best = pick ?? R.first(units)
			return {
				traits: traitsOf.get(key) ?? '',
				ms: R.sumBy(units, (x) => x.ms),
				pick: pick?.strategy ?? null,
				clean: pick?.clean ?? false,
				fails: pick?.clean ? [] : failsOf(best),
				tried: Object.fromEntries(
					units.map((x) => [
						x.strategy,
						{
							clean: x.clean,
							searched: x.searched,
							cost: Number.isFinite(x.cost) ? x.cost : null,
							ms: x.error ? null : (R.median(x.frameMs) ?? null),
						},
					]),
				),
			}
		}),
	}
}

const percentOf = (part: number, whole: number) => (whole ? `${Math.round((100 * part) / whole)}%` : '–')
const row = (cells: readonly (string | number)[]) => `| ${cells.join(' | ')} |`
const fixed = (value: number | null | undefined) => (value == null || Number.isNaN(value) ? '–' : value.toFixed(1))
const pickMs = (pair: SavedSample['pairs'][string]) => (pair.pick ? pair.tried[pair.pick]?.ms : null)

/** Pass/fail per pair as markdown, then the diff against `earlier` when given */
export const sampleReport = (now: SavedSample, wallMs: number, earlier?: SavedSample) => {
	const keys = R.sortBy(R.keys(now.pairs), (key) => now.pairs[key]?.traits ?? '')
	const passing = keys.filter((key) => now.pairs[key]?.clean).length
	const classes = R.groupBy(keys, (key) => now.pairs[key]?.traits ?? '')
	const failing = keys.filter((key) => !now.pairs[key]?.clean)
	const lines = [
		`${passing} of ${keys.length} pairs pass (their pick is clean); wall time ${(wallMs / 1000).toFixed(0)} s; steps ${now.steps}, depth ${now.depth}`,
		'',
		row(['class', 'pass']),
		row(['---', '---']),
		...R.entries(classes).map(([traits, members]) =>
			row([traits, `${members.filter((key) => now.pairs[key]?.clean).length}/${members.length}`]),
		),
		...(failing.length
			? [
					'',
					'Failing pairs, each with what its best strategy fails on',
					...failing.map((key) => {
						const pair = now.pairs[key]
						return `- ${key} (${pair?.traits}): ${pair?.pick ?? 'no strategy measured'} fails on ${pair?.fails.join(', ') || 'nothing recorded'}`
					}),
				]
			: []),
		'',
		row(['pair', 'traits', 'pass', 'pick', 'frame ms', 'clean strategies', 'cpu s']),
		row(['---', '---', '---', '---', '---', '---', '---']),
		...keys.map((key) => {
			const pair = now.pairs[key]
			if (!pair) return ''
			const tried = R.entries(pair.tried)
			return row([
				key,
				pair.traits,
				pair.clean ? 'pass' : 'FAIL',
				pair.pick ?? '–',
				fixed(pickMs(pair)),
				`${tried.filter(([, x]) => x.clean).length}/${tried.length}`,
				(pair.ms / 1000).toFixed(1),
			])
		}),
	]
	if (!earlier) return lines.join('\n')
	const changes = keys
		.map((key) => {
			const [after, before] = [now.pairs[key], earlier.pairs[key]]
			if (!after) return ''
			if (!before) return `- ${key}: new in the sample, ${after.clean ? 'passes' : 'FAILS'}`
			// A strategy a run left unsearched reads unclean though its pops were never looked for, and which are left unsearched follows the frame times the pick's speed tie reads: only a strategy both runs searched has a classification to compare
			const flips = R.keys(after.tried).map((strategy) => {
				const [a, b] = [after.tried[strategy], before.tried[strategy]]
				return !a?.searched || !b?.searched || a.clean === b.clean
					? ''
					: `${strategy} ${b.clean ? 'clean' : 'unclean'} → ${a.clean ? 'clean' : 'unclean'}`
			})
			const [msAfter, msBefore] = [pickMs(after), pickMs(before)]
			// Under 15% is run-to-run noise on the Mac, the width the pick's own speed tie uses
			const slower = msAfter && msBefore && Math.abs(msAfter / msBefore - 1) > 0.15
			const notes = [
				before.clean === after.clean ? '' : `${before.clean ? 'pass' : 'FAIL'} → ${after.clean ? 'pass' : 'FAIL'}`,
				before.pick === after.pick ? '' : `pick ${before.pick ?? '–'} → ${after.pick ?? '–'}`,
				...flips,
				slower ? `pick frame ${fixed(msBefore)} → ${fixed(msAfter)} ms` : '',
			].filter(Boolean)
			return notes.length ? `- ${key}: ${notes.join('; ')}` : ''
		})
		.filter(Boolean)
	const current = new Set(keys)
	const gone = R.keys(earlier.pairs)
		.filter((key) => !current.has(key))
		.map((key) => `- ${key}: left the sample`)
	return [
		...lines,
		'',
		`## Against the run of ${earlier.at}`,
		earlier.steps === now.steps && earlier.depth === now.depth
			? ''
			: `steps ${earlier.steps} → ${now.steps}, depth ${earlier.depth} → ${now.depth}: not like for like`,
		...(changes.length + gone.length
			? [...changes, ...gone]
			: ["no change in any pair's pass, pick, strategy clean or pick frame time beyond 15%"]),
	].join('\n')
}

/** One way a strategy's blend fails: the detector, what it read, and how far past its limit (`factor`, 1 is at it) */
type Blocker = { detector: string; text: string; factor: number; capped?: boolean }

/** Factor buckets of the detector table, each from its `min` up to the next's */
const BUCKETS = [
	{ name: 'under 2x', min: 0 },
	{ name: '2-10x', min: 2 },
	{ name: 'over 10x', min: 10 },
]

const times = (factor: number) =>
	Number.isFinite(factor) ? `${factor < 10 ? factor.toFixed(1) : Math.round(factor)}x` : '∞x'

/**
 * What a strategy's run fails on, one blocker per detector reading, each with its value, limit and factor
 * - an end jump from its fit px and shape, a pop inside by its t, px and ink (a pop at an end that an end jump already reports is not repeated), a fold, overlap or tear by its worst frame's px² past the worse end, open fills by frames, a shape measure by its excursion and t
 * - factor: each reading over its limit, the worse of a jump's or a pop's two; a tear, whose limit is 0, over the fold's; an open fill or unsearched strategy 1; an error infinite
 * - `capped`: a px reading at `FAR_PX`, the ceiling stroke distances are read up to, so the real distance is at least that
 */
const blockersOf = (unit: ReturnType<typeof summarize>): Blocker[] => {
	const jumps = unit.ends.map((end, i) => ({ end, name: i ? 'to' : 'from', jumps: endJumps(end) }))
	const jumpedAt = (where: string) => (where === 'start' ? jumps[0]?.jumps : where === 'end' ? jumps[1]?.jumps : false)
	const areas = { fold: unit.foldArea, overlap: unit.overlapArea, tear: unit.tearArea }
	const shapes = unit.shape.map((name) => {
		const measure = SHAPE_MEASURES.find((x) => x.name === name)
		const found = measure && excursionOf(unit.frames, measure)
		const factor = found && measure.limit ? found.excursion / measure.limit : 1
		return {
			detector: name,
			text: found
				? `${name} ${found.excursion.toFixed(2)} at t ${found.t.toFixed(2)}, limit ${measure.limit?.toFixed(2)}, ${times(factor)}`
				: name,
			factor,
		}
	})
	return [
		...(unit.error
			? [{ detector: 'error', text: `error ${unit.error.slice(0, 60).split('\n', 1)[0]}`, factor: Infinity }]
			: []),
		...jumps
			.filter((x) => x.jumps)
			.map(({ end, name }) => {
				const [fit, shape] = [end.fit ?? 0, end.shape ?? 0]
				return {
					detector: `jump ${name}`,
					text: `jump ${name} fit ${Math.round(fit)}px (limit ${POP_PX}px) shape ${Math.round(shape)} (limit ${INK_SHAPE}), ${times(Math.max(fit / POP_PX, shape / INK_SHAPE))}`,
					factor: Math.max(fit / POP_PX, shape / INK_SHAPE),
					capped: fit >= FAR_PX,
				}
			}),
		...unit.pops
			.filter((pop) => !jumpedAt(pop.where))
			.map((pop) => {
				const factor = Math.max(pop.px / POP_PX, (pop.ink ?? 0) / WEIGHED.popInk.limit)
				return {
					detector: 'pop',
					text: `pop t ${pop.t.toFixed(2)} ${Math.round(pop.px)}px (limit ${POP_PX}px) ink ${(pop.ink ?? 0).toFixed(2)} (limit ${WEIGHED.popInk.limit}), ${times(factor)}`,
					factor,
					capped: pop.px >= FAR_PX,
				}
			}),
		...unit.weighed.map((kind) => {
			const limit = WEIGHED[kind].limit || WEIGHED.fold.limit
			return {
				detector: kind,
				text: `${kind} ${Math.round(areas[kind])}px² (limit ${limit}px²), ${times(areas[kind] / limit)}`,
				factor: areas[kind] / limit,
			}
		}),
		...(unit.openFrames
			? [{ detector: 'open fill', text: `open fill ${unit.openFrames} frames (limit 0), 1.0x`, factor: 1 }]
			: []),
		...shapes,
		...(unit.searched ? [] : [{ detector: 'unsearched', text: 'unsearched', factor: 1 }]),
	]
}

/** A strategy's nearness to passing: the fewest distinct failed detectors (not readings), then the smallest worst factor over a limit; the same pick every run */
const nearestOf = <T extends { strategy: string; blockers: readonly Blocker[] }>(strategies: readonly T[]) =>
	R.firstBy(
		strategies,
		[(x) => R.unique(x.blockers.map((b) => b.detector)).length, 'asc'],
		[(x) => Math.max(0, ...x.blockers.map((b) => b.factor)), 'asc'],
		[(x) => x.strategy, 'asc'],
	)

/** What a projection is, read from its entry and never its name: clip kind, and whether its raw is limited (a finite limit, or a front it leaves) */
const endTraitsOf = (entry: ProjectionEntry) => ({
	clip: classOf({ ...entry, limited: undefined }),
	limited: entry.limited
		? Number.isFinite(entry.limited.limit)
			? 'limited by a limit'
			: 'limited by a front'
		: 'unlimited',
})

/**
 * Where the mid-blend failures of a saved sample sit by the traits of their ends
 * - a pair fails mid-blend when its nearest strategy (`nearestOf`) trips any detector but an end jump
 * - per end trait (`endTraitsOf`): the pairs with an end of it, the share of them failing mid-blend, and the share of all mid-blend failures having an end of it; a pair counts once per trait
 * - then the nearest strategy's detectors against whether an end is limited, each with the median factor over its limit
 * - scouting output for a person; nothing ships from it
 */
export const midScoutReport = (now: SavedSample, results: readonly BenchResult[]) => {
	const built = new Map<string, ProjectionEntry>()
	const byPair = R.groupBy(
		results.map(summarize).map((unit) => ({ key: `${unit.from} → ${unit.to}`, unit })),
		(x) => x.key,
	)
	const pairs = R.keys(now.pairs).map((key) => {
		const [from = '', to = ''] = key.split(' → ', 2)
		const strategies = (byPair[key] ?? []).map(({ unit }) => ({ strategy: unit.strategy, blockers: blockersOf(unit) }))
		const nearest = nearestOf(strategies)
		const inside = (nearest?.blockers ?? []).filter((b) => !b.detector.startsWith('jump'))
		const ends = [from, to].map((name) => endTraitsOf(resolveProjectionEntry(name, built)))
		return { key, clean: now.pairs[key]?.clean ?? false, inside, ends }
	})
	const mid = pairs.filter((x) => !x.clean && x.inside.length)
	const ending = pairs.filter((x) => !x.clean && !x.inside.length)
	const limitedEnds = (x: (typeof pairs)[number]) => x.ends.filter((end) => end.limited !== 'unlimited').length
	const traitsOf = (x: (typeof pairs)[number]) => R.unique(x.ends.flatMap((end) => [`clip ${end.clip}`, end.limited]))
	const traits = R.unique(pairs.flatMap(traitsOf)).toSorted()
	const median = (xs: readonly number[]) => R.sortBy(xs, R.identity())[Math.floor(xs.length / 2)] ?? NaN
	const detectors = R.unique(mid.flatMap((x) => x.inside.map((b) => b.detector))).toSorted()
	return [
		`${mid.length} of ${pairs.length} pairs fail mid-blend by their nearest strategy, ${ending.length} more fail at an end only, ${pairs.filter((x) => x.clean).length} pass; steps ${now.steps}, depth ${now.depth}`,
		'',
		'### By how many ends are limited (a raw with a limit or a front): pairs, pass, fail at an end only, fail mid-blend',
		row(['limited ends', 'pairs', 'pass', 'end only', 'mid-blend']),
		row(['---', '---', '---', '---', '---']),
		...[0, 1, 2].map((n) => {
			const group = pairs.filter((x) => limitedEnds(x) === n)
			const count = (list: typeof pairs) => list.filter((x) => limitedEnds(x) === n).length
			return row([n, group.length, count(pairs.filter((x) => x.clean)), count(ending), count(mid)])
		}),
		'',
		'### By an end trait: pairs with an end of it, those failing mid-blend, and its share of all mid-blend failures',
		row(['end trait', 'pairs', 'mid-blend failing', 'of its pairs', 'of all failures']),
		row(['---', '---', '---', '---', '---']),
		...traits.map((trait) => {
			const [all, failing] = [
				pairs.filter((x) => traitsOf(x).includes(trait)),
				mid.filter((x) => traitsOf(x).includes(trait)),
			]
			return row([
				trait,
				all.length,
				failing.length,
				percentOf(failing.length, all.length),
				percentOf(failing.length, mid.length),
			])
		}),
		'',
		'### The nearest strategy’s mid-blend detectors, by limited ends in the pair: pairs, median factor over the limit',
		row(['detector', '0 limited', '1 limited', '2 limited']),
		row(['---', '---', '---', '---']),
		...detectors.map((detector) =>
			row([
				detector,
				...[0, 1, 2].map((n) => {
					const hits = mid
						.filter((x) => limitedEnds(x) === n)
						.flatMap((x) => x.inside.filter((b) => b.detector === detector).map((b) => b.factor))
					return hits.length ? `${hits.length}, ${times(median(hits))}` : '–'
				}),
			]),
		),
	].join('\n')
}

/**
 * Failing pairs of a saved sample by what blocks every strategy, from the results beside it, with no run
 * - per failing pair, a line per strategy tried: what it fails on, or clean
 * - per failing pair, its nearest strategy (`nearestOf`) with each detector it trips, its value, limit and factor over it; no claim is made that a detector blocks every strategy, since most pairs have a strategy that fails only mid-blend
 * - pairs are grouped by the set of detectors their nearest strategy fails, and a table counts those detectors by factor bucket
 * - the estimate is each trait class's pass share in the sample times the catalog's pairs of that class, summed; a class the sample has no pair of is not counted, and said
 */
export const causesReport = (now: SavedSample, results: readonly BenchResult[]) => {
	const failing = R.keys(now.pairs)
		.filter((key) => !now.pairs[key]?.clean)
		.toSorted()
	const byPair = R.groupBy(
		results.map(summarize).map((unit) => ({ key: `${unit.from} → ${unit.to}`, unit })),
		(x) => x.key,
	)
	const analysed = failing.map((key) => {
		const strategies = (byPair[key] ?? []).map(({ unit }) => ({ strategy: unit.strategy, blockers: blockersOf(unit) }))
		const nearest = nearestOf(strategies)
		const failed = R.unique(nearest?.blockers.map((b) => b.detector) ?? []).toSorted()
		return { key, traits: now.pairs[key]?.traits ?? '', strategies, nearest, failed }
	})
	const groups = R.entries(
		R.groupBy(analysed, (x) => (x.nearest ? x.failed.join(' + ') || 'none recorded' : 'no strategy measured')),
	).toSorted(([, a], [, b]) => b.length - a.length)
	const readings = analysed.flatMap((x) => x.nearest?.blockers ?? [])
	const detectors = R.unique(readings.map((b) => b.detector)).toSorted()
	const bucketOf = (factor: number) => R.findLast(BUCKETS, (x) => factor >= x.min)?.name
	const catalog = R.mapValues(Object.fromEntries(catalogClasses()), (pairs) => pairs.length)
	const sampled = new Map(R.entries(R.groupBy(R.keys(now.pairs), (key) => now.pairs[key]?.traits ?? '')))
	const share = [...sampled].map(([traits, keys]) => {
		const passing = keys.filter((key) => now.pairs[key]?.clean).length
		return { traits, passing, sampled: keys.length, catalog: catalog[traits] ?? 0 }
	})
	const estimate = R.sumBy(share, (x) => (x.passing / x.sampled) * x.catalog)
	const unsampled = R.entries(catalog).filter(([traits]) => !sampled.has(traits))
	const total = R.sumBy(R.values(catalog), R.identity())
	return [
		`${failing.length} of ${R.keys(now.pairs).length} pairs fail; steps ${now.steps}, depth ${now.depth}`,
		'',
		'## Every strategy tried, per failing pair',
		...analysed.flatMap((x) => [
			`${x.key} (${x.traits})`,
			...x.strategies.map((s) => `  ${s.strategy}: ${s.blockers.map((b) => b.text).join('; ') || 'clean'}`),
		]),
		'',
		'## Each failing pair by its nearest strategy',
		'nearest: the strategy failing the fewest detectors, ties the smallest worst factor over a limit; factor 1 is at the limit. A failed detector here does not block the pair: other strategies may fail others, or none at an end',
		...analysed.map(
			(x) =>
				`- ${x.key} by ${x.nearest?.strategy ?? 'no strategy'}: ${x.nearest?.blockers.map((b) => b.text).join('; ') || 'nothing recorded'}`,
		),
		'',
		'## Failing pairs grouped by their nearest strategy’s failed detectors',
		...groups.flatMap(([set, members]) => [
			'',
			`### ${set}: ${members.length} pairs`,
			`classes: ${R.entries(R.countBy(members, (x) => x.traits))
				.map(([traits, n]) => `${traits} ×${n}`)
				.join('; ')}`,
			`pairs: ${members.map((x) => `${x.key} (${x.nearest?.strategy ?? '–'})`).join('; ')}`,
		]),
		'',
		'## Nearest strategies’ detector readings by factor over the limit',
		row(['detector', ...BUCKETS.map((x) => x.name), 'readings']),
		row(['---', ...BUCKETS.map(() => '---'), '---']),
		...detectors.map((detector) => {
			const mine = readings.filter((b) => b.detector === detector)
			return row([
				detector,
				...BUCKETS.map((x) => mine.filter((b) => bucketOf(b.factor) === x.name).length),
				mine.length,
			])
		}),
		`stroke px ${FAR_PX.toFixed(2)} is the ceiling stroke distances are read up to (FAR_PX in bench.strokes.ts): the real distance is at least that, so its factor is a floor; ${readings.filter((b) => b.capped).length} of these readings carry it`,
		'',
		'## Catalog-weighted pass estimate',
		`estimate, not a measurement: about ${estimate.toFixed(0)} of the catalog's ${total - R.sumBy(unsampled, ([, n]) => n)} pairs in sampled classes pass (${((100 * estimate) / (total - R.sumBy(unsampled, ([, n]) => n))).toFixed(0)}%), from each class's sampled pass share times its catalog pairs`,
		unsampled.length
			? `${unsampled.length} classes with ${R.sumBy(unsampled, ([, n]) => n)} catalog pairs have no sampled pair and are not counted`
			: '',
		row(['class', 'sampled pass', 'catalog pairs', 'estimated pass']),
		row(['---', '---', '---', '---']),
		...share
			.toSorted((a, b) => a.traits.localeCompare(b.traits))
			.map((x) =>
				row([x.traits, `${x.passing}/${x.sampled}`, x.catalog, ((x.passing / x.sampled) * x.catalog).toFixed(1)]),
			),
		'',
		'## Mid-blend failures by the traits of their ends',
		midScoutReport(now, results),
	].join('\n')
}
