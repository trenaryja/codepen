import * as R from 'https://esm.sh/remeda'
import { z } from 'https://esm.sh/zod'
import { STRATEGY_KEYS } from '../components/GeoMap/GeoMap.interpolate'
import {
	type BenchJob,
	type BenchResult,
	type EndFrames,
	benchJobSchema,
	benchResultSchema,
	endFrames,
	prepareJob,
	searchPops,
	surveyJob,
} from './bench.measure'
import { pickOf, summarize } from './bench.report'

/** One unit of sweep work: a pair in catalog order, each of `strategies`; the other way plays it backward */
export const pairJobSchema = benchJobSchema
	.omit({ strategy: true })
	.extend({ strategies: z.array(z.enum(STRATEGY_KEYS)) })
export type PairJob = z.infer<typeof pairJobSchema>
/** What a worker writes per pair */
export const pairResultSchema = pairJobSchema.extend({ ms: z.number(), results: z.array(benchResultSchema) })

export const jobsOf = ({ strategies, ...pair }: PairJob) =>
	strategies.map((strategy): BenchJob => ({ ...pair, strategy }))

/** A pair every job of which failed, as when its worker died */
export const failedPair = (pair: PairJob, ms: number, error: string) => ({
	...pair,
	ms,
	results: jobsOf(pair).map((job) => ({ ...job, ms, error, frames: [], pops: [], ends: [] })),
})

/** A job's result, its pops left unsearched until a pick needs them */
type Unit = { result: BenchResult; search: () => NonNullable<BenchResult['pops']> }

const failed = (job: BenchJob, started: number, error: unknown): Unit => ({
	result: { ...job, ms: performance.now() - started, error: String(error), frames: [], pops: [], ends: [] },
	search: () => [],
})

const survey = (job: BenchJob, ends: EndFrames): Unit => {
	const started = performance.now()
	try {
		const prepared = prepareJob(job, ends)
		return {
			result: { ...job, ...surveyJob(prepared), ms: performance.now() - started },
			search: () => searchPops(prepared),
		}
	} catch (error) {
		return failed(job, started, error)
	}
}

/** Searches the unit's pops unless they have been */
const certify = (unit: Unit) => {
	if (unit.result.pops) return
	const started = performance.now()
	try {
		unit.result.pops = unit.search()
	} catch (error) {
		Object.assign(unit.result, { pops: [], error: String(error) })
	}
	unit.result.ms += performance.now() - started
}

/**
 * Searches pops only where the pick can hinge on them, landing on the pick a search of every strategy would
 * - while the smoothest, the fastest or the pick among the strategies still possibly clean is unsearched, search it; one that pops drops out
 * - all three searched clean: no unsearched strategy, clean or not, changes the smoothest motion, the fastest frame or the first by order
 * - none possibly clean: search every one, since the lowest-cost ranking needs each count
 */
const settle = (units: readonly Unit[]): void => {
	const open = units.map((unit) => ({ unit, ...summarize(unit.result) })).filter((x) => x.cost === 0)
	if (!open.length) {
		for (const unit of units) certify(unit)
		return
	}
	const { pick, smoothest, fastest } = pickOf(open, (x) => R.median(x.frameMs) ?? NaN)
	const next = [smoothest, fastest, pick].find((x) => x && !x.searched)
	if (!next) return
	certify(next.unit)
	settle(units)
}

/** Every job of a pair, drawing the end a turn rests in once for all its cuts, its pops searched as `settle` needs them */
export const measurePair = (pair: PairJob) => {
	const started = performance.now()
	// Held by this run alone, so the shared ends are drawn once and gone with the pair
	const ends = endFrames()
	const units = jobsOf(pair).map((job) => survey(job, ends))
	settle(units)
	return { ...pair, ms: performance.now() - started, results: units.map((x) => x.result) }
}
