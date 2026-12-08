/** A combobox: unfocused, focused with its list closed, or open on a typed query with one option active */
export type ComboboxState =
	{ mode: 'idle' } | { mode: 'focused' } | { mode: 'open'; query: string; active: number; origin: string }

/** `press`: the input clicked while it holds focus; `point`: the pointer moved over an option; `pick`: an option clicked; `step`: an arrow key */
export type ComboboxEvent =
	| { type: 'focus' | 'press' | 'blur' | 'enter' | 'escape' }
	| { type: 'type'; query: string }
	| { type: 'step'; by: number }
	| { type: 'point' | 'pick'; index: number }

const wrap = (index: number, length: number) => ((index % length) + length) % length

/**
 * One transition of a combobox over string options, pure so any markup can render it
 * - `value` comes back when the event changes the selection, for the host to commit then: arrows change it live, open or closed, and Escape restores the value the list opened on
 * - `matches`: the options the current query keeps, in the order the list shows them
 */
export const comboboxStep = (
	state: ComboboxState,
	event: ComboboxEvent,
	{ value, options, matches }: { value: string; options: readonly string[]; matches: readonly string[] },
) => {
	const opened = { mode: 'open', query: '', active: options.indexOf(value), origin: value } as const
	const focused = { mode: 'focused' } as const
	switch (event.type) {
		case 'focus':
			return { state: opened }
		case 'press':
			return { state: state.mode === 'open' ? state : opened }
		case 'blur':
			return { state: { mode: 'idle' } as const }
		case 'type':
			return {
				state: { ...opened, query: event.query, active: 0, origin: state.mode === 'open' ? state.origin : value },
			}
		case 'step': {
			if (state.mode === 'focused')
				return { state, value: options[wrap(options.indexOf(value) + event.by, options.length)] }
			if (state.mode !== 'open' || !matches.length) return { state }
			const active = wrap(state.active + event.by, matches.length)
			return { state: { ...state, active }, value: matches[active] }
		}
		case 'enter':
			return state.mode === 'open' ? { state: focused, value: matches[state.active] } : { state: opened }
		case 'escape':
			return state.mode === 'open' ? { state: focused, value: state.origin } : { state }
		case 'point':
			return {
				state: state.mode === 'open' && state.active !== event.index ? { ...state, active: event.index } : state,
			}
		case 'pick':
			return { state: focused, value: matches[event.index] }
	}
}
