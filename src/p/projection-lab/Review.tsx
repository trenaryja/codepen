import { cn } from 'https://esm.sh/@trenaryja/ui/utils'
import { useQueryStates } from 'https://esm.sh/nuqs'
import React, { useEffect, useEffectEvent, useState } from 'https://esm.sh/react'
import * as R from 'https://esm.sh/remeda'
import { usePairs } from './Board'
import { type Judgment, type Pair, type Tried, statusOf } from './Board.status'
import { STRATEGY_KEYS, strategyOf } from './components/GeoMap/GeoMap.interpolate'
import { LabBody } from './Lab'
import { Header, SETUP } from './setup'

/** What the queue draws, each with the verdict that agrees with the bench */
const DRAWS = {
	clean: { label: 'Clean by the bench', agrees: 'green' },
	margin: { label: 'Broken by the bench by one defect under 5 px', agrees: 'red' },
} as const
/** Under it, a pop may not show: Ginzburg IX's 1.3-2.1 px end pops (Dodecahedral, Airocean, Berghaus star, Icosahedral) didn't, a 6.3 px stroke shift did */
const MARGIN_PX = 5
/** Cost of a single defect under MARGIN_PX: broken by the bench, but maybe not to an eye */
const MARGIN_COST = 1 + MARGIN_PX / 1000
const CLEAN_PER_MARGIN = 3
const ACTIONS = {
	y: { label: 'Looks right', className: 'btn-success' },
	n: { label: 'Looks broken', className: 'btn-error' },
	s: { label: 'Skip', className: 'btn-ghost' },
	u: { label: 'Undo', className: 'btn-ghost' },
} as const
type Action = keyof typeof ACTIONS
/** Where a typed letter is text, not an action */
const TYPING = 'textarea, select, [contenteditable], input:not([type=range], [type=checkbox], [type=radio])'

/** The bench's call on a pair, verdicts aside: clean, or broken by one small defect */
const drawOf = ({ cell, strategies }: Pair) => {
	const call = statusOf(cell, strategies)
	if (call === 'yellow') return 'clean'
	const cost = cell?.pick ? cell.tried[cell.pick]?.cost : undefined
	return call === 'red' && (cost ?? Infinity) < MARGIN_COST ? 'margin' : undefined
}

/** FNV-1a: orders the draw blind to how a pair did, and stably as the board fills */
const hashOf = (text: string) =>
	[...text].reduce((hash, char) => Math.imul(hash ^ (char.codePointAt(0) ?? 0), 16_777_619) >>> 0, 2_166_136_261)

/** Round-robin across family blocks, each in hash order, so a short session still spans the families */
const spread = (pairs: readonly Pair[]) => {
	const blocks = R.values(
		R.groupBy(
			R.sortBy(pairs, (pair) => hashOf(pair.key)),
			(pair) => `${pair.from.family} → ${pair.to.family}`,
		),
	)
	return R.range(0, Math.max(0, ...blocks.map((block) => block.length))).flatMap((round) =>
		blocks.flatMap((block) => block[round] ?? []),
	)
}

/** No bad or open frame and no pop of MARGIN_PX or more */
const withinMargin = (tried: Tried | undefined) =>
	tried?.bad === 0 && tried.open === 0 && (tried.pops?.every((pop) => pop.px < MARGIN_PX) ?? false)

/** The bench's pick, or with `focus` its cheapest direct strategy within the margin: Via is the last resort, every via transition shown so far having looked undesirable */
const shownOf = ({ cell }: Pair, focus: string | null) => {
	if (!focus || !cell) return cell?.pick ?? null
	const direct = R.entries(cell.tried).filter(([key, tried]) => strategyOf(key).cut !== 'via' && withinMargin(tried))
	return (
		R.firstBy(direct, [([, tried]) => tried.cost ?? Infinity, 'asc'], ([key]) => STRATEGY_KEYS.indexOf(key))?.[0] ??
		cell.pick
	)
}

/** Draws without a verdict, `CLEAN_PER_MARGIN` clean to each margin; with `focus`, that projection's pairs within the margin, cheapest first */
const queueOf = (pairs: readonly Pair[], skipped: ReadonlySet<string>, focus: string | null) => {
	const open = pairs.filter((pair) => !pair.verdict && !skipped.has(pair.key))
	if (focus) {
		const triedOf = (pair: Pair) => {
			const shown = shownOf(pair, focus)
			return shown ? pair.cell?.tried[shown] : undefined
		}
		return R.sortBy(
			open.filter((pair) => (pair.from.name === focus || pair.to.name === focus) && withinMargin(triedOf(pair))),
			(pair) => triedOf(pair)?.cost ?? Infinity,
		)
	}
	const clean = spread(open.filter((pair) => drawOf(pair) === 'clean')).map((pair, i) => ({ pair, at: i }))
	const margin = spread(open.filter((pair) => drawOf(pair) === 'margin')).map((pair, i) => ({
		pair,
		at: (i + 1) * CLEAN_PER_MARGIN - 0.5,
	}))
	return R.sortBy([...clean, ...margin], (x) => x.at).map((x) => x.pair)
}

/**
 * How often eyes agree with the bench on a draw, counting verdicts given as drawn on the strategy the bench still picks
 * - `odds`: the chance the next agrees, by the rule of succession
 * - `toSure`: agreeing verdicts in a row until `odds` passes 99%
 */
const tallyOf = (pairs: readonly Pair[], draw: keyof typeof DRAWS) => {
	const judged = pairs.filter(
		(pair) => pair.verdict?.sampled && pair.verdict.strategy === pair.cell?.pick && drawOf(pair) === draw,
	)
	const agreed = judged.filter((pair) => pair.verdict?.color === DRAWS[draw].agrees).length
	const odds = (agreed + 1) / (judged.length + 2)
	return { n: judged.length, agreed, odds, toSure: Math.max(0, 100 * (judged.length - agreed) - judged.length + 99) }
}

/** One drawn pair, autoplaying the strategy the bench picks; the actions' keys work anywhere but a text field */
const Item = (props: {
	pair: Pair
	shown: Judgment['strategy'] | null
	canUndo: boolean
	onShow: () => void
	onAct: (action: Action, strategy: Judgment['strategy']) => void
}) => {
	const { pair, shown, canUndo, onShow, onAct } = props
	const [{ from, to, strategy }, setSetup] = useQueryStates(SETUP)
	const show = useEffectEvent(() => {
		onShow()
		void setSetup({ from: pair.from.name, to: pair.to.name, strategy: shown, compare: null })
	})
	const onKey = useEffectEvent((e: KeyboardEvent) => {
		const action = R.keys(ACTIONS).find((key) => key === e.key.toLowerCase())
		if (!action || e.metaKey || e.ctrlKey || e.altKey) return
		if (e.target instanceof Element && e.target.matches(TYPING)) return
		e.preventDefault()
		onAct(action, strategy)
	})
	useEffect(() => show(), [])
	useEffect(() => {
		const controller = new AbortController()
		window.addEventListener('keydown', (e) => onKey(e), { signal: controller.signal })
		return () => controller.abort()
	}, [])

	return (
		<>
			<div className='flex flex-wrap gap-2'>
				{R.entries(ACTIONS).map(([key, { label, className }]) => (
					<button
						key={key}
						type='button'
						className={cn('btn btn-sm', className)}
						disabled={key === 'u' && !canUndo}
						onClick={() => onAct(key, strategy)}
					>
						{label}
						<kbd className='kbd kbd-xs'>{key.toUpperCase()}</kbd>
					</button>
				))}
			</div>
			{from === pair.from.name && to === pair.to.name && <LabBody autoplay />}
		</>
	)
}

/** Dev-only verdict capture: drawn pairs one at a time, blind to the bench's call, so each verdict signs a pair off and measures how often the bench is right */
export const Review = () => {
	const { board, pairs, judge, errors } = usePairs()
	const [{ focus }, setSetup] = useQueryStates(SETUP)
	const [pinned, setPinned] = useState<string>()
	const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set())
	const [history, setHistory] = useState<readonly string[]>([])
	const queue = queueOf(pairs, skipped, focus)
	const current = queue.find((pair) => pair.key === pinned) ?? queue[0]
	const undo = () => {
		const last = history.at(-1)
		if (!last) return
		setHistory(history.slice(0, -1))
		setPinned(last)
		if (skipped.has(last)) setSkipped(skipped.difference(new Set([last])))
		else void judge(last)
	}
	const act = (action: Action, pair: Pair, strategy: Judgment['strategy']) => {
		if (action === 'u') return void undo()
		setHistory([...history, pair.key])
		if (action === 's') return void setSkipped(new Set(skipped).add(pair.key))
		return void judge(pair.key, { strategy, color: action === 'y' ? 'green' : 'red', note: '', sampled: !focus })
	}

	return (
		<main className='mx-auto flex max-w-5xl flex-col gap-4 p-4'>
			<Header />
			<section className='flex flex-col gap-1 text-sm'>
				<p>
					{queue.length} pairs to review{skipped.size > 0 && `, ${skipped.size} skipped`}
					{focus && (
						<>
							{` with ${focus}, none broken by ${MARGIN_PX} px or more `}
							<button type='button' className='btn btn-xs' onClick={() => void setSetup({ focus: null })}>
								Review all
							</button>
						</>
					)}
				</p>
				{R.keys(DRAWS).map((draw) => {
					const { n, agreed, odds, toSure } = tallyOf(pairs, draw)
					return (
						<p key={draw}>
							{DRAWS[draw].label}: you agreed on {agreed} of {n}, so the next agrees{' '}
							{odds.toLocaleString(undefined, { style: 'percent' })} likely
							{toSure ? `; 99% after ${toSure} more in a row` : ', past 99%'}
						</p>
					)
				})}
				{errors.map((error) => (
					<p key={error} className='text-error'>
						{error}
					</p>
				))}
			</section>
			{current ? (
				<Item
					key={current.key}
					pair={current}
					shown={shownOf(current, focus)}
					canUndo={history.length > 0}
					onShow={() => setPinned(current.key)}
					onAct={(action, strategy) => act(action, current, strategy)}
				/>
			) : (
				<p>{board.data ? 'Nothing left to review' : 'No board yet'}</p>
			)}
		</main>
	)
}
