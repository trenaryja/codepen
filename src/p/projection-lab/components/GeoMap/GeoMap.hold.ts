import * as R from 'https://esm.sh/remeda'

/** Steps of t a hold reads every edge at */
const HOLD_STEPS = 32
/** Radians per unit t a held edge moves at most toward a fold's birth or past a fold's death */
const HOLD_RATE = Math.PI
/** Radians under a pixel: of the hold's clock between the two reads around a jump, so an edge starts toward a fold's birth, or past its death, under a pixel from it; and of the smallest jump read */
const HOLD_RESOLUTION = Math.PI / 2048
/** Halvings at most toward a jump, so one at an end, where the clock runs to infinity, stops */
const HOLD_DEPTH = 24
/** Short of each end, where its own band and domain take over */
const HOLD_END = 1e-9

/** Radians a held edge may have moved by `t`: HOLD_RATE per unit t, then, within a step of an end, off to infinity as 1 / distance², so each end draws at its live edges: an edge racing to a fold's death at t = 1 held Stereographic -> Conic equal-area 55 px off its end */
const clock = (t: number) => {
	const fromEnd = Math.min(t, 1 - t)
	const step = 1 / HOLD_STEPS
	const eased = fromEnd < step ? step * (2 - step / fromEnd) : fromEnd
	return HOLD_RATE * (t < 0.5 ? eased : 1 - eased)
}

/**
 * `edgesAt` read over t, then each edge held under its live value and under every read plus the clock's distance from it
 * - an edge at the live first fold jumps where a fold region is born or dies: Orthographic -> Stereographic's cap 120° -> 160.5° at t = 0.1483, 27 px
 * - read on first use, or ahead of it through `readUntil`, so a caller drawing one t of a leg it never reaches pays nothing
 */
export const holdOf = (edgesAt: (t: number) => readonly (() => number)[]) => {
	type Read = { at: number; value: number }
	const series: Read[][] = []
	/** `edges` at `t`, every edge when not given */
	const read = (t: number, edges?: readonly number[]) => {
		const all = edgesAt(t)
		return (edges ?? R.range(0, all.length)).map((edge) => {
			const value = all[edge]?.() ?? Infinity
			;(series[edge] ??= []).push({ at: clock(t), value })
			return value
		})
	}
	/** Every read, yielding after each so a caller can spread them over slices */
	const reads = (function* readAll() {
		/** One edge's values at an interval's ends, the jump its parent read, and whether that shrank from its own parent's */
		type Probe = { edge: number; low: number; high: number; jump: number; shrinking: boolean }
		/**
		 * Both halves around every jump, sized as the gap between the halves' changes: a jump keeps that size as its interval halves, a square root's shrinks to 0.71, a kink's to 0.5, a curve's to 0.25
		 * - the gap, not each half's own change, so the slope a jump rides cancels out: a ratio of changes lost Stereographic -> Conic equal-area's 3.5° at t = 0.991 under a steeper slope, 8.6 px
		 * - dropped after shrinking under 0.6 twice running, not once: a kink beside that jump read 7.3° over the step around both, 3.5° over the half around the jump alone
		 * - dropped at all, not bisected down regardless: that read 1.1-1.5× the fold tests
		 */
		function* refine(low: number, high: number, probes: readonly Probe[], level: number): Generator<void> {
			if (level >= HOLD_DEPTH || clock(high) - clock(low) <= HOLD_RESOLUTION) return
			const mid = (low + high) / 2
			const values = read(
				mid,
				probes.map((x) => x.edge),
			)
			yield
			const jumps = R.filter(
				probes.map((probe, index) => {
					const value = values[index] ?? Infinity
					const jump = Math.abs(2 * value - probe.low - probe.high)
					const shrinking = jump < 0.6 * probe.jump
					return jump > HOLD_RESOLUTION && (!shrinking || !probe.shrinking)
						? { ...probe, mid: value, jump, shrinking }
						: undefined
				}),
				R.isDefined,
			)
			if (!jumps.length) return
			yield* refine(
				low,
				mid,
				jumps.map((x) => ({ ...x, high: x.mid })),
				level + 1,
			)
			yield* refine(
				mid,
				high,
				jumps.map((x) => ({ ...x, low: x.mid })),
				level + 1,
			)
		}
		const grid: { t: number; values: number[] }[] = []
		for (const step of R.range(0, HOLD_STEPS + 1)) {
			const t = R.clamp(step / HOLD_STEPS, { min: HOLD_END, max: 1 - HOLD_END })
			grid.push({ t, values: read(t) })
			yield
		}
		for (const [start, end] of R.zip(grid, grid.slice(1))) {
			// Every edge that moves at all: a jump against the slope it rides can net any change across a step
			const probes = R.filter(
				start.values.map((low, edge) => {
					const high = end.values[edge] ?? low
					return high === low ? undefined : { edge, low, high, jump: 0, shrinking: false }
				}),
				R.isDefined,
			)
			if (probes.length) yield* refine(start.t, end.t, probes, 0)
		}
	})()
	let done = false
	/** Reads on until `deadline`, a `performance.now()`; true once every read is in */
	const readUntil = (deadline: number) => {
		while (!done && performance.now() < deadline) done = Boolean(reads.next().done)
		return done
	}
	return {
		readUntil,
		hold: (t: number, live: readonly number[]) => {
			readUntil(Infinity)
			const now = clock(t)
			return live.map((edge, i) =>
				(series[i] ?? []).reduce((held, { at, value }) => Math.min(held, value + Math.abs(now - at)), edge),
			)
		},
	}
}
