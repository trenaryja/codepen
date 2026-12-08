import { cn } from 'https://esm.sh/@trenaryja/ui/utils'
import { useQueryStates } from 'https://esm.sh/nuqs'
import React, { useEffect, useState } from 'https://esm.sh/react'
import * as R from 'https://esm.sh/remeda'
import type { z } from 'https://esm.sh/zod'
import { localEvent, localUrlHere } from '../../pen-local'
import {
	BOARD,
	type Judgment,
	type Pair,
	STATUSES,
	type Status,
	type Tried,
	VERDICTS,
	boardSchema,
	isClean,
	pairsOf,
	verdictsSchema,
} from './Board.status'
import { CUT_KEYS, STRATEGY_KEYS, TURN_KEYS, strategyOf } from './components/GeoMap/GeoMap.interpolate'
import { PROJECTION_CATALOG, PROJECTION_FAMILIES } from './components/GeoMap/GeoMap.projections'
import { LabBody } from './Lab'
import { Header, SETUP } from './setup'

const STATUS_COLORS = {
	green: 'var(--color-success)',
	challenged: 'color-mix(in oklab, var(--color-success) 40%, transparent)',
	yellow: 'var(--color-warning)',
	red: 'var(--color-error)',
	unmeasured: 'var(--color-base-300)',
} satisfies Record<Status, string>

const SIZE = PROJECTION_CATALOG.length
/** Room for family names left of and above the matrix, in cells */
const GUTTER = 20
const BANDS = PROJECTION_FAMILIES.map((family) => ({
	family,
	start: PROJECTION_CATALOG.findIndex((x) => x.family === family),
	size: PROJECTION_CATALOG.filter((x) => x.family === family).length,
}))
const wrapIndex = (index: number) => (index + SIZE) % SIZE
const STEPS = new Map([
	['ArrowUp', [-1, 0]],
	['ArrowDown', [1, 0]],
	['ArrowLeft', [0, -1]],
	['ArrowRight', [0, 1]],
])
const RUN_COMMAND =
	'bun --preload ./penx/preload.ts src/p/projection-lab/scripts/bench.ts run --out src/p/projection-lab/bench.local/pairs.jsonl --board'

/** A local file of this pen, loaded again each time the dev server says it was written; `data` stays undefined while there is none */
const useLocalFile = <T,>(name: string, schema: z.ZodType<T>) => {
	const [state, setState] = useState<{ data?: T; error?: string; loaded: boolean }>({ loaded: false })
	useEffect(() => {
		const load = () =>
			void fetch(localUrlHere(name))
				.then(async (res) => (res.status === 200 ? schema.parse(await res.json()) : undefined))
				.then((data) => setState({ data, loaded: true }))
				// A read racing a write parses short and keeps the last data; the write's own change event loads it again
				.catch((error: unknown) => setState((previous) => ({ ...previous, error: String(error), loaded: true })))
		load()
		import.meta.hot.on(localEvent(name), load)
		return () => import.meta.hot.off(localEvent(name), load)
	}, [name, schema])
	const save = async (data: T) => {
		setState({ data, loaded: true })
		return fetch(localUrlHere(name), { method: 'PUT', body: JSON.stringify(data) })
	}
	return { ...state, save }
}

/** Every pair with the bench's board and the verdicts saved beside it; `judge` saves a pair's verdict, or clears it given none */
export const usePairs = () => {
	const board = useLocalFile(BOARD, boardSchema)
	const verdicts = useLocalFile(VERDICTS, verdictsSchema)
	const saved = verdicts.data?.verdicts ?? {}
	const judge = (key: string, judgment?: Judgment) =>
		verdicts.save({
			verdicts: judgment
				? { ...saved, [key]: { ...judgment, at: new Date().toISOString(), known: [...STRATEGY_KEYS] } }
				: R.omit(saved, [key]),
		})
	const errors = [board.error, verdicts.error].filter((error) => error !== undefined)
	return { board, pairs: pairsOf({ cells: board.data?.pairs, verdicts: saved }), judge, errors }
}

const describe = (pair: Pair) =>
	`${pair.from.name} → ${pair.to.name}: ${STATUSES[pair.status]}${pair.cell?.pick ? ` · bench picks ${strategyOf(pair.cell.pick).label}` : ''}`

const StatusBar = ({ counts, className }: { counts: Partial<Record<Status, number>>; className?: string }) => (
	<div className={cn('rounded-box flex overflow-hidden', className)}>
		{R.keys(STATUSES).map((status) => (
			<div key={status} style={{ flexGrow: counts[status] ?? 0, background: STATUS_COLORS[status] }} />
		))}
	</div>
)

/** Every pair in catalog order, drawn on both sides of the diagonal since it plays both ways; one path per status keeps it to a handful of nodes */
const Matrix = (props: { pairs: readonly Pair[]; selected?: Pair; onPick: (pair: Pair) => void }) => {
	const { pairs, selected, onPick } = props
	const [hovered, setHovered] = useState<Pair>()
	/** The cell last clicked or stepped to, so arrows step on from the side of the diagonal it is on */
	const [cursor, setCursor] = useState<{ row: number; col: number }>()
	const pairAt = (row: number, col: number) =>
		pairs.find((pair) => pair.row === Math.min(row, col) && pair.col === Math.max(row, col))
	const cellAt = (e: React.MouseEvent<SVGSVGElement>) => {
		const box = e.currentTarget.getBoundingClientRect()
		const col = Math.floor(((e.clientX - box.left) / box.width) * (GUTTER + SIZE) - GUTTER)
		const row = Math.floor(((e.clientY - box.top) / box.height) * (GUTTER + SIZE) - GUTTER)
		return { row, col, pair: pairAt(row, col) }
	}
	const byStatus = R.groupBy(pairs, (pair) => pair.status)
	const described = hovered ?? selected
	const outline = (pair: Pair | undefined, className: string) =>
		pair && (
			<path
				d={[
					[pair.col, pair.row],
					[pair.row, pair.col],
				]
					.map(([x = 0, y = 0]) => `M${x - 0.2} ${y - 0.2}h1.26v1.26h-1.26z`)
					.join('')}
				className={cn('fill-none', className)}
				strokeWidth={0.4}
			/>
		)

	return (
		<figure className='flex flex-col gap-1'>
			<svg
				viewBox={`${-GUTTER} ${-GUTTER} ${GUTTER + SIZE} ${GUTTER + SIZE}`}
				className='w-full cursor-pointer outline-none'
				role='img'
				aria-label='Every pair of projections, colored by status, each on both sides of the diagonal; arrow keys move the selection'
				tabIndex={0}
				onPointerMove={(e) => setHovered(cellAt(e).pair)}
				onPointerLeave={() => setHovered(undefined)}
				onClick={(e) => {
					const { pair, ...cell } = cellAt(e)
					if (!pair) return
					setCursor(cell)
					onPick(pair)
				}}
				onKeyDown={(e) => {
					const [rowStep = 0, colStep = 0] = STEPS.get(e.key) ?? []
					if (!selected || (!rowStep && !colStep)) return
					e.preventDefault()
					const at = cursor && pairAt(cursor.row, cursor.col) === selected ? cursor : selected
					let [row, col] = [wrapIndex(at.row + rowStep), wrapIndex(at.col + colStep)]
					if (row === col) [row, col] = [wrapIndex(row + rowStep), wrapIndex(col + colStep)]
					const pair = pairAt(row, col)
					if (!pair) return
					setCursor({ row, col })
					onPick(pair)
				}}
			>
				{R.entries(byStatus).map(([status, cells]) => (
					<path
						key={status}
						fill={STATUS_COLORS[status]}
						d={cells
							.map((pair) => `M${pair.col} ${pair.row}h.86v.86h-.86zM${pair.row} ${pair.col}h.86v.86h-.86z`)
							.join('')}
					/>
				))}
				<path
					d={BANDS.slice(1)
						.map(({ start }) => `M${start - 0.07} 0V${SIZE}M0 ${start - 0.07}H${SIZE}`)
						.join('')}
					className='stroke-base-content/40'
					strokeWidth={0.15}
				/>
				{BANDS.map(({ family, start, size }) => (
					<g key={family} className='fill-base-content' fontSize={1.8} dominantBaseline='middle'>
						<text x={-1} y={start + size / 2} textAnchor='end'>
							{family}
						</text>
						<text transform={`translate(${start + size / 2} -1) rotate(-90)`}>{family}</text>
					</g>
				))}
				{outline(selected, 'stroke-primary')}
				{outline(hovered, 'stroke-base-content')}
			</svg>
			<figcaption className='text-sm' aria-live='polite'>
				{described && describe(described)}
			</figcaption>
		</figure>
	)
}

/** Each family block's statuses, and the strategy most of its passing pairs use; a pair counts in both blocks its families make */
const Families = ({ pairs }: { pairs: readonly Pair[] }) => (
	<table className='table-xs table w-auto'>
		<thead>
			<tr>
				<th>From ↓ to →</th>
				{PROJECTION_FAMILIES.map((family) => (
					<th key={family} className='rotate-180 [writing-mode:vertical-rl]'>
						{family}
					</th>
				))}
			</tr>
		</thead>
		<tbody>
			{PROJECTION_FAMILIES.map((fromFamily) => (
				<tr key={fromFamily}>
					<th>{fromFamily}</th>
					{PROJECTION_FAMILIES.map((toFamily) => {
						const block = pairs.filter(
							({ from, to }) =>
								(from.family === fromFamily && to.family === toFamily) ||
								(from.family === toFamily && to.family === fromFamily),
						)
						const counts = R.countBy(block, (pair) => pair.status)
						const [top, uses] =
							R.firstBy(
								R.entries(
									R.countBy(
										block.flatMap((pair) => pair.chosen ?? []),
										R.identity(),
									),
								),
								[([, count]) => count, 'desc'],
							) ?? []
						return (
							<td
								key={toFamily}
								title={R.entries(counts)
									.map(([status, count]) => `${status} ${count}`)
									.join(', ')}
							>
								<StatusBar counts={counts} className='h-2 w-16' />
								<span className='text-xs opacity-70'>{top ? `${strategyOf(top).label} ×${uses}` : ' '}</span>
							</td>
						)
					})}
				</tr>
			))}
		</tbody>
	</table>
)

const triedText = (tried: Tried | undefined) => {
	if (!tried) return 'Not run'
	if (tried.error) return `Error: ${tried.error}`
	if (isClean(tried)) return 'Clean'
	return [
		tried.bad && `${tried.bad} frames fold, lap or tear`,
		tried.open && `${tried.open} frames left open`,
		...(tried.pops ?? []).map(({ where, count, px }) =>
			where === 'inside'
				? `${count} pops inside, up to ${px} px`
				: `${px ? `${px} px` : 'shading'} jump at the ${where}`,
		),
		tried.pops === null &&
			(tried.cost ? 'pops not searched' : 'Clean on the grid; pops not searched, as the pick never hinged on them'),
	]
		.filter(Boolean)
		.join(' · ')
}

const PairDetail = ({ pair, onVerdict }: { pair: Pair; onVerdict: (judgment?: Judgment) => Promise<unknown> }) => {
	const [{ strategy }, setSetup] = useQueryStates(SETUP)
	const [note, setNote] = useState(pair.verdict?.note ?? '')
	const { verdict, cell } = pair
	const judge = (color: Judgment['color']) => void onVerdict({ strategy, color, note })
	const label = strategyOf(strategy).label

	return (
		<section className='flex flex-col gap-2'>
			<h2 className='text-lg font-bold'>
				{pair.from.name} → {pair.to.name}
			</h2>
			<p className='text-sm'>
				{STATUSES[pair.status]}
				{verdict &&
					` · you judged ${strategyOf(verdict.strategy).label} ${verdict.color === 'green' ? 'right' : 'broken'} on ${new Date(verdict.at).toLocaleString()}`}
			</p>
			<table className='table-xs table'>
				<tbody>
					{pair.strategies.map((key) => (
						<tr key={key} className={cn(key === strategy && 'bg-base-200')}>
							<td>
								<button type='button' className='btn btn-ghost btn-xs' onClick={() => void setSetup({ strategy: key })}>
									{strategyOf(key).label}
								</button>
								{key === cell?.pick && <span className='badge badge-xs'>bench pick</span>}
							</td>
							<td className={isClean(cell?.tried[key]) ? 'text-success' : ''}>{triedText(cell?.tried[key])}</td>
							<td className='font-mono whitespace-nowrap tabular-nums'>
								{cell?.tried[key]?.ms ? `${cell.tried[key].ms} ms` : '–'}
							</td>
						</tr>
					))}
				</tbody>
			</table>
			<textarea
				className='textarea textarea-sm w-full'
				placeholder='What you saw'
				value={note}
				onChange={(e) => setNote(e.currentTarget.value)}
			/>
			<div className='flex flex-wrap gap-2'>
				<button type='button' className='btn btn-sm btn-success' onClick={() => judge('green')}>
					{label} looks right
				</button>
				<button type='button' className='btn btn-sm btn-error' onClick={() => judge('red')}>
					{label} looks broken
				</button>
				{verdict && (
					<button type='button' className='btn btn-sm btn-ghost' onClick={() => void onVerdict()}>
						Clear verdict
					</button>
				)}
			</div>
		</section>
	)
}

/** Dev-only progress toward every pair green: the bench writes its board as results land, and verdicts save beside it */
export const Board = () => {
	const { board, pairs, judge, errors } = usePairs()
	const [{ from, to, strategy }, setSetup] = useQueryStates(SETUP)
	const counts = R.countBy(pairs, (pair) => pair.status)
	const selected = pairs.find((pair) => pair.from.name === from && pair.to.name === to)
	const select = (pair: Pair) =>
		void setSetup({ from: pair.from.name, to: pair.to.name, strategy: pair.chosen ?? pair.cell?.pick ?? strategy })
	const next = (status: Status) => {
		const at = selected ? pairs.indexOf(selected) : -1
		const found = [...pairs.slice(at + 1), ...pairs.slice(0, at + 1)].find((pair) => pair.status === status)
		if (found) select(found)
	}

	return (
		<main className='flex flex-col gap-4 p-4'>
			<Header />
			<section className='flex flex-col gap-2'>
				<StatusBar counts={counts} className='h-4' />
				<div className='flex flex-wrap gap-1'>
					{R.keys(STATUSES).map((status) => (
						<button
							key={status}
							type='button'
							className='btn btn-ghost btn-sm'
							title={`Next pair: ${STATUSES[status]}`}
							disabled={counts[status] === undefined}
							onClick={() => next(status)}
						>
							<span className='size-3 rounded-full' style={{ background: STATUS_COLORS[status] }} />
							{STATUSES[status]}
							<span className='font-mono tabular-nums'>{counts[status] ?? 0}</span>
						</button>
					))}
				</div>
				<p className='text-sm opacity-70'>
					{pairs.length} pairs, each one transition played both ways, {CUT_KEYS.length} cuts each, at {TURN_KEYS.length}{' '}
					turn timings where the aspect turns
					{board.data && ` · bench updated ${new Date(board.data.at).toLocaleTimeString()}`}
				</p>
				{board.loaded && !board.data && (
					<p className='text-sm'>
						No board yet; from the repo root, <code>{RUN_COMMAND}</code>
					</p>
				)}
				{errors.map((error) => (
					<p key={error} className='text-error text-sm'>
						{error}
					</p>
				))}
			</section>
			<div className='grid items-start gap-6 xl:grid-cols-[minmax(0,48rem)_minmax(0,1fr)]'>
				<div className='flex flex-col gap-4'>
					<Matrix pairs={pairs} selected={selected} onPick={select} />
					<Families pairs={pairs} />
				</div>
				<div className='flex flex-col gap-4'>
					{selected && (
						<PairDetail key={selected.key} pair={selected} onVerdict={(judgment) => judge(selected.key, judgment)} />
					)}
					<LabBody autoplay />
				</div>
			</div>
		</main>
	)
}
