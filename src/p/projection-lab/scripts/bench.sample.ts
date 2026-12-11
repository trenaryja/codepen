import * as R from 'https://esm.sh/remeda'
import { z } from 'https://esm.sh/zod'
import {
	PROJECTION_CATALOG,
	type ProjectionEntry,
	resolveProjectionEntry,
} from '../components/GeoMap/GeoMap.projections'
import type { BenchResult } from './bench.measure'
import { parseFile } from './bench.parse'
import { pickOf, summarize } from './bench.report'

/** How a projection opens the sphere, limited or not, read from its entry and never from its name or family */
const classOf = ({ cut, limited }: ProjectionEntry) =>
	`${[cut.rim === undefined ? '' : 'rim', cut.seams ? 'seams' : ''].filter(Boolean).join('+') || 'antimeridian'}${limited ? ' limited' : ''}`

const sameAspect = (a: ProjectionEntry['aspect'], b: ProjectionEntry['aspect']) =>
	a.every((x, i) => Math.abs(x - (b[i] ?? NaN)) < 1e-6)

/**
 * The `perClass` pairs of each trait class, in catalog order, the same pairs on every run
 * - a class is the unordered two ends' classes (`classOf`) and whether their aspects are equal; every class the catalog has is covered, none it lacks invented
 * - a class's pairs are those with the lowest crc32 of their names, so a rerun draws them again and a new projection moves a pair only where it makes a lower hash in its class; `perClass` 1 draws the first of them, a class with fewer pairs gives what it has
 */
export const samplePairs = (classes = Infinity, perClass = 1) => {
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
	// The first `classes` by the hash of the class, so a part of the sample is the same part every run
	return R.pipe(
		byClass.entries().toArray(),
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
}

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
