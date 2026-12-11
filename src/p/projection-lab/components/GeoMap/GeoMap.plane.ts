import {
	type GeoProjection,
	type GeoRawProjection,
	geoClipRectangle,
	geoPath,
	geoProjection,
} from 'https://esm.sh/d3-geo'
import { DEGREES } from '../../utils/rotation.utils'
import type { ProjectionEntry } from './GeoMap.projections'

/** A rectangle in a raw's plane, y up: [west, south, east, north] */
export type Box = readonly [number, number, number, number]

/** The largest |x| or |y| `entry`'s raw reaches, when it has one: a front's Infinity is none */
export const finiteLimit = ({ limited }: ProjectionEntry) =>
	limited && Number.isFinite(limited.limit) ? limited.limit : undefined

/**
 * Where `entry` draws in its raw's plane: inside its limit when it has one, else its sphere's outline
 * - traced finer than its unit-scale projection would: at d3's √½ px there, Van der Grinten IV's outline lost its lobes' tops, and the box cut them off its end, 9.6 px
 */
export const extentOf = (entry: ProjectionEntry): Box => {
	const limit = finiteLimit(entry)
	if (limit !== undefined) return [-limit, -limit, limit, limit]
	const traced = geoProjection(entry.raw).scale(1).translate([0, 0]).preclip(entry.projection.preclip()).precision(1e-4)
	const [[left, top], [right, bottom]] = geoPath(traced).bounds({ type: 'Sphere' })
	return [left, -bottom, right, -top]
}

/**
 * A point of a raw's plane pulled radially into a disc `limit`·π/2 round, |p| → limit·atan(|p| / limit), or out of it by the inverse; the identity near the center, so an end drawn through both is itself
 * - a point bound for infinity lands on the disc's edge, along the way it heads off
 * - atan, against R·tanh(r / R) and R·r / (R + r) at the same range R and unit slope: bad frames 35 / 33 / 36 (Hammer → Conic conformal) and 59 / 59 / 60 (Wagner VII → Littrow), tanh adding 2 seams there; the far side's direction, not the map, sets where it laps
 */
const squeezed = (limit: number, [x, y]: readonly [number, number]): [number, number] => {
	const size = Math.hypot(x, y)
	if (size === Infinity) {
		const [toX, toY] = [Number.isFinite(x) ? 0 : Math.sign(x), Number.isFinite(y) ? 0 : Math.sign(y)]
		const scale = (limit * Math.PI) / 2 / Math.hypot(toX, toY)
		return [toX * scale, toY * scale]
	}
	if (!size) return [x, y]
	const scale = (limit * Math.atan(size / limit)) / size
	return [x * scale, y * scale]
}
/** Radians short of π/2 an unsqueezed angle stops, past which tan turns back: only a point both ends send to infinity reaches it */
const SQUEEZE_EDGE = 1e-12
const unsqueezed = (limit: number, x: number, y: number): [number, number] => {
	const size = Math.hypot(x, y)
	if (!size) return [x, y]
	const scale = (limit * Math.tan(Math.min(size / limit, Math.PI / 2 - SQUEEZE_EDGE))) / size
	return [x * scale, y * scale]
}

/** The raws lerped in the squeezed plane, so a point one sends to infinity moves outward steadily instead of jumping there at once */
export const lerpSqueezed =
	(from: GeoRawProjection, to: GeoRawProjection, t: number, limit: number): GeoRawProjection =>
	(longitude, latitude) => {
		const [x0, y0] = squeezed(limit, from(longitude, latitude))
		const [x1, y1] = squeezed(limit, to(longitude, latitude))
		return unsqueezed(limit, x0 + t * (x1 - x0), y0 + t * (y1 - y0))
	}

/**
 * `projection` drawing `raw`, cut to `box` in that raw's plane at whatever scale and translate its host sets when it draws
 * - d3 places a raw point (x, y) at translate + scale·(x − x₀, y₀ − y), (x₀, y₀) the raw's center; a host that sets an angle or a reflection, which none does, would tilt the box off it
 */
export const boxedIn = (projection: GeoProjection, raw: GeoRawProjection, [west, south, east, north]: Box) =>
	projection.postclip((sink) => {
		const scale = projection.scale()
		const [x, y] = projection.translate()
		const [longitude, latitude] = projection.center()
		const [centerX, centerY] = raw(longitude / DEGREES, latitude / DEGREES)
		return geoClipRectangle(
			x + scale * (west - centerX),
			y + scale * (centerY - north),
			x + scale * (east - centerX),
			y + scale * (centerY - south),
		)(sink)
	})

/** The box `t` of the way from `from` to `to`, side by side */
export const lerpBox = (from: Box, to: Box, t: number): Box => [
	from[0] + t * (to[0] - from[0]),
	from[1] + t * (to[1] - from[1]),
	from[2] + t * (to[2] - from[2]),
	from[3] + t * (to[3] - from[3]),
]
