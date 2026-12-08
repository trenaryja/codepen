import { type GeoContext, type GeoPermissibleObjects, type GeoProjection, geoStream } from 'https://esm.sh/d3-geo'
import * as R from 'https://esm.sh/remeda'

/** One stroke as drawn, as flat x, y pairs; `closed` when it rings a polygon, so its last point joins its first */
export type ProjectedRun = { points: number[]; closed: boolean }
type Extent = [[number, number], [number, number]]

/** Each layer streamed through the projection, clip and resampling included, as screen runs; a lone point is a run of one */
const project = <K extends string>(projection: GeoProjection, layers: Record<K, GeoPermissibleObjects>) =>
	R.mapValues(layers, (object) => {
		const runs: ProjectedRun[] = []
		let line: number[] | undefined
		let inPolygon = false
		geoStream(
			object,
			projection.stream({
				point: (x, y) => {
					if (line) line.push(x, y)
					else runs.push({ points: [x, y], closed: false })
				},
				lineStart: () => void runs.push({ points: (line = []), closed: inPolygon }),
				lineEnd: () => {
					if (!line?.length) runs.pop()
					line = undefined
				},
				polygonStart: () => void (inPolygon = true),
				polygonEnd: () => void (inPolygon = false),
			}),
		)
		return runs
	})

/**
 * Fits `projection` in place to the bounds of what it draws of `layers`, centered in `extent`, and returns that drawing per layer
 * - not d3's `fitExtent(extent, sphere)`: the sphere's outline bounds the drawing only for frames that neither fold nor tear; blends ran strokes 2× past it, and a cap round a seamed raw's antipode fit 1,920× too close
 * - one pass when the sphere's fit lands close: screen points are linear in scale and translate, so shrinking the drawing equals redrawing it, only finer resampled
 * - every layer counts toward the bounds; one that shouldn't (a far marker) is drawn after, through `projection` itself
 */
export const fitProjectionToDrawing = <K extends string>(
	projection: GeoProjection,
	layers: Record<K, GeoPermissibleObjects>,
	extent: Extent,
) => {
	const [scale, translate] = [projection.scale(), projection.translate()]
	// A sphere clipped to a point fits at scale Infinity, every point NaN: Cap's radius 0 on Ginzburg IX → Cubic within 3e-6 of its end
	if (!Number.isFinite(projection.fitExtent(extent, { type: 'Sphere' }).scale()))
		projection.scale(scale).translate(translate)
	const drawing = project(projection, layers)
	let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity]
	for (const runs of R.values(drawing))
		for (const { points } of runs)
			for (let i = 0; i < points.length; i += 2) {
				const [x = NaN, y = NaN] = [points[i], points[i + 1]]
				if (!Number.isFinite(x) || !Number.isFinite(y)) continue
				left = Math.min(left, x)
				right = Math.max(right, x)
				top = Math.min(top, y)
				bottom = Math.max(bottom, y)
			}
	const [[x0, y0], [x1, y1]] = extent
	const k = Math.min((x1 - x0) / (right - left), (y1 - y0) / (bottom - top))
	// Nothing drawn, or a single point: no size to fit
	if (!(k > 0) || !(k < Infinity)) return drawing
	const [dx, dy] = [(x0 + x1 - k * (left + right)) / 2, (y0 + y1 - k * (top + bottom)) / 2]
	const [tx, ty] = projection.translate()
	projection.scale(k * projection.scale()).translate([k * tx + dx, k * ty + dy])
	// Growing spaces resampled points past precision; shrinking past ½ kept 16-18× a fresh draw's points (cap round a seamed raw's antipode), 0.5-1 at most 1.10× (2400 frames)
	if (k > 1 || k < 0.5) return project(projection, layers)
	for (const runs of R.values(drawing))
		for (const { points } of runs)
			for (let i = 0; i < points.length; i += 2) {
				points[i] = k * (points[i] ?? NaN) + dx
				points[i + 1] = k * (points[i + 1] ?? NaN) + dy
			}
	return drawing
}

/** Traces runs onto a canvas context, a `Path2D` or d3-path's `pathRound()` for SVG; a lone point traces as a bare `moveTo`, its marker the caller's */
export const traceRuns = <C extends Pick<GeoContext, 'moveTo' | 'lineTo' | 'closePath'>>(
	runs: readonly ProjectedRun[],
	context: C,
) => {
	for (const { points, closed } of runs) {
		context.moveTo(points[0] ?? NaN, points[1] ?? NaN)
		for (let i = 2; i < points.length; i += 2) context.lineTo(points[i] ?? NaN, points[i + 1] ?? NaN)
		if (closed) context.closePath()
	}
	return context
}
