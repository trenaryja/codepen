import { cn } from '@trenaryja/ui/utils'
import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ASKS, type Ask, type Asks, type Scene, asksSchema } from './pen-asks'
import { localEvent, localUrlHere } from './pen-local'

/** Dev-only: the dev server injects this into a pen page when the pen has an asks file */
const ASKS_URL = localUrlHere(ASKS)
const FLIP_MS = 700

/** Merges `query` into the URL, then fires popstate, which nuqs's React adapter syncs from */
const applyQuery = (query: string) => {
	const url = new URL(location.href)
	for (const [key, value] of new URLSearchParams(query))
		if (value) url.searchParams.set(key, value)
		else url.searchParams.delete(key)

	history.replaceState(history.state, '', url)
	dispatchEvent(new PopStateEvent('popstate'))
}

/** Collapsing hides the card rather than unmounting it, so a scene keeps flipping while the whole page shows */
const AskCard = (props: {
	ask: Ask
	hidden: boolean
	onWatch: () => void
	onSend: (answer: { option: string; note: string }) => Promise<unknown>
}) => {
	const { ask, hidden, onWatch } = props
	const [scene, setScene] = useState<Scene>()
	const [option, setOption] = useState(ask.answer?.option ?? '')
	const [note, setNote] = useState(ask.answer?.note ?? '')
	const [sending, setSending] = useState(false)

	useEffect(() => {
		if (!scene?.flip) return
		const { flip } = scene
		let side = 0
		const timer = setInterval(() => applyQuery(`t=${flip[(side = 1 - side)]}`), FLIP_MS)
		return () => clearInterval(timer)
	}, [scene])

	const show = (next?: Scene) => {
		setScene(next)
		if (!next) return
		applyQuery(next.flip ? `${next.query}&t=${next.flip[0]}` : next.query)
		onWatch()
	}

	return (
		<div hidden={hidden} className='flex flex-col gap-3'>
			<h2 className='font-bold'>{ask.question}</h2>
			{ask.scenes.length > 0 && (
				<div className='flex flex-wrap gap-1'>
					{ask.scenes.map((x) => (
						<button
							key={x.label}
							type='button'
							className={cn('btn btn-xs', x === scene && 'btn-primary')}
							onClick={() => show(x === scene ? undefined : x)}
						>
							{x.label}
						</button>
					))}
				</div>
			)}
			{ask.options.map((x) => (
				<label key={x.id} className='flex cursor-pointer items-start gap-2 text-sm'>
					<input
						type='radio'
						className='radio radio-sm mt-0.5'
						name={ask.id}
						checked={option === x.id}
						onChange={() => {
							setOption(x.id)
							if (x.scene) show(x.scene)
						}}
					/>
					<span>
						<span className='font-semibold'>{x.label}</span>
						{x.detail && <span className='block opacity-70'>{x.detail}</span>}
					</span>
				</label>
			))}
			<textarea
				className='textarea textarea-sm w-full'
				placeholder='Note, or an answer none of these covers'
				value={note}
				onChange={(e) => setNote(e.currentTarget.value)}
			/>
			<button
				type='button'
				className='btn btn-sm btn-primary'
				disabled={sending || (!option && !note)}
				onClick={() => {
					setSending(true)
					void props.onSend({ option, note }).finally(() => setSending(false))
				}}
			>
				{ask.answer ? 'Change answer' : 'Send'}
			</button>
			{ask.answer && <p className='text-success text-xs'>Sent {new Date(ask.answer.at).toLocaleTimeString()}</p>}
			{ask.detail && <p className='text-sm whitespace-pre-line opacity-80'>{ask.detail}</p>}
		</div>
	)
}

const AsksPanel = () => {
	const [asks, setAsks] = useState<Asks['asks']>([])
	const [error, setError] = useState('')
	const [shownId, setShownId] = useState<string>()
	const [open, setOpen] = useState(true)
	const panel = useRef<HTMLElement>(null)

	useEffect(() => {
		const load = () =>
			fetch(ASKS_URL)
				.then(async (res) => asksSchema.safeParse(res.status === 200 ? await res.json() : { asks: [] }))
				.then((parsed) => {
					setError(parsed.error?.message ?? '')
					if (parsed.data) setAsks(parsed.data.asks)
				})
		// Bun's types for import.meta.hot shadow Vite's and pass no payload, so every panel refetches its own pen's file
		const onAsks = () => void load()
		onAsks()
		import.meta.hot.on(localEvent(ASKS), onAsks)
		return () => import.meta.hot.off(localEvent(ASKS), onAsks)
	}, [])

	const waiting = asks.filter((x) => !x.answer)
	const shown = waiting.length > 0 || error !== ''
	useEffect(() => {
		document.body.classList.toggle('lg:pr-(--container-sm)', shown && open)
	}, [shown, open])

	if (!shown) return null
	const index = Math.max(
		0,
		asks.findIndex((x) => x.id === (shownId ?? waiting[0]?.id)),
	)
	const ask = asks[index]
	// Only the phone sheet spans from the left edge, and it covers the map a scene sets up
	const watch = () => void (panel.current?.offsetLeft === 0 && setOpen(false))

	return (
		<aside
			ref={panel}
			className={cn(
				'bg-base-200 fixed z-50 flex flex-col gap-3 shadow-xl',
				open
					? 'inset-x-0 bottom-0 max-h-[45vh] overflow-auto px-4 pb-4 lg:top-0 lg:left-auto lg:max-h-none lg:w-sm'
					: 'rounded-box right-4 bottom-4 px-2',
			)}
		>
			<header className='bg-base-200 sticky top-0 z-10 flex items-center gap-2 py-2'>
				<button type='button' className='btn btn-ghost btn-xs grow justify-start' onClick={() => setOpen(!open)}>
					Asks · {waiting.length} waiting
				</button>
				{open && asks.length > 1 && (
					<div className='join'>
						<button
							type='button'
							className='btn btn-xs join-item'
							disabled={index === 0}
							onClick={() => setShownId(asks[index - 1]?.id)}
						>
							‹
						</button>
						<span className='btn btn-xs join-item pointer-events-none'>
							{index + 1} / {asks.length}
						</span>
						<button
							type='button'
							className='btn btn-xs join-item'
							disabled={index === asks.length - 1}
							onClick={() => setShownId(asks[index + 1]?.id)}
						>
							›
						</button>
					</div>
				)}
			</header>
			{open && error && <pre className='text-error text-xs whitespace-pre-wrap'>{error}</pre>}
			{ask && (
				<AskCard
					key={ask.id}
					ask={ask}
					hidden={!open}
					onWatch={watch}
					onSend={async (answer) => {
						const at = new Date().toISOString()
						const answered = asks.map((x) => (x.id === ask.id ? { ...x, answer: { ...answer, at } } : x))
						return fetch(ASKS_URL, { method: 'PUT', body: JSON.stringify({ asks: answered }) })
					}}
				/>
			)}
		</aside>
	)
}

const root = document.createElement('div')
document.body.append(root)
createRoot(root).render(<AsksPanel />)
