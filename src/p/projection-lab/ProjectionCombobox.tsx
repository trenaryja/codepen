import { Input } from 'https://esm.sh/@trenaryja/ui'
import { cn } from 'https://esm.sh/@trenaryja/ui/utils'
import React, { useId, useRef, useState } from 'https://esm.sh/react'
import { flushSync } from 'https://esm.sh/react-dom'
import * as R from 'https://esm.sh/remeda'
import { type ComboboxEvent, type ComboboxState, comboboxStep } from './combobox'
import { PROJECTION_CATALOG } from './components/GeoMap/GeoMap.projections'

const NAMES = PROJECTION_CATALOG.map((x) => x.name)

/** A projection picked by typing any words of its name or family, the open list grouping matches by family; arrows change the projection live, open or closed */
export const ProjectionCombobox = (props: { label: string; value: string; onChange: (name: string) => void }) => {
	const listId = useId()
	const listRef = useRef<HTMLDivElement>(null)
	const [state, setState] = useState<ComboboxState>({ mode: 'idle' })
	type Reveal = 'center' | 'nearest'
	const words = state.mode === 'open' ? state.query.toLowerCase().split(/\s+/).filter(Boolean) : []
	const matches = PROJECTION_CATALOG.filter(({ name, family }) =>
		words.every((word) => `${name} ${family}`.toLowerCase().includes(word)),
	)
	const active = state.mode === 'open' ? state.active : -1
	/** Scrolls the list to show option `i`, with its family's heading when it leads the group */
	const scrollTo = (i: number, how: Reveal) => {
		const [list, option] = [listRef.current, document.getElementById(`${listId}-${i}`)]
		if (!list || !option) return
		const leads = !option.previousElementSibling?.matches('[role=option]')
		const top = leads ? (option.parentElement?.offsetTop ?? option.offsetTop) : option.offsetTop
		const bottom = option.offsetTop + option.offsetHeight
		if (how === 'center') list.scrollTop = option.offsetTop - (list.clientHeight - option.offsetHeight) / 2
		else if (top < list.scrollTop) list.scrollTop = top
		else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight
	}
	/** `reveal`: how to scroll to the active option; only keys and opening scroll, so the pointer and wheel keep the list where they leave it */
	const send = (event: ComboboxEvent, reveal?: Reveal) => {
		const next = comboboxStep(state, event, { value: props.value, options: NAMES, matches: matches.map((x) => x.name) })
		// Synchronous, so an opening list is laid out before it scrolls
		flushSync(() => setState(next.state))
		if (next.value !== undefined && next.value !== props.value) props.onChange(next.value)
		if (reveal && next.state !== state && next.state.mode === 'open') scrollTo(next.state.active, reveal)
	}

	return (
		<div className={cn('dropdown', state.mode !== 'open' && 'dropdown-close')}>
			<label className='floating-label'>
				<span>{props.label}</span>
				<Input
					role='combobox'
					aria-expanded={state.mode === 'open'}
					aria-controls={listId}
					aria-autocomplete='list'
					aria-activedescendant={matches[active] && `${listId}-${active}`}
					placeholder={props.value}
					value={state.mode === 'open' ? state.query : state.mode === 'focused' ? '' : props.value}
					onFocus={() => send({ type: 'focus' }, 'center')}
					onClick={() => send({ type: 'press' }, 'center')}
					onBlur={() => send({ type: 'blur' })}
					onChange={(e) => send({ type: 'type', query: e.currentTarget.value }, 'nearest')}
					onKeyDown={(e) => {
						if (e.key === 'Enter') send({ type: 'enter' }, 'center')
						else if (e.key === 'Escape') send({ type: 'escape' })
						else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
							e.preventDefault()
							send({ type: 'step', by: e.key === 'ArrowDown' ? 1 : -1 }, 'nearest')
						}
					}}
				/>
			</label>
			{/* Keeps focus in the input, so a click picks before the blur closes the list */}
			<div
				ref={listRef}
				id={listId}
				role='listbox'
				tabIndex={-1}
				aria-label={props.label}
				className='dropdown-content rounded-box bg-base-200 max-h-80 w-max min-w-full overflow-y-auto p-2 shadow'
				onMouseDown={(e) => e.preventDefault()}
			>
				{R.entries(R.groupBy(matches, (x) => x.family)).map(([family, members]) => (
					<div key={family} role='group' aria-label={family}>
						<div className='text-base-content/40 px-3 py-2 text-sm font-semibold'>{family}</div>
						{members.map((entry) => {
							const i = matches.indexOf(entry)
							return (
								<button
									key={entry.name}
									type='button'
									id={`${listId}-${i}`}
									role='option'
									tabIndex={-1}
									aria-selected={i === active}
									className='rounded-field aria-selected:bg-neutral aria-selected:text-neutral-content block w-full cursor-pointer px-3 py-1.5 text-left'
									// Move, not enter: a list scrolled by keys slides options under a still pointer
									onMouseMove={() => send({ type: 'point', index: i })}
									onClick={() => send({ type: 'pick', index: i })}
								>
									{entry.name}
								</button>
							)
						})}
					</div>
				))}
			</div>
		</div>
	)
}
