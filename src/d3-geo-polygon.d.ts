declare module 'd3-geo-polygon' {
	import type { GeoProjection, GeoStream } from 'd3-geo'
	import type { MultiPolygon } from 'geojson'

	type Factory = () => GeoProjection
	export const geoAirocean: Factory,
		geoBerghaus: Factory,
		geoCahillKeyes: Factory,
		geoCox: Factory,
		geoCubic: Factory,
		geoDeltoidal: Factory,
		geoDodecahedral: Factory,
		geoGingery: Factory,
		geoHealpix: Factory,
		geoIcosahedral: Factory,
		geoImago: Factory,
		geoInterruptedBoggs: Factory,
		geoInterruptedHomolosine: Factory,
		geoInterruptedMollweide: Factory,
		geoInterruptedMollweideHemispheres: Factory,
		geoInterruptedSinuMollweide: Factory,
		geoInterruptedSinusoidal: Factory,
		geoPolyhedralButterfly: Factory,
		geoPolyhedralCollignon: Factory,
		geoPolyhedralWaterman: Factory,
		geoRhombic: Factory,
		geoTetrahedralLee: Factory
	export const geoClipPolygon: (
		geometry: MultiPolygon,
	) => ((stream: GeoStream) => GeoStream) & { polygon: () => MultiPolygon }
}
