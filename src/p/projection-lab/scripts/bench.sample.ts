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
			const flips = R.keys(after.tried).map((strategy) => {
				const [a, b] = [after.tried[strategy], before.tried[strategy]]
				return !b || a?.clean === b.clean
					? ''
					: `${strategy} ${b.clean ? 'clean' : 'unclean'} → ${a?.clean ? 'clean' : 'unclean'}`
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

/** One way a strategy's blend fails: the detector, what it read, and how far past its limit (1 is at it) */
type Blocker = { detector: string; text: string; severity: number }

/**
 * What a strategy's run fails on, one blocker per detector reading
 * - an end jump from its fit px and shape, a pop inside by its t, px and ink (a pop at an end that an end jump already reports is not repeated), a fold, overlap or tear by its worst frame's px² past the worse end, open fills by frames, a shape measure by its excursion and t
 * - severity: each reading over its limit; a tear, whose limit is 0, over the fold's; an open fill or unsearched strategy 1; an error infinite
 */
const blockersOf = (unit: ReturnType<typeof summarize>): Blocker[] => {
	const jumps = unit.ends.map((end, i) => ({ end, name: i ? 'to' : 'from', jumps: endJumps(end) }))
	const jumpedAt = (where: string) => (where === 'start' ? jumps[0]?.jumps : where === 'end' ? jumps[1]?.jumps : false)
	const areas = { fold: unit.foldArea, overlap: unit.overlapArea, tear: unit.tearArea }
	const shapes = unit.shape.map((name) => {
		const measure = SHAPE_MEASURES.find((x) => x.name === name)
		const found = measure && excursionOf(unit.frames, measure)
		return {
			detector: name,
			text: `${name} ${found ? `${found.excursion.toFixed(2)} at t ${found.t.toFixed(2)}` : ''}`.trim(),
			severity: found && measure.limit ? found.excursion / measure.limit : 1,
		}
	})
	return [
		...(unit.error
			? [{ detector: 'error', text: `error ${unit.error.slice(0, 60).split('\n', 1)[0]}`, severity: Infinity }]
			: []),
		...jumps
			.filter((x) => x.jumps)
			.map(({ end, name }) => ({
				detector: `jump ${name}`,
				text: `jump ${name} fit ${Math.round(end.fit ?? 0)}px shape ${Math.round(end.shape ?? 0)}`,
				severity: Math.max((end.fit ?? 0) / POP_PX, (end.shape ?? 0) / INK_SHAPE),
			})),
		...unit.pops
			.filter((pop) => !jumpedAt(pop.where))
			.map((pop) => ({
				detector: 'pop',
				text: `pop t ${pop.t.toFixed(2)} ${Math.round(pop.px)}px ink ${(pop.ink ?? 0).toFixed(2)}`,
				severity: Math.max(pop.px / POP_PX, (pop.ink ?? 0) / WEIGHED.popInk.limit),
			})),
		...unit.weighed.map((kind) => ({
			detector: kind,
			text: `${kind} ${Math.round(areas[kind])}px²`,
			severity: areas[kind] / (WEIGHED[kind].limit || WEIGHED.fold.limit),
		})),
		...(unit.openFrames ? [{ detector: 'open fill', text: `open fill ${unit.openFrames} frames`, severity: 1 }] : []),
		...shapes,
		...(unit.searched ? [] : [{ detector: 'unsearched', text: 'unsearched', severity: 1 }]),
	]
}

/** The fewest detectors that each strategy fails at least one of; among equals the set failed most often, then by name, so the pick is the same every run */
const blockingSet = (failed: readonly (readonly string[])[]) => {
	const detectors = R.unique(failed.flat()).toSorted()
	const subsets = (size: number, from = 0): string[][] =>
		size === 0
			? [[]]
			: detectors.slice(from).flatMap((x, i) => subsets(size - 1, from + i + 1).map((rest) => [x, ...rest]))
	for (let size = 1; size <= detectors.length; size++) {
		const covering = subsets(size).filter((set) => failed.every((one) => set.some((x) => one.includes(x))))
		if (covering.length)
			return (
				R.firstBy(covering, [(set) => R.sumBy(failed, (one) => set.filter((x) => one.includes(x)).length), 'desc']) ??
				[]
			)
	}
	return []
}

/**
 * Failing pairs of a saved sample by what blocks every strategy, from the results beside it, with no run
 * - per failing pair, a line per strategy tried: what it fails on, or clean
 * - a pair's blocking set is the smallest set of detectors each strategy fails at least one of; pairs sharing a set are grouped, with their trait classes and the three nearest to passing: the strategy with the fewest failures, then the least past their limits (`Blocker.severity` summed), named with it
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
		const nearest = R.firstBy(
			strategies,
			[(x) => x.blockers.length, 'asc'],
			[(x) => R.sumBy(x.blockers, (b) => b.severity), 'asc'],
		)
		const blocking = blockingSet(strategies.map((x) => x.blockers.map((b) => b.detector)))
		return { key, traits: now.pairs[key]?.traits ?? '', strategies, nearest, blocking }
	})
	const groups = R.entries(R.groupBy(analysed, (x) => x.blocking.join(' + ') || 'none recorded')).toSorted(
		([, a], [, b]) => b.length - a.length,
	)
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
		'## Failing pairs by the detectors no strategy escapes',
		'blocking set: the fewest detectors each strategy of the pair fails at least one of',
		...groups.flatMap(([set, members]) => [
			'',
			`### ${set}: ${members.length} pairs`,
			`classes: ${R.entries(R.countBy(members, (x) => x.traits))
				.map(([traits, n]) => `${traits} ×${n}`)
				.join('; ')}`,
			'nearest to passing:',
			...R.sortBy(
				members,
				(x) => x.nearest?.blockers.length ?? Infinity,
				(x) => R.sumBy(x.nearest?.blockers ?? [], (b) => b.severity),
			)
				.slice(0, 3)
				.map(
					(x) =>
						`- ${x.key} by ${x.nearest?.strategy ?? 'no strategy'}: ${x.nearest?.blockers.map((b) => b.text).join('; ') || 'nothing recorded'}`,
				),
		]),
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
	].join('\n')
}
