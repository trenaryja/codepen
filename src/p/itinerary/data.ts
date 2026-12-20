import { geoDistance } from 'https://esm.sh/d3-geo'
import { createParser, parseAsNativeArrayOf, parseAsString } from 'https://esm.sh/nuqs'
import * as R from 'https://esm.sh/remeda'
import { feature, mesh } from 'https://esm.sh/topojson-client'
import { z } from 'https://esm.sh/zod'
import type { GeometryCollection, Topology } from 'topojson-specification'

const [airportRows, atlas] = await Promise.all(
	[
		// mwgg/Airports gives every IATA airport an IANA zone, where OpenFlights leaves HYD, DOH and IST blank; 1.17 MB brotli
		// @master: jsDelivr serves a bare gh URL from a 2025 snapshot
		'https://cdn.jsdelivr.net/gh/mwgg/Airports@master/airports.json',
		'https://cdn.jsdelivr.net/npm/world-atlas/countries-110m.json',
	].map(async (url): Promise<unknown> => (await fetch(url)).json()),
)

/** Where a leg starts or ends: an airport, or a place looked up by name */
export type Site = {
	id: string
	code: string
	city: string
	timeZone: string
	coordinates: [number, number]
	/** A looked-up spot's own name, shown as the stop's address when the leg names none */
	address: string
}
/** Looked-up place names; null is a name the geocoder couldn't place */
export type Sites = ReadonlyMap<string, Site | null>

const airports: Sites = new Map(
	R.values(
		z
			.record(
				z.string(),
				z.object({ iata: z.string(), city: z.string(), tz: z.string(), lat: z.number(), lon: z.number() }),
			)
			.parse(airportRows),
	)
		.filter((row) => row.iata)
		.map((row) => [
			row.iata,
			{ id: row.iata, code: row.iata, city: row.city, timeZone: row.tz, coordinates: [row.lon, row.lat], address: '' },
		]),
)

/** A name that isn't an IATA code goes to the geocoder; an unknown 3-letter code is an error instead */
export const needsLookup = (name: string) => !!name && !airports.has(name) && !/^[A-Z]{3}$/.test(name)

const PhotonResults = z.object({
	features: z.array(
		z.object({
			geometry: z.object({ coordinates: z.tuple([z.number(), z.number()]) }),
			properties: z.object({ name: z.string().default(''), type: z.string().default(''), city: z.string().optional() }),
		}),
	),
})
/** Photon types that name a whole area rather than one spot you'd stay at */
const AREA_TYPES = new Set(['city', 'district', 'locality', 'county', 'state', 'country'])

/**
 * Places a name, from a city like `Stamford, Connecticut` to a hotel like `Martinique Hotel on Broadway, New York`, through Photon's free, keyless OpenStreetMap search.
 * Photon has no time zones, so a place takes its nearest airport's: wrong only within a few miles of a zone line. A spot (not an area) also becomes the stop's address.
 */
export const geocode = async (name: string, signal?: AbortSignal): Promise<Site | null> => {
	const response = await fetch(`https://photon.komoot.io/api/?limit=1&q=${encodeURIComponent(name)}`, { signal })
	const [match] = PhotonResults.parse(await response.json()).features
	if (!match) return null
	const { coordinates } = match.geometry
	const nearest = R.firstBy(airports.values().toArray(), (airport) =>
		airport ? geoDistance(airport.coordinates, coordinates) : Infinity,
	)
	if (!nearest) return null
	const area = AREA_TYPES.has(match.properties.type)
	return {
		id: name,
		code: '',
		city: match.properties.city ?? match.properties.name,
		timeZone: nearest.timeZone,
		coordinates,
		address: area ? '' : name,
	}
}

const world = z
	.custom<Topology<{ land: GeometryCollection; countries: GeometryCollection }>>(
		(value) =>
			z.object({ objects: z.object({ land: z.object({}), countries: z.object({}) }) }).safeParse(value).success,
	)
	.parse(atlas)
export const LAND = feature(world, world.objects.land)
export const BORDERS = mesh(world, world.objects.countries, (a, b) => a !== b)

export const DAY = 86_400_000

/** `sv-SE` prints an ISO-shaped `2026-09-27 02:40:00`, read back as if that wall clock were UTC */
const wallClock = (time: number, timeZone: string) =>
	Date.parse(`${new Date(time).toLocaleString('sv-SE', { timeZone }).replace(' ', 'T')}Z`)

/** A wall-clock time in `timeZone` to epoch ms; the second pass lands a time near a DST switch on the right side of it */
const zonedTime = (local: string, timeZone: string) => {
	const wall = Date.parse(`${local}Z`)
	const offsetAt = (time: number) => wallClock(time, timeZone) - time
	return wall - offsetAt(wall - offsetAt(wall))
}

export const dateKey = (time: number, timeZone?: string) => new Date(time).toLocaleDateString('sv-SE', { timeZone })

const localTime = z
	.string()
	.regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/, 'Use the local time there, like 2026-09-27T02:40')
	.describe('The local wall-clock time at that end, as the ticket prints it: YYYY-MM-DDTHH:mm')

const MODE_NAMES = ['plane', 'train', 'car', 'bus', 'ship'] as const
export type Mode = (typeof MODE_NAMES)[number]
export const MODES = {
	plane: { noun: 'Flight', underway: 'In the air' },
	train: { noun: 'Train', underway: 'On the train' },
	car: { noun: 'Drive', underway: 'On the road' },
	bus: { noun: 'Bus', underway: 'On the bus' },
	ship: { noun: 'Sailing', underway: 'At sea' },
} satisfies Record<Mode, { noun: string; underway: string }>

const endpoint = z
	.string()
	.min(1, 'Missing')
	.describe("A 3-letter IATA airport code, or a city or hotel as you'd search it on a map, e.g. Stamford, Connecticut")

/** One leg as written: shared links carry each field's name, so add fields freely but never rename or reuse one */
const LegFields = z.object({
	mode: z
		.enum(MODE_NAMES)
		.default('plane')
		.describe('How it travels: plane, train, car (a drive, taxi or rideshare), bus or ship'),
	number: z.string().default('').describe("Flight or train number, e.g. SQ322; blank when there isn't one"),
	from: endpoint,
	to: endpoint,
	departs: localTime,
	arrives: localTime,
	place: z
		.string()
		.default('')
		.describe("What to call where it arrives when that isn't the airport's or place's city, e.g. Kyoto for KIX"),
	note: z.string().default('').describe("Shown on the stop after it arrives, e.g. who you're seeing"),
	address: z
		.string()
		.default('')
		.describe('Where you stay after it arrives, as you would search it on Google Maps, e.g. Raffles Singapore'),
	// TODO: tags the traveler defines (e.g. not booked), each styled and colored by a tag system still to be designed
})
const LEG_KEYS = R.keys(LegFields.shape)

/** Builds a leg from its fields: its endpoints from airports or `sites`, and its departure and arrival as epoch ms */
export const legOf = (sites: Sites) => {
	const site = z.string().transform((name, ctx) => {
		const found = airports.get(name) ?? sites.get(name)
		if (!found)
			ctx.addIssue(
				needsLookup(name)
					? `No place "${name}": name a city or hotel as you'd search a map, e.g. Stamford, Connecticut`
					: `No airport "${name}": use its 3-letter IATA code`,
			)
		return found ?? z.NEVER
	})
	return LegFields.extend({ from: site, to: site }).transform(({ from: origin, to: destination, ...leg }, ctx) => {
		const start = zonedTime(leg.departs, origin.timeZone)
		const end = zonedTime(leg.arrives, destination.timeZone)
		if (end <= start)
			ctx.addIssue({
				code: 'custom',
				message: 'Arrives before it leaves: arrival is local time there',
				path: ['arrives'],
			})
		const stop = { title: leg.place || destination.city, note: leg.note, address: leg.address || destination.address }
		return { ...leg, origin, destination, start, end, stop, label: leg.number || MODES[leg.mode].noun }
	})
}
export type Leg = z.output<ReturnType<typeof legOf>> & { id: string }
export type Place = Leg['stop']

export const Trip = z.object({
	title: z.string().default('').describe('Trip name, e.g. Summer in Asia'),
	legs: z
		.array(LegFields)
		.describe('Every flight, train, drive or sailing, in any order; a day or more after one is a stay'),
})

export const JsonText = z.string().transform((text, ctx): unknown => {
	try {
		return JSON.parse(text)
	} catch (error) {
		ctx.addIssue(String(error))
		return z.NEVER
	}
})

export const TripJson = JsonText.pipe(Trip)

/** Each field's default, so a link leaves it out; computed at load from the schema */
const LEG_DEFAULTS = R.mapToObj(LEG_KEYS, (key) => {
	const parsed = LegFields.shape[key].safeParse(undefined)
	return [key, parsed.success ? parsed.data : '']
})

/** One leg per URL value, `name:value` pairs joined by `~`, which URLs leave bare; blanks and defaults drop, and unknown names are ignored */
const legRecords = () =>
	parseAsNativeArrayOf(
		createParser({
			parse: (value) => {
				const fields = R.fromEntries(
					value.split('~').map((field) => {
						const [name = '', ...rest] = field.split(':')
						return [name, rest.join(':')]
					}),
				)
				return R.mapToObj(LEG_KEYS, (key) => [key, fields[key] ?? LEG_DEFAULTS[key]])
			},
			serialize: (record: Record<(typeof LEG_KEYS)[number], string>) =>
				LEG_KEYS.filter((key) => record[key] && record[key] !== LEG_DEFAULTS[key])
					.map((key) => `${key}:${record[key].replaceAll('~', '-')}`)
					.join('~'),
		}),
	)

export const TRIP_PARAMS = {
	title: parseAsString.withDefault(''),
	legs: legRecords(),
} satisfies Record<keyof z.input<typeof Trip>, unknown>

/** Links written before legs took other modes than plane; read, then cleared on the next edit */
export const LEGACY_PARAMS = { flights: legRecords() }

const fromToday = (days: number, clock: string) => `${dateKey(Date.now() + days * DAY)}T${clock}`
const sampleLeg = (number: string, route: string, departs: [number, string], arrives: [number, string]) => {
	const [from = '', to = ''] = route.split('-', 2)
	return { number, from, to, departs: fromToday(...departs), arrives: fromToday(...arrives) }
}

/** Phileas Fogg's route by air, leaving ten days out so the countdown and map have something ahead; it lands back at 8:45 pm on day 80, as in the book */
export const sampleTrip = () =>
	({
		title: 'Around the world in 80 days',
		legs: [
			sampleLeg('BA199', 'LHR-BOM', [10, '20:45'], [11, '11:20']),
			sampleLeg('CX662', 'BOM-HKG', [28, '23:50'], [29, '08:00']),
			{
				...sampleLeg('CX548', 'HKG-HND', [29, '14:15'], [29, '19:25']),
				place: 'Yokohama',
				note: 'Find Passepartout',
			},
			sampleLeg('JL2', 'HND-SFO', [53, '18:40'], [53, '11:10']),
			sampleLeg('AA16', 'SFO-JFK', [72, '07:00'], [72, '15:35']),
			{
				...sampleLeg('BA178', 'JFK-LHR', [90, '08:30'], [90, '20:45']),
				note: 'Back by 8:45 pm to win the wager',
				address: 'Reform Club, London',
			},
		],
	}) satisfies z.input<typeof Trip>

export const PROMPT = `Help me put a trip on my itinerary page. Interview me before writing anything: ask a few questions at a time until you know every leg: each flight, train, drive or sailing, its number if it has one, where it leaves from and arrives (airport codes, cities or hotels), and the local departure and arrival times at each end (I may paste confirmation emails or tickets), what to call each place I stay, and any notes or hotel addresses I want shown. If you can look up schedules, use them to fill gaps, and check with me rather than assume.

Once you have everything, reply with only JSON matching this JSON Schema:
${JSON.stringify(z.toJSONSchema(Trip, { io: 'input' }))}

For example:
${JSON.stringify(sampleTrip())}

Start by asking about my trip.`

export type TripEvent = {
	kind: 'leave' | 'travel' | 'layover' | 'wait' | 'stay' | 'return'
	id: string
	site: Site
	/** Where the event happens; a leg's is the place it leaves */
	place: Place
	start: number
	end: number
	leg?: Leg
}

/** The trip as a timeline: leaving, then each leg and what follows it: under a day is a layover between flights or a wait otherwise (driving to the airport isn't a layover), else a stay, or the return */
export const tripEvents = (legs: readonly Leg[]): TripEvent[] => {
	const [first] = legs
	if (!first) return []
	// A round trip's last flight lands home, so its label also names where the trip leaves from
	const home = R.findLast(legs, (leg) => leg.destination.id === first.origin.id)?.stop ?? {
		title: first.origin.city,
		note: '',
		address: '',
	}
	return [
		{ kind: 'leave', id: 'leave', site: first.origin, place: home, start: -Infinity, end: first.start },
		...legs.flatMap((leg, i): TripEvent[] => {
			const end = legs[i + 1]?.start ?? Infinity
			const connecting = leg.mode === 'plane' && legs[i + 1]?.mode === 'plane'
			const kind = end === Infinity ? 'return' : end - leg.end >= DAY ? 'stay' : connecting ? 'layover' : 'wait'
			const place = legs[i - 1]?.stop ?? home
			return [
				{ kind: 'travel', id: leg.id, leg, site: leg.origin, place, start: leg.start, end: leg.end },
				{ kind, id: `${kind}-${i}`, site: leg.destination, place: leg.stop, start: leg.end, end },
			]
		}),
	]
}

export const statusOf = (event: { start: number; end: number }, now: number) =>
	now < event.start ? 'upcoming' : now < event.end ? 'now' : 'done'
