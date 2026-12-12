import { expect, test } from 'bun:test'
import { SHAPE_MEASURES, excursionOf, shapeFailures, zoomRateOf } from './bench.shape'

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

/** Clause: a size path that overshoots its end and returns reads as backtracking by the overshoot over the range top, at the frame furthest back */
test('excursionOf reads the backtrack of a path that passes its end and turns back', () => {
	const found = excursionOf(frames('sizeAfter', [200, 150, 100, 120]), measure('size backtrack'))
	expect(found?.excursion).toBeCloseTo(20 / 200)
	expect(found?.t).toBe(1)
})

/** Clause: a path that moves at constant speed reads pace 1, and one that spends its change in one interior step reads it as a multiple of the even pace */
test('excursionOf reads the pace of the fastest interior step against the even pace', () => {
	const even = frames('sizeAfter', [100, 90, 81, 72.9, 65.61, 59.049])
	expect(excursionOf(even, measure('size pace'))?.excursion).toBeCloseTo(1)
	const rushed = frames('sizeAfter', [100, 100, 100, 50, 50, 50])
	expect(excursionOf(rushed, measure('size pace'))?.excursion).toBeCloseTo(5)
})

const PACE_T = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1]
const decay = (i: number) => 100 * 0.8 ** i

/** Clause: a zero size is skipped, not read as an infinite step, and a frame missing from the interior widens its step's t instead of reading as an even grid */
test('excursionOf reads pace over the t a step spans and skips a zero size', () => {
	const zeroed = PACE_T.map((t, i) => ({ t, sizeAfter: i === 4 ? 0 : decay(i) }))
	expect(excursionOf(zeroed, measure('size pace'))?.excursion).toBeCloseTo(1)
	const missing = PACE_T.map((t, i) => ({ t, sizeAfter: i === 4 ? undefined : decay(i) }))
	expect(excursionOf(missing, measure('size pace'))?.excursion).toBeCloseTo(1)
})

/** Clause: the zoom rate is the largest change of the log size per unit t, read at the middle of its step, and a margin leaves out the steps at the ends */
test('zoomRateOf reads the peak log size change per t and ignores steps within the margin', () => {
	const path = [0, 0.1, 0.5, 1].map((t, i) => ({ t, value: [100, 50, 50, 50][i] ?? 0 }))
	const found = zoomRateOf(path)
	expect(found?.excursion).toBeCloseTo(Math.LN2 / 0.1)
	expect(found?.t).toBeCloseTo(0.05)
	expect(zoomRateOf(path, 0.1)?.excursion).toBeCloseTo(0)
})

/** Clause: a zero size is skipped and its step spans the gap, so a size 0 is not read as an infinite rate */
test('zoomRateOf skips a zero size', () => {
	const path = [0, 0.5, 1].map((t, i) => ({ t, value: [100, 0, 100][i] ?? 0 }))
	expect(zoomRateOf(path)?.excursion).toBeCloseTo(0)
})

/** Clause: a fast zoom within the end margin is no failure, and the same zoom mid-blend fails on `zoom rate off the ends` */
test('shapeFailures fails a fast zoom mid-blend and not one at an end', () => {
	const ts = [0, 0.01, 0.2, 0.4, 0.6, 0.8, 1]
	const at = (sizes: number[]) => ts.map((t, i) => ({ t, sizeAfter: sizes[i] }))
	expect(shapeFailures(at([300, 100, 100, 100, 100, 100, 100]))).not.toContain('zoom rate off the ends')
	expect(shapeFailures(at([300, 300, 300, 100, 100, 100, 100]))).toContain('zoom rate off the ends')
})
