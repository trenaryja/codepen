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
 * How far past its polygon rings' bounds, as a share of their width or height, a line may reach and still count toward the fit
 * - measured on 580 jobs of the 170-pair sample, the end's fit rescaling at t = 1e-6 to 1e-8 in: 0.4 cleared all 10 jobs of Transverse Mercator's stray graticule line and none went from under 1 px to over; 0.6 cleared 4, 0.8 one; 0.15 cleared 17 and put 6 over (Littrow → Gingery), 0.05 put 9 over, and the rings alone 23 of 2,478
 */
const STRAY_REACH = 0.4

/**
 * The bounds of a drawing: its polygon rings' (sphere, land), and the points of its open lines (graticule, borders) within `STRAY_REACH` of them; every point when the rings span no area
 * - a line reaching far past the rings is a stroke a blend sent off the map, not its size: Azimuthal equal-area → Transverse Mercator at t = 1e-6 had a graticule line 360 px past the globe, and fit the globe 183 px off from where its end draws it
 */
const boundsOf = (drawing: Record<string, ProjectedRun[]>) => {
	const runs = R.values(drawing).flat()
	const [rings, lines] = [runs.filter(({ closed }) => closed), runs.filter(({ closed }) => !closed)]
	const within = (counted: readonly ProjectedRun[], inside?: readonly [number, number, number, number]) => {
		let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity]
		for (const { points } of counted)
			for (let i = 0; i < points.length; i += 2) {
				const [x = NaN, y = NaN] = [points[i], points[i + 1]]
				if (!Number.isFinite(x) || !Number.isFinite(y)) continue
				if (inside && (!(x >= inside[0]) || !(x <= inside[2]) || !(y >= inside[1]) || !(y <= inside[3]))) continue
				left = Math.min(left, x)
				right = Math.max(right, x)
				top = Math.min(top, y)
				bottom = Math.max(bottom, y)
			}
		return [left, top, right, bottom] as const
	}
	const [left, top, right, bottom] = within(rings)
	if (!(right > left) || !(bottom > top)) return within(runs)
	const [reachX, reachY] = [STRAY_REACH * (right - left), STRAY_REACH * (bottom - top)]
	const [lineLeft, lineTop, lineRight, lineBottom] = within(lines, [
		left - reachX,
		top - reachY,
		right + reachX,
		bottom + reachY,
	])
	return [
		Math.min(left, lineLeft),
		Math.min(top, lineTop),
		Math.max(right, lineRight),
		Math.max(bottom, lineBottom),
	] as const
}

/**
 * Fits `projection` in place to the bounds of what it draws of `layers`, centered in `extent`, and returns that drawing per layer
 * - not d3's `fitExtent(extent, sphere)`: the sphere's outline bounds the drawing only for frames that neither fold nor tear; blends ran strokes 2× past it, and a cap round a seamed raw's antipode fit 1,920× too close
 * - one pass when the sphere's fit lands close: screen points are linear in scale and translate, so shrinking the drawing equals redrawing it, only finer resampled
 * - every layer counts toward the bounds, a line only within reach of the rings (`boundsOf`); one that shouldn't (a far marker) is drawn after, through `projection` itself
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
	const [left, top, right, bottom] = boundsOf(drawing)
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
