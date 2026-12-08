import { ThemePicker } from 'https://esm.sh/@trenaryja/ui'
import { createParser, parseAsBoolean, parseAsStringLiteral, useQueryState } from 'https://esm.sh/nuqs'
import React from 'https://esm.sh/react'
import * as R from 'https://esm.sh/remeda'
import { z } from 'https://esm.sh/zod'
import {
	CUTS,
	CUT_KEYS,
	STRATEGY_KEYS,
	TURNS,
	TURN_KEYS,
	strategyKeyOf,
	strategyOf,
} from './components/GeoMap/GeoMap.interpolate'
import { PROJECTION_CATALOG } from './components/GeoMap/GeoMap.projections'
import { VIA, VIEW } from './stage'
import type { RotationAngles } from './utils/rotation.utils'

export const NAMES = PROJECTION_CATALOG.map((x) => x.name)
const MODES = ['lab', 'shuffle', 'board', 'review'] as const
export const SETUP = {
	mode: parseAsStringLiteral(MODES).withDefault('lab'),
	from: parseAsStringLiteral(NAMES).withDefault('Orthographic'),
	to: parseAsStringLiteral(NAMES).withDefault('Natural Earth'),
	via: parseAsStringLiteral(NAMES).withDefault(VIA),
	strategy: parseAsStringLiteral(STRATEGY_KEYS).withDefault('lune'),
	/** A second strategy drawn beside the first, on the same pair and t */
	compare: parseAsStringLiteral(STRATEGY_KEYS),
	view: createParser({
		parse: (text) => z.tuple([z.number(), z.number(), z.number()]).safeParse(text.split(',').map(Number)).data ?? null,
		serialize: (view: RotationAngles) => view.join(','),
	}).withDefault(VIEW),
	failures: parseAsBoolean.withDefault(true),
	survey: parseAsBoolean.withDefault(false),
	hold: parseAsBoolean.withDefault(false),
	/** Draws land, graticule and rim at full strength: a consumer's styling may show what this palette mutes */
	contrast: parseAsBoolean.withDefault(false),
	/** Review only this projection's pairs, every one the bench doesn't call broken by MARGIN_PX or more */
	focus: parseAsStringLiteral(NAMES),
}

export const Header = () => {
	const [mode, setMode] = useQueryState('mode', SETUP.mode)
	return (
		<header className='flex flex-wrap items-center justify-between gap-2'>
			<h1 className='text-2xl font-bold'>Projection lab</h1>
			<div role='tablist' className='tabs tabs-box'>
				{MODES.map((key) => (
					<input
						key={key}
						type='radio'
						name='mode'
						role='tab'
						className='tab'
						aria-label={R.capitalize(key)}
						checked={key === mode}
						onChange={() => void setMode(key)}
					/>
				))}
			</div>
			<ThemePicker />
		</header>
	)
}

export const StrategyPicker = () => {
	const [strategy, setStrategy] = useQueryState('strategy', SETUP.strategy)
	const { cut, turn } = strategyOf(strategy)
	return (
		<div className='flex flex-wrap gap-2'>
			<div className='join max-w-full overflow-x-auto'>
				{CUT_KEYS.map((key) => (
					<input
						key={key}
						type='radio'
						name='cut'
						className='join-item btn'
						aria-label={CUTS[key].label}
						title={CUTS[key].blurb}
						checked={key === cut}
						onChange={() => void setStrategy(strategyKeyOf(key, turn))}
					/>
				))}
			</div>
			<div className='join'>
				{TURN_KEYS.map((key) => (
					<input
						key={key}
						type='radio'
						name='turn'
						className='join-item btn'
						aria-label={TURNS[key].label}
						title={TURNS[key].blurb}
						checked={key === turn}
						onChange={() => void setStrategy(strategyKeyOf(cut, key))}
					/>
				))}
			</div>
		</div>
	)
}
