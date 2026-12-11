import { z } from 'https://esm.sh/zod'
import { readFileSync } from 'node:fs'
import { strategyLookup } from '../Board.status'
import { benchResultSchema, canonical } from './bench.measure'

/** A refusal the caller can act on: the message to stderr, exit 1 */
export function refuse(message: string): never {
	console.error(message)
	process.exit(1)
}

const namedSchema = z.object({
	from: z.string().optional(),
	to: z.string().optional(),
	strategy: z.string().optional(),
	results: z.array(z.unknown()).optional(),
})

/** The pair and strategy a refused value belongs to, read from the value itself: a result line names both, a pair's line the pair and the strategy of the result the field sits in */
const whoseOf = (value: unknown, path: readonly PropertyKey[]) => {
	const line = namedSchema.safeParse(value).data
	const result = path[0] === 'results' ? namedSchema.safeParse(line?.results?.[Number(path[1])]).data : line
	return [
		line?.from && line.to ? `${line.from} → ${line.to}` : '',
		result?.strategy ? `strategy ${result.strategy}` : '',
	]
		.filter(Boolean)
		.join(', ')
}

const causeOf = (error: unknown, value?: unknown) => {
	const issue = error instanceof z.ZodError ? error.issues[0] : undefined
	const whose = issue ? whoseOf(value, issue.path) : ''
	return issue
		? `${whose ? `${whose}: ` : ''}${issue.path.join('.') || 'the value'}: ${issue.message}`
		: error instanceof Error
			? error.message
			: String(error)
}

type FileKind = { what: string; repair: string }

const readText = (file: string, kind: FileKind) => {
	try {
		return readFileSync(file, 'utf8')
	} catch (error) {
		refuse(`${file} is not ${kind.what}: ${causeOf(error)}. ${kind.repair}`)
	}
}

/** One JSON value parsed against `schema`; a value the schema refuses is named by its pair and strategy where it carries them, and a refusal exits, leaving what the caller already appended */
export const parseText = <T extends z.ZodType>(place: string, text: string, schema: T, kind: FileKind): z.infer<T> => {
	let value: unknown
	try {
		value = JSON.parse(text)
		return schema.parse(value)
	} catch (error) {
		refuse(`${place} is not ${kind.what}: ${causeOf(error, value)}. ${kind.repair}`)
	}
}

/** Every file a verb reads parses through `parseFile` (one JSON value) or `parseLines` (one per non-empty line, a line at a time), each refusing with `file` or `file:line`, the field or syntax that failed, and the repair */
export const parseFile = <T extends z.ZodType>(file: string, schema: T, kind: FileKind) =>
	parseText(file, readText(file, kind), schema, kind)

export function* parseLines<T extends z.ZodType>(file: string, schema: T, kind: FileKind): Generator<z.infer<T>> {
	for (const [index, line] of readText(file, kind).split('\n').entries())
		if (line) yield parseText(`${file}:${index + 1}`, line, schema, kind)
}

/** One result at a time, as its pair's board cell takes it, so a full matrix's file never sits parsed in memory whole */
export function* readResults(file: string, repair = 'pass a results file a run wrote (JSON lines of results)') {
	const strategiesBetween = strategyLookup()
	const kind = {
		what: 'a results file',
		repair,
	}
	for (const parsed of parseLines(file, benchResultSchema, kind)) {
		const result = canonical(parsed, strategiesBetween)
		if (result) yield result
	}
}
