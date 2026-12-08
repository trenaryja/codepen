import { z } from 'https://esm.sh/zod'
import {
	type InterpolationStrategyKey,
	STRATEGY_KEYS,
	strategyKeysBetween,
} from './components/GeoMap/GeoMap.interpolate'
import { PROJECTION_CATALOG, aspectOf } from './components/GeoMap/GeoMap.projections'

/** Local-file names: the bench writes `board`, the pen writes `verdicts` */
export const BOARD = 'board'
export const VERDICTS = 'verdicts'

export const pairKey = ({ from, to }: { from: string; to: string }) => `${from} → ${to}`

const CATALOG_INDEX = new Map(PROJECTION_CATALOG.map((x, i) => [x.name, i]))
/** A pair shares one transition both ways: its board cell and bench runs take it in catalog order, and the other way plays it backward */
export const inCatalogOrder = ({ from, to }: { from: string; to: string }) =>
	(CATALOG_INDEX.get(from) ?? NaN) < (CATALOG_INDEX.get(to) ?? NaN)

/** Looks up the strategies that apply between two catalog projections, each one's aspect read once */
export const strategyLookup = () => {
	const aspects = new Map(PROJECTION_CATALOG.map((x) => [x.name, aspectOf(x.spec)]))
	const aspectNamed = (name: string) => {
		const aspect = aspects.get(name)
		if (!aspect) throw new Error(`No projection named "${name}" in the catalog`)
		return aspect
	}
	return (from: string, to: string) => strategyKeysBetween(aspectNamed(from), aspectNamed(to))
}

const strategySchema = z.enum(STRATEGY_KEYS)
const POP_PLACES = ['start', 'end', 'middle', 'inside'] as const
export type PopPlace = (typeof POP_PLACES)[number]

/** One strategy's bench result on a pair */
const triedSchema = z.object({
	/** Bad frames, frames left open and pops, the largest pop's px / 1000 breaking ties: 0 exactly when clean, a floor while pops are unsearched; null when the job errored */
	cost: z.number().nullable(),
	/** Interior frames with more folds, overlaps or tears than the worse end */
	bad: z.number(),
	open: z.number(),
	/** Pops grouped by where they fell, each group's largest px; null while unsearched, since no pick hinged on them */
	pops: z.array(z.object({ where: z.enum(POP_PLACES), count: z.number(), px: z.number() })).nullable(),
	/** Median build and draw ms of a frame; null when an end jumped and the grid was skipped */
	ms: z.number().nullable(),
	error: z.string().optional(),
})
export type Tried = z.infer<typeof triedSchema>

const cellSchema = z.object({ pick: strategySchema.nullable(), tried: z.partialRecord(strategySchema, triedSchema) })
export type Cell = z.infer<typeof cellSchema>

/** Each pair's pick and every strategy benched on it, keyed by `pairKey` in catalog order */
export const boardSchema = z.object({ at: z.string(), pairs: z.record(z.string(), cellSchema) })
export type Board = z.infer<typeof boardSchema>

const verdictSchema = z.object({
	strategy: strategySchema,
	color: z.enum(['green', 'red']),
	note: z.string(),
	at: z.string(),
	/** Every strategy there was when signed off, so one added later challenges a green */
	known: z.array(z.string()),
	/** Judged as the review queue drew it, blind to the bench's call, so it counts toward how often the bench is right */
	sampled: z.boolean().optional(),
})
export type Verdict = z.infer<typeof verdictSchema>
/** What a person says of a pair; saving stamps when, and which strategies there were */
export type Judgment = Omit<Verdict, 'at' | 'known'>

/** What a person saw, keyed by `pairKey` in catalog order */
export const verdictsSchema = z.object({ verdicts: z.record(z.string(), verdictSchema) })

export const isClean = (tried: Tried | undefined) => tried?.cost === 0 && tried.pops !== null

export const STATUSES = {
	green: 'Signed off',
	challenged: 'Signed off; a strategy added since may beat it',
	yellow: 'Clean by the bench; needs your eyes',
	red: 'Broken',
	unmeasured: 'Not measured yet',
} as const
export type Status = keyof typeof STATUSES

/**
 * A pair's status among the `strategies` that apply to it: a person's verdict outranks the bench
 * - a green verdict is challenged while a strategy added after it is untried, or the bench's clean pick: one drawing as an older one does never is, since ties go to the older
 * - a red verdict holds while the bench still picks the strategy it judged
 * - the bench alone: yellow when its pick is clean, red once every strategy is tried and none is
 */
export const statusOf = (
	cell: Cell | undefined,
	strategies: readonly InterpolationStrategyKey[],
	verdict?: Verdict,
): Status => {
	if (verdict?.color === 'green')
		return strategies.some(
			(key) =>
				!verdict.known.includes(key) &&
				(cell?.tried[key] === undefined || (key === cell.pick && isClean(cell.tried[key]))),
		)
			? 'challenged'
			: 'green'
	if (verdict?.color === 'red' && verdict.strategy === cell?.pick) return 'red'
	if (!cell) return 'unmeasured'
	if (cell.pick && isClean(cell.tried[cell.pick])) return 'yellow'
	return strategies.every((key) => cell.tried[key]) ? 'red' : 'unmeasured'
}

/** Every pair of the catalog in catalog order, row-major, with the strategies that apply to it, its status, and the strategy it shows: the one signed off, else a clean bench pick */
export const pairsOf = ({
	cells = {},
	verdicts = {},
}: { cells?: Record<string, Cell>; verdicts?: Record<string, Verdict> } = {}) => {
	const strategiesBetween = strategyLookup()
	return PROJECTION_CATALOG.flatMap((fromItem, row) =>
		PROJECTION_CATALOG.slice(row + 1).map((toItem, offset) => {
			const col = row + 1 + offset
			const key = pairKey({ from: fromItem.name, to: toItem.name })
			const [cell, verdict] = [cells[key], verdicts[key]]
			const strategies = strategiesBetween(fromItem.name, toItem.name)
			const status = statusOf(cell, strategies, verdict)
			const chosen = verdict?.color === 'green' ? verdict.strategy : status === 'yellow' ? cell?.pick : undefined
			return { key, row, col, from: fromItem, to: toItem, strategies, cell, verdict, status, chosen }
		}),
	)
}
export type Pair = ReturnType<typeof pairsOf>[number]
