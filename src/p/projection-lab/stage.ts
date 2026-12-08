import { type GeoPermissibleObjects, type GeoProjection, geoGraticule10 } from 'https://esm.sh/d3-geo'
import { feature, mesh } from 'https://esm.sh/topojson-client'
import { z } from 'https://esm.sh/zod'
import type { GeometryCollection, Topology } from 'topojson-specification'
import { fitProjectionToDrawing } from './components/GeoMap/GeoMap.draw'
import { type ProjectionEntry, resolveProjectionEntry } from './components/GeoMap/GeoMap.projections'
import type { RotationAngles } from './utils/rotation.utils'

const world = z
	.custom<Topology<{ land: GeometryCollection; countries: GeometryCollection }>>(
		(value) =>
			z.object({ objects: z.object({ land: z.object({}), countries: z.object({}) }) }).safeParse(value).success,
	)
	.parse(await (await fetch('https://cdn.jsdelivr.net/npm/world-atlas/countries-110m.json')).json())
export const LAND = feature(world, world.objects.land)
export const BORDERS = mesh(world, world.objects.countries, (a, b) => a !== b)
export const SPHERE = { type: 'Sphere' } as const
export const GRATICULE = geoGraticule10()
export const LAYERS = { sphere: SPHERE, graticule: GRATICULE, land: LAND, borders: BORDERS }
export const WIDTH = 960
export const HEIGHT = 600
/** Where the pen starts and the bench measures from; untilted, since a shared tilt draws every flat map oblique, and on S8 a 20° one cut clean pairs from 18 to 12 */
export const VIEW: RotationAngles = [-10, 0, 0]
export const VIA = 'Equirectangular'
/**
 * d3 resamples strokes to √½ px by default, and a subdivision flipping between two frames jumps a stroke by up to 3.6 px no blend made
 * - measured: those jumps read 0.00 px at 0.05 px, for ~20% more SVG bytes per frame and no measurable time
 */
const RESAMPLE_PX = 0.05

const ENTRIES = new Map<string, ProjectionEntry>()
export const pairOf = (fromName: string, toName: string, viaName: string) => ({
	from: resolveProjectionEntry(fromName, ENTRIES),
	to: resolveProjectionEntry(toName, ENTRIES),
	via: resolveProjectionEntry(viaName, ENTRIES),
})

/** A projection fitted in place to what it draws of `layers` in the map's box: the pen's map, its survey cards and the bench all draw through this */
export const drawOnStage = <K extends string>(
	projection: GeoProjection,
	layers: Record<K, GeoPermissibleObjects>,
	{ precision = RESAMPLE_PX, size = [WIDTH, HEIGHT] }: { precision?: number; size?: readonly [number, number] } = {},
) =>
	fitProjectionToDrawing(projection.precision(precision), layers, [
		[16, 16],
		[size[0] - 16, size[1] - 16],
	])
