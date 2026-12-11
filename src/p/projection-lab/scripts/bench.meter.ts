/**
 * Wall ms a job's work has spent so far, by kind; a caller reads it before and after a stage to split the stage
 * - `build`: projections built, `draw`: frames fitted and drawn, `sample`: strokes sampled, `compare`: stroke samples set against each other (`hausdorff`), `raster`: ink rasterized and compared
 * - the kinds do not overlap: each call is timed at its outermost
 */
export const KINDS = ['build', 'draw', 'sample', 'compare', 'raster'] as const
export type Meter = Record<(typeof KINDS)[number], number>
export const meterOf = (): Meter => ({ build: 0, draw: 0, sample: 0, compare: 0, raster: 0 })
/** `f`'s result, its wall time added to `meter[kind]` when there is a meter */
export const lap = <T>(meter: Meter | undefined, kind: keyof Meter, f: () => T): T => {
	if (!meter) return f()
	const start = performance.now()
	const value = f()
	meter[kind] += performance.now() - start
	return value
}
