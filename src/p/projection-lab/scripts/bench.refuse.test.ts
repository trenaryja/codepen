import { expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '../../../..')

/** Each verb that reads a file, the flag naming it, and what its refusal says: the kind of file, the field that failed, the repair */
const VERBS = [
	{
		verb: 'run',
		flag: '--out',
		extra: () => ['--hosts', 'justin-mac'],
		what: 'a results file',
		field: 'from',
		repair: 'pass --out',
	},
	{
		verb: 'verdicts',
		flag: '--verdicts',
		extra: (dir: string) => ['--out', join(dir, 'out.jsonl')],
		what: 'a verdicts file',
		field: 'verdicts',
		repair: 'pass --verdicts',
	},
	{ verb: 'sample', flag: '--against', extra: () => [], what: 'a saved sample', field: 'at', repair: 'pass --against' },
]

/** Clause: each verb refuses a file that is JSON but not the kind it reads with the file's path, the field that failed and the repair, never a ZodError */
test.each(VERBS)('$verb refuses a non-results file', ({ verb, flag, extra, what, field, repair }) => {
	const dir = mkdtempSync(join(tmpdir(), 'bench-refuse-'))
	const file = join(dir, 'not-results.json')
	writeFileSync(file, '{"hello":1}\n')
	const run = Bun.spawnSync(
		[
			'bun',
			'--preload',
			join(ROOT, 'penx/preload.ts'),
			join(import.meta.dir, 'bench.ts'),
			verb,
			flag,
			file,
			...extra(dir),
		],
		{ cwd: ROOT, stdout: 'pipe', stderr: 'pipe' },
	)
	const stderr = run.stderr.toString()
	expect(run.exitCode).toBe(1)
	expect(stderr).toContain(file)
	expect(stderr).toContain(`is not ${what}`)
	expect(stderr).toContain(field)
	expect(stderr).toContain(repair)
	expect(stderr).not.toContain('ZodError')
})
