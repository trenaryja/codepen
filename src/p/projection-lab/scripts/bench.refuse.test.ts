import { expect, test } from 'bun:test'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '../../../..')

/** Clause: `report` takes a positional file, so its refusal for a missing file names the cause and a repair that never mentions --out */
test('report refuses a missing file with a repair that fits the verb', () => {
	const run = Bun.spawnSync(
		['bun', '--preload', './penx/preload.ts', 'src/p/projection-lab/scripts/bench.ts', 'report', '/nonexist'],
		{ cwd: ROOT, stderr: 'pipe', stdout: 'pipe' },
	)
	const text = run.stderr.toString() + run.stdout.toString()
	expect(run.exitCode).not.toBe(0)
	expect(text).toContain('/nonexist is not a results file: ENOENT')
	expect(text).not.toContain('--out')
	expect(text).not.toContain('does not exist yet')
})
