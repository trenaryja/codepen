import { type GeoProjection, geoStream } from 'https://esm.sh/d3-geo'
import * as R from 'https://esm.sh/remeda'
import { DEGREES } from '../utils/rotation.utils'

/** Points spread evenly over the sphere (a Fibonacci lattice) whose screen positions say how fast the map moves; distance between strokes can't, since a stroke sliding along itself reads as still */
const TRACKED = R.times(2000, (i): [number, number] => {
	const height = 1 - (2 * (i + 0.5)) / 2000
	const turn = i * Math.PI * (3 - Math.sqrt(5))
	return [Math.atan2(Math.sin(turn), Math.cos(turn)) * DEGREES, Math.asin(height) * DEGREES]
})

/** Where each tracked point lands on screen, NaN where the clip hides it */
export const trackedPositions = (projection: GeoProjection) =>
	TRACKED.map((coordinates) => {
		let position = [NaN, NaN]
		const sink = {
			point: (x: number, y: number) => void (position = [x, y]),
			lineStart: () => {},
			lineEnd: () => {},
			polygonStart: () => {},
			polygonEnd: () => {},
		}
		geoStream({ type: 'Point', coordinates }, projection.stream(sink))
		return position
	})

const onStage = ([x = NaN, y = NaN]: readonly number[], [width, height]: readonly [number, number]) =>
	x >= 0 && y >= 0 && x <= width && y <= height

/** Mean px the tracked points visible in both frames moved between them; one pair of frames' share of the map's on-screen speed */
export const meanMotion = (from: number[][], to: number[][], size: readonly [number, number]) => {
	const moves = R.zip(from, to)
		.filter(([a, b]) => [...a, ...b].every(Number.isFinite) && (onStage(a, size) || onStage(b, size)))
		.map(([[ax = 0, ay = 0], [bx = 0, by = 0]]) => Math.hypot(bx - ax, by - ay))
	return moves.length ? R.mean(moves) : 0
}
