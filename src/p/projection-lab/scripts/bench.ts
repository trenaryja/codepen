/**
 * Every interpolation strategy over projection pairs: diagnosis on a t grid, pops by bisection, build time
 * - `bun --preload ./penx/preload.ts src/p/projection-lab/scripts/bench.ts run --out <file>` deploys to `--hosts` over ssh, shards the pairs and appends results; rerun to resume
 * - `… report <file>` prints the rankings as markdown
 * - `… board <files…>` writes the pen's board from results; `run --board` keeps it current as results land
 * - `… watch --from <name> --to <name> --strategy <key> --out <dir>` renders one blend to a looping WebP, a contact sheet PNG and a per-frame table of the metrics, for an agent to judge from the table and open the sheet only on a flagged frame
 * - `… profile --pair "<from>|<to>" [--pair …] [--strategies a,b]` prints, per pair and over all, each stage of the check's wall time and share of the total, and the process start, as markdown; every flag of `run` that picks jobs applies, and with `--strategies raw,contour,own,both --steps 16 --depth 10` six pairs take about 90 s on the Mac
 * - `… sample [--sample classes, default 7] [--per-class n, default 1] [--strategies a,b] [--hosts …] [--out <file>] [--against <file>] [--jobs n]` runs the strategies on the first few trait classes (clip kind, limited or not, aspects equal or not, read from each `ProjectionEntry`), the `n` lowest-hash pairs of each, locally at niced workers unless `--hosts` names more; prints per class how many pairs pass, each failing pair with what its best strategy fails on, the pair table, and with `--against` a diff against a run `--out` saved; `--report <out>` runs nothing and prints, from a saved `--out` and its `.results`, each failing pair's strategies with what each fails on, each failing pair by its nearest strategy (its failed detectors with value, limit and factor), the pairs grouped by those detectors, a detector x factor-bucket table, and the catalog-weighted pass estimate; `--out` saves the run and keeps its results beside it in `<file>.results`, which a rerun resumes
 * - `… verdicts --out <file> [--verdicts <file>] [--hosts …]` runs each pair and strategy the verdicts file judges (default the main checkout's `verdicts.local.json`) through the full check, resumable on `--out` like `run` and on the Mac alone unless `--hosts` names more, and prints how green and red fall against clean and not clean, each disagreement with its reason, and per detector the reds it catches and greens it wrongly fails
 * - `… worker [--jobs n]` reads pair jobs as JSON lines on stdin and writes each pair's results as one line on stdout; `run` starts one per host
 */
import * as R from 'https://esm.sh/remeda'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { parseArgs } from 'node:util'
import { strategyLookup } from '../Board.status'
import { STRATEGY_KEYS } from '../components/GeoMap/GeoMap.interpolate'
import { PROJECTION_CATALOG, PROJECTION_FAMILIES } from '../components/GeoMap/GeoMap.projections'
import { VIA, VIEW } from '../stage'
import { compact, writeBoard } from './bench.board'
import type { BenchJob, BenchResult } from './bench.measure'
import { type PairJob, failedPair, jobsOf, measurePair, pairJobSchema, pairResultSchema } from './bench.pair'
import { parseText, readResults, refuse } from './bench.parse'
import { profile } from './bench.profile'
import { report, summarize } from './bench.report'
import { type SavedSample, causesReport, readSavedSample, samplePairs, sampleReport, savedOf } from './bench.sample'
import { type Judged, mainVerdicts, readVerdicts, verdictsReport } from './bench.verdicts'
import { watch } from './bench.watch'

const OUT_REPAIR =
	'pass --out a file this verb wrote (JSON lines of results), or a path that does not exist yet to start one'

/** The process's time before any verb runs, module loading included */
const STARTED_MS = performance.now()
const ROOT = join(import.meta.dir, '../../../..')
const PRELOAD = 'penx/preload.ts'
const SCRIPT = relative(ROOT, import.meta.path)
/** A tailnet reset drops a busy connection without a FIN; with no keepalive, ssh waited on it forever */
const SSH = ['ssh', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4']
/** Cleared for this effort only, and people use them meanwhile, so workers run niced; justin-mac, which Justin works on, only when `--hosts` names it */
const REMOTES = {
	'rachel-mac': {
		jobs: 10,
		dir: '.cache/projection-lab-bench',
		target: 'rachel-mac:.cache/projection-lab-bench',
		ssh: (command: string) => [...SSH, 'rachel-mac', command],
		rsync: [],
		onlyWhenNamed: false,
	},
	'justin-pc': {
		jobs: 20,
		dir: '/home/justin/.cache/projection-lab-bench',
		target: 'justin-pc:/home/justin/.cache/projection-lab-bench',
		// Its ssh shell is PowerShell
		ssh: (command: string) => [...SSH, 'justin-pc', `wsl -d Ubuntu-26.04 -- bash -lc "${command}"`],
		rsync: ['--rsync-path=wsl -d Ubuntu-26.04 -- rsync'],
		onlyWhenNamed: false,
	},
	'justin-mac': {
		jobs: 6,
		dir: join(homedir(), '.cache/projection-lab-bench'),
		target: join(homedir(), '.cache/projection-lab-bench'),
		ssh: (command: string) => ['bash', '-lc', command],
		rsync: [],
		onlyWhenNamed: true,
	},
}
type Remote = keyof typeof REMOTES

const { positionals, values } = parseArgs({
	allowPositionals: true,
	options: {
		out: { type: 'string' },
		hosts: { type: 'string' },
		projections: { type: 'string' },
		/** Only the pairs this projection makes with the rest */
		row: { type: 'string' },
		/** `profile`'s pairs, each `<from>|<to>` */
		pair: { type: 'string', multiple: true },
		'per-family': { type: 'string' },
		sample: { type: 'string' },
		/** `sample`'s pairs per trait class */
		'per-class': { type: 'string' },
		/** `watch`'s pair and strategy */
		from: { type: 'string' },
		to: { type: 'string' },
		strategy: { type: 'string' },
		stage: { type: 'string' },
		strategies: { type: 'string' },
		steps: { type: 'string' },
		depth: { type: 'string' },
		view: { type: 'string', default: VIEW.join(',') },
		via: { type: 'string', default: VIA },
		jobs: { type: 'string' },
		/** `sample`'s earlier run to diff against */
		against: { type: 'string' },
		/** `sample`'s saved run to report the causes of, without running */
		report: { type: 'string' },
		/** `verdicts`' file */
		verdicts: { type: 'string' },
		board: { type: 'boolean' },
	},
})

const listed = <T extends string>(flag: string, given: string | undefined, known: readonly T[]) =>
	given
		?.split(',')
		.map(
			(name) => known.find((x) => x === name.trim()) ?? refuse(`--${flag}: no ${name}; one of ${known.join(', ')}`),
		) ?? known

async function* lines(stream: ReadableStream<Uint8Array>) {
	const decoder = new TextDecoder()
	let buffer = ''
	for await (const chunk of stream) {
		const parts = (buffer + decoder.decode(chunk, { stream: true })).split('\n')
		buffer = parts.pop() ?? ''
		yield* parts.filter(Boolean)
	}
	if (buffer) yield buffer
}

const PAIR_FIELDS = ['from', 'to', 'steps', 'depth', 'view', 'via', 'stage'] as const
const pairJobKey = (pair: PairJob) => JSON.stringify(R.pick(pair, PAIR_FIELDS))
const jobKey = (job: BenchJob) => JSON.stringify(R.pick(job, [...PAIR_FIELDS, 'strategy']))

/** Every flag that shapes one pair's jobs, and which strategies apply between two projections */
const SWEEP_GRID = { steps: 64, depth: 14 }

/** `steps` and `depth` when no flag gives them: the sweep's, or a verb's own */
const optionsFromFlags = (grid = SWEEP_GRID) => {
	const names = PROJECTION_CATALOG.map((x) => x.name)
	const [x = 0, y = 0, z = 0] = values.view.split(',').map(Number)
	const via = listed('via', values.via, names)[0] ?? VIA
	const [width, height] = values.stage?.split('x').map(Number) ?? []
	const stage: BenchJob['stage'] = width && height ? [width, height] : undefined
	if (values.stage && !stage) refuse(`--stage: ${values.stage} is not WIDTHxHEIGHT in px, like 600x600`)
	const options = {
		steps: Number(values.steps ?? grid.steps),
		depth: Number(values.depth ?? grid.depth),
		via,
		stage,
		view: [x, y, z] satisfies BenchJob['view'],
	}
	const strategies = listed('strategies', values.strategies, STRATEGY_KEYS)
	const strategiesBetween = strategyLookup()
	const applying = (from: string, to: string) => {
		const between = strategiesBetween(from, to)
		return strategies.filter((key) => between.includes(key))
	}
	return {
		names,
		options,
		pairJob: (pair: { from: string; to: string }): PairJob => ({
			...pair,
			strategies: applying(pair.from, pair.to),
			...options,
		}),
	}
}

const jobsFromFlags = () => {
	const { names, pairJob } = optionsFromFlags()
	const perFamily = Number(values['per-family'] ?? Infinity)
	const chosen = values.projections
		? listed('projections', values.projections, names)
		: PROJECTION_FAMILIES.flatMap((family) =>
				PROJECTION_CATALOG.filter((x) => x.family === family)
					.slice(0, perFamily)
					.map((x) => x.name),
			)
	// Catalog order, so each pair runs the way its board cell takes it
	const projections = names.filter((name) => chosen.includes(name))
	// Hash order, not random, so a rerun draws the same pairs and resumes, and a run cut short has covered the matrix evenly
	const row = values.row && listed('row', values.row, names)[0]
	return R.pipe(
		values.pair
			? values.pair.map((spec) => {
					const named = spec.split('|')
					if (named.length !== 2)
						refuse(`--pair ${spec}: write --pair "<from>|<to>", two projection names around one |`)
					const [a = '', b = ''] = named.map((name) => listed('pair', name, names)[0] ?? '')
					// Catalog order, so each pair runs the way its board cell takes it
					return names.indexOf(a) <= names.indexOf(b) ? { from: a, to: b } : { from: b, to: a }
				})
			: projections.flatMap((from, i) => projections.slice(i + 1).map((to) => ({ from, to }))),
		R.filter(({ from, to }) => !row || from === row || to === row),
		R.sortBy(({ from, to }) => Bun.hash.crc32(`${from}|${to}`)),
		R.take(Number(values.sample ?? Infinity)),
		R.map(pairJob),
	)
}

const sh = async (argv: string[]) => {
	const proc = Bun.spawn(argv, { cwd: ROOT, stdout: 'ignore', stderr: 'inherit' })
	if (await proc.exited) refuse(`${argv.join(' ')} exited ${proc.exitCode}`)
}

const deploy = async (name: Remote) => {
	const remote = REMOTES[name]
	await sh([
		'rsync',
		'-aR',
		'--delete',
		...remote.rsync,
		'--exclude=*.local*',
		'package.json',
		'bun.lock',
		'penx',
		'src/pen-local.ts',
		'src/p/projection-lab',
		`${remote.target}/`,
	])
	await sh(remote.ssh(`cd ${remote.dir} && bun install --frozen-lockfile --production --ignore-scripts`))
}

const run = async (all = jobsFromFlags(), defaultHosts?: string, file?: string) => {
	const out =
		file ??
		values.out ??
		(process.stdin.isTTY ? prompt('Results file (JSON lines; an existing one resumes):') : null) ??
		refuse('--out <file> is required: results append there as JSON lines, and rerunning on it resumes')
	const named =
		values.hosts ??
		defaultHosts ??
		R.keys(REMOTES)
			.filter((name) => !REMOTES[name].onlyWhenNamed)
			.join(',')
	const hosts = named.split(',').map((spec) => {
		const [name = '', jobs] = spec.split(':', 2)
		const remote =
			R.keys(REMOTES).find((x) => x === name) ?? refuse(`--hosts: no ${name}; one of ${R.keys(REMOTES).join(', ')}`)
		return { name: remote, jobs: Number(jobs ?? REMOTES[remote].jobs) }
	})
	const done = new Set<string>()
	/** By job, so a pair run again replaces its earlier results */
	const summaries = new Map<string, ReturnType<typeof compact>>()
	const land = (result: BenchResult) => {
		done.add(jobKey(result))
		if (values.board) summaries.set(jobKey(result), compact(summarize(result)))
	}
	for (const result of existsSync(out) ? readResults(out, OUT_REPAIR) : []) land(result)
	let boardAt = -Infinity
	/** At most once a minute while results land, since a full matrix's board takes seconds to build */
	const board = (now: boolean) => {
		if (!values.board || (!now && performance.now() - boardAt < 60_000)) return
		boardAt = performance.now()
		console.error(`board: ${writeBoard(summaries.values().toArray())}`)
	}
	const queue = all.filter((pair) => jobsOf(pair).some((job) => !done.has(jobKey(job))))
	console.error(
		`${queue.length} of ${all.length} pairs to run on ${hosts.map((x) => `${x.name} ×${x.jobs}`).join(', ')}`,
	)
	board(true)
	if (!queue.length) return
	await Promise.all(hosts.map((x) => deploy(x.name)))
	const [total, started] = [queue.length, performance.now()]
	let finished = 0
	await Promise.all(
		hosts.map(async ({ name, jobs }) => {
			const remote = REMOTES[name]
			const command = `cd ${remote.dir} && nice -n 10 bun --preload ./${PRELOAD} ${SCRIPT} worker --jobs ${jobs}`
			const proc = Bun.spawn(remote.ssh(command), { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' })
			const flying = new Map<string, PairJob>()
			let open = true
			const feed = () => {
				const pair = queue.shift()
				if (pair) {
					flying.set(pairJobKey(pair), pair)
					void proc.stdin.write(`${JSON.stringify(pair)}\n`)
					void proc.stdin.flush()
				}
				if (open && !flying.size) void proc.stdin.end()
				open &&= flying.size > 0
			}
			R.times(jobs, feed)
			for await (const line of lines(proc.stdout)) {
				if (!line.startsWith('{')) {
					console.error(`${name}: ${line}`)
					continue
				}
				const { results, ...pair } = parseText(`${name}'s result line`, line, pairResultSchema, {
					what: 'a pair result',
					repair: 'rerun on the same --out to resume; the pairs before this one are saved',
				})
				flying.delete(pairJobKey(pair))
				const stamped = results.map((x) => ({ ...x, host: name }))
				// One append per pair, so a run cut short leaves each pair whole or absent
				appendFileSync(out, stamped.map((x) => `${JSON.stringify(x)}\n`).join(''))
				for (const result of stamped) land(result)
				board(false)
				finished++
				const minutes = (performance.now() - started) / 60_000
				if (finished % 25 === 0 || finished === total)
					console.error(
						`${finished}/${total} pairs · ${(finished / minutes).toFixed(1)}/min · ${Math.round(((total - finished) * minutes) / finished)} min left`,
					)
				feed()
			}
			await proc.exited
			if (!flying.size) return
			queue.unshift(...flying.values())
			console.error(`${name} stopped with ${flying.size} pairs in flight; they go back on the queue`)
		}),
	)
	board(true)
	if (queue.length) refuse(`${queue.length} pairs unfinished; rerun to resume them`)
}

const judging = async () => {
	const file = values.verdicts ?? mainVerdicts(ROOT)
	if (!existsSync(file)) refuse(`--verdicts ${file} does not exist: pass the verdicts file the pen saved`)
	const out =
		values.out ?? refuse('--out <file> is required: results append there as JSON lines, and rerunning on it resumes')
	const judged = readVerdicts(file)
	if (!judged.length) refuse(`--verdicts ${file} holds no verdicts: judge some pairs in the pen first`)
	const { names, pairJob } = optionsFromFlags()
	const stale = judged.find((x) => [x.from, x.to].some((name) => !names.includes(name)))
	if (stale) refuse(`--verdicts ${file}: verdict "${stale.key}" names a projection not in the catalog`)
	const pairs = judged.map((verdict): PairJob => ({ ...pairJob(verdict), strategies: [verdict.strategy] }))
	const started = performance.now()
	await run(pairs, 'justin-mac')
	const keyOf = (verdict: Judged) => jobKey({ ...pairJob(verdict), strategy: verdict.strategy })
	const results = new Map(readResults(out, OUT_REPAIR).map((result) => [jobKey(result), result] as const))
	console.log(
		verdictsReport({
			judged,
			results,
			keyOf,
			wall: { ms: performance.now() - started, cpuMs: R.sumBy(results.values().toArray(), (x) => x.ms) },
			vision: readFileSync(join(ROOT, 'src/p/projection-lab/vision.md'), 'utf8'),
		}),
	)
}

const work = async () => {
	const count = Number(values.jobs ?? 1)
	if (count === 1) {
		for await (const line of console)
			if (line) process.stdout.write(`${JSON.stringify(measurePair(pairJobSchema.parse(JSON.parse(line))))}\n`)
		return
	}
	const children = R.times(count, () =>
		Bun.spawn([process.execPath, '--preload', join(ROOT, PRELOAD), import.meta.path, 'worker'], {
			stdin: 'pipe',
			stdout: 'pipe',
			stderr: 'inherit',
		}),
	)
	const idle = [...children]
	const waiting: string[] = []
	/** Each child's job in flight, so a child the watchdog kills still reports its job; one lost job hung a run for 2 h */
	const assigned = new Map<(typeof children)[number], { line: string; started: number }>()
	let closed = false
	const dispatch = () => {
		for (let child = idle.pop(); child; child = idle.pop()) {
			const line = waiting.shift()
			if (line) {
				assigned.set(child, { line, started: performance.now() })
				void child.stdin.write(`${line}\n`)
				void child.stdin.flush()
			} else if (closed) void child.stdin.end()
			else return void idle.push(child)
		}
	}
	const pumps = children.map(async (child) => {
		for await (const line of lines(child.stdout)) {
			process.stdout.write(`${line}\n`)
			assigned.delete(child)
			idle.push(child)
			dispatch()
		}
		const lost = assigned.get(child)
		if (!lost) return
		await child.exited
		const error = `worker died: ${child.signalCode ?? child.exitCode}`
		const pair = pairJobSchema.parse(JSON.parse(lost.line))
		process.stdout.write(`${JSON.stringify(failedPair(pair, performance.now() - lost.started, error))}\n`)
	})
	for await (const line of console) {
		if (!line) continue
		waiting.push(line)
		dispatch()
	}
	closed = true
	dispatch()
	await Promise.all(pumps)
}

const watching = async () => {
	const names = PROJECTION_CATALOG.map((x) => x.name)
	const [from, to] = [values.from, values.to].map(
		(name, i) =>
			listed(i ? 'to' : 'from', name ?? refuse(`--${i ? 'to' : 'from'} <name> is required`), names).slice(0, 1)[0],
	)
	const strategy = listed('strategy', values.strategy ?? refuse('--strategy <key> is required'), STRATEGY_KEYS)[0]
	const out = values.out ?? refuse('--out <dir> is required: the clip, sheet and table are written there')
	const [x = 0, y = 0, z = 0] = values.view.split(',').map(Number)
	const [width, height] = values.stage?.split('x').map(Number) ?? []
	if (values.stage && (!width || !height)) refuse(`--stage: ${values.stage} is not WIDTHxHEIGHT in px, like 600x600`)
	if (!from || !to || !strategy) return refuse('--from, --to and --strategy each name one')
	const stage: BenchJob['stage'] = width && height ? [width, height] : undefined
	const job: BenchJob = {
		from,
		to,
		strategy,
		steps: Number(values.steps ?? SWEEP_GRID.steps),
		depth: Number(values.depth ?? SWEEP_GRID.depth),
		view: [x, y, z],
		via: listed('via', values.via, names)[0] ?? VIA,
		stage,
	}
	console.log((await watch(job, out).catch((error: unknown) => refuse(String(error)))).text)
}

/**
 * The grid a sample checks at: two intervals, so one interior frame shows a fold, overlap or tear between the ends
 * - the pop search stops once a gap is settled (`searchPops`), so `depth` only caps it: 8, 10 and 14 differ from steps 64 and depth 14 on the same 14 of 208 strategy verdicts of 12 classes
 * - those 14 are the grid's limit: 6 are folds, overlaps or tears one interior frame doesn't show, 5 are jumps among many in an interval, of which only the wider half is followed, and 3 are strategies the pick left unsearched on one side; at 4 steps there are 8; so a sample passes more than the full grid does (12 of 12 pairs, 3 of 12 at 64): it flags a regression, it does not clear a pair
 * - measured on the Mac at 2 jobs, nice 10: all 33 classes took 294 s, all 33 picks clean (1 of 33 before the search told a jump from motion); what fits about 2 minutes is `SAMPLE_CLASSES` classes: 6 took 112 and 141 s, 7 took 132 and 129 s, 8 took 145 and 148 s (the first by the hash of their traits); `--sample 99` covers all 33
 */
const SAMPLE_GRID = { steps: 2, depth: 10 }

/** Classes a sample covers when `--sample` is not given: the count that fits 2 minutes at `SAMPLE_GRID` (see its measurements) */
const SAMPLE_CLASSES = 7

/** The saved run `out` and its `.results` read, nothing run: what blocks every strategy of each failing pair (`causesReport`) */
const causes = (out: string) => {
	if (!existsSync(`${out}.results`))
		refuse(
			`--report ${out}: ${out}.results does not exist; pass the --out of a sample run, which keeps its results beside it`,
		)
	const saved = readSavedSample(out)
	const latest = new Map(readResults(`${out}.results`, OUT_REPAIR).map((result) => [jobKey(result), result] as const))
	console.log(causesReport(saved, latest.values().toArray()))
}

/** Pairs run through `run`'s path, on this machine's niced workers unless `--hosts` names more; the results append to `<out>.results`, so a rerun on the same `--out` resumes, and to a fresh temp file when `--out` is not given */
const sampling = async () => {
	if (values.report) return void causes(values.report)
	const { pairJob, options } = optionsFromFlags(SAMPLE_GRID)
	const [classes, perClass] = [Number(values.sample ?? SAMPLE_CLASSES), Number(values['per-class'] ?? 1)]
	if (!Number.isSafeInteger(classes) || classes < 1)
		refuse(`--sample is a count of classes, a positive integer (got ${values.sample})`)
	if (!Number.isSafeInteger(perClass) || perClass < 1)
		refuse(`--per-class is a count of pairs per class, a positive integer (got ${values['per-class']})`)
	// A pair no chosen strategy applies to has nothing to run
	const jobs = samplePairs(classes, perClass)
		.map((pair) => ({ pair, job: pairJob(pair) }))
		.filter(({ job }) => job.strategies.length)
	if (!jobs.length) refuse('--strategies: none of them applies to any pair of the sample')
	const traitsOf = new Map(jobs.map(({ pair }) => [`${pair.from} → ${pair.to}`, pair.traits]))
	if (values.against && !existsSync(values.against))
		refuse(`--against ${values.against} does not exist: save a run with --out <file> first, then pass that path`)
	const earlier: SavedSample | undefined = values.against ? readSavedSample(values.against) : undefined
	const resultsFile = values.out ? `${values.out}.results` : join(mkdtempSync(join(tmpdir(), 'sample-')), 'results')
	const started = performance.now()
	await run(
		jobs.map((x) => x.job),
		`justin-mac:${values.jobs ?? 2}`,
		resultsFile,
	)
	const wanted = new Set(jobs.flatMap((x) => jobsOf(x.job).map(jobKey)))
	// The latest result per job, the file holding every sample that resumed on it
	const latest = new Map(readResults(resultsFile, OUT_REPAIR).map((result) => [jobKey(result), result] as const))
	const results = latest
		.entries()
		.filter(([key]) => wanted.has(key))
		.map(([, result]) => result)
		.toArray()
	const now = savedOf(results, traitsOf, options)
	if (values.out) writeFileSync(values.out, `${JSON.stringify(now, null, '\t')}\n`)
	console.log(sampleReport(now, performance.now() - started, earlier))
}

const [verb, ...files] = positionals
if (verb === 'run') await run()
else if (verb === 'worker') await work()
else if (verb === 'watch') await watching()
else if (verb === 'sample') await sampling()
else if (verb === 'verdicts') await judging()
else if (verb === 'profile') {
	if (!values.pair?.length) refuse('--pair "<from>|<to>" is required, once per pair')
	console.log(profile(jobsFromFlags(), STARTED_MS))
} else if (verb === 'report') report(files[0] ?? refuse('report <file>: the results file a run wrote'))
else if (verb === 'board') {
	if (!files.length) refuse('board <files…>: the results files runs wrote')
	// The latest result per job, so a pair run again replaces its earlier results
	const latest = new Map(
		files
			.values()
			.flatMap((file) => readResults(file))
			.map((result) => [jobKey(result), compact(summarize(result))] as const),
	)
	console.log(writeBoard(latest.values().toArray()))
} else refuse(`One of: run, worker, report, board, watch, profile, sample, verdicts (got ${verb ?? 'nothing'})`)
