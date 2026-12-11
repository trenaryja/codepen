import { expect, test } from 'bun:test'
import { SHAPE_MEASURES, excursionOf } from './bench.shape'

const frames = (key: 'outlineRatio' | 'sizeAfter', values: number[]) =>
	values.map((value, i) => ({ t: i / (values.length - 1), [key]: value }))
const measure = (name: string) => {
	const found = SHAPE_MEASURES.find((m) => m.name === name)
	if (!found) throw new Error(`no measure ${name}`)
	return found
}

/** Clause: a non-relative measure whose ends are both 0 (a square outline's log ratio) still scores the interior against [0, 0] */
test('excursionOf scores a blend between two zero ends of a non-relative measure', () => {
	expect(excursionOf(frames('outlineRatio', [0, -0.1, -0.38, -0.1, 0]), measure('outline ratio'))).toEqual({
		excursion: 0.38,
		t: 0.5,
	})
})

/** Clause: a relative measure whose ends are both 0 has nothing to leave and is unscored */
test('excursionOf leaves a relative measure with two zero ends unscored', () => {
	expect(excursionOf(frames('sizeAfter', [0, 1, 0]), measure('size after fit'))).toBeUndefined()
})
