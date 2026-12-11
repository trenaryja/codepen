import * as R from 'https://esm.sh/remeda'
import { homedir, hostname, userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { refuse } from './bench.parse'

export const ROOT = join(import.meta.dir, '../../../..')
export const PRELOAD = 'penx/preload.ts'
const SSH = ['ssh', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4']
/**
 * What each host may spend, as defaults `--hosts name:jobs` overrides; people use them meanwhile, so workers run niced
 * - rachel-mac: 6 jobs, deployed under `~/.cache/pool/codepen`, the pool dir cleared for this effort
 * - justin-pc: 16 jobs, only when `--hosts` names it
 * - justin-mac: the machine Justin works on, load average 30-45 measured, so frame times read there are unreliable and runs queue for memory; never by default
 */
export const REMOTES = {
	'rachel-mac': {
		jobs: 6,
		dir: '.cache/pool/codepen',
		target: 'rachel-mac:.cache/pool/codepen',
		ssh: (command: string) => [...SSH, 'rachel-mac', command],
		rsync: [],
		onlyWhenNamed: false,
	},
	'justin-pc': {
		jobs: 16,
		dir: '/home/justin/.cache/projection-lab-bench',
		target: 'justin-pc:/home/justin/.cache/projection-lab-bench',
		// Its ssh shell is PowerShell
		ssh: (command: string) => [...SSH, 'justin-pc', `wsl -d Ubuntu-26.04 -- bash -lc "${command}"`],
		rsync: ['--rsync-path=wsl -d Ubuntu-26.04 -- rsync'],
		onlyWhenNamed: true,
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
export type Remote = keyof typeof REMOTES

export async function* lines(stream: ReadableStream<Uint8Array>) {
	const decoder = new TextDecoder()
	let buffer = ''
	for await (const chunk of stream) {
		const parts = (buffer + decoder.decode(chunk, { stream: true })).split('\n')
		buffer = parts.pop() ?? ''
		yield* parts.filter(Boolean)
	}
	if (buffer) yield buffer
}

const sh = async (argv: string[]) => {
	const proc = Bun.spawn(argv, { cwd: ROOT, stdout: 'ignore', stderr: 'inherit' })
	if (await proc.exited) refuse(`${argv.join(' ')} exited ${proc.exitCode}`)
}

export const deploy = async (name: Remote) => {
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

/** Takes a directory lock on the host through a held ssh, whose remote shell removes it when stdin closes or the shell dies; waits, printing whom for. A waiter clears a lock whose owner pid is gone, is now another process (an owner is a `pool/lock.*.sh` bash), or never wrote its owner file within 10s */
const LOCK_SCRIPT = `rm -f "$0"
d=~/.cache/pool/codepen.bench.lock
told=
bare=0
while ! mkdir "$d" 2>/dev/null; do
	pid=$(sed -n 1p "$d/owner" 2>/dev/null)
	owner=$(sed -n 2p "$d/owner" 2>/dev/null)
	if [ -z "$pid" ]; then
		bare=$((bare + 1))
		if [ "$bare" -gt 5 ]; then echo "clearing a lock with no owner"; rm -rf "$d"; bare=0; fi
		sleep 2
		continue
	fi
	bare=0
	if ! kill -0 "$pid" 2>/dev/null || ! ps -p "$pid" -o command= 2>/dev/null | grep -q 'pool/lock[.]'; then
		if [ "$(sed -n 1p "$d/owner" 2>/dev/null)" = "$pid" ]; then echo "clearing a lock whose owner pid $pid is gone or reused"; rm -rf "$d"; fi
		continue
	fi
	if [ -n "$owner" ] && [ "$owner" != "$told" ]; then echo "waiting for $owner"; told=$owner; fi
	sleep 2
done
trap 'rm -rf "$d"' EXIT
trap exit HUP INT TERM
printf '%s\\n%s\\n' $$ "$1" > "$d/owner"
echo locked
cat > /dev/null
`

export const withLock = async <T>(name: Remote, verb: string, then: () => Promise<T>) => {
	const who = `${userInfo().username}@${hostname()} pid ${process.pid} ${verb}`.replaceAll(/[^\w.@: -]/g, '_')
	const script = `~/.cache/pool/lock.${process.pid}.sh`
	const b64 = Buffer.from(LOCK_SCRIPT).toString('base64')
	const proc = Bun.spawn(
		REMOTES[name].ssh(`mkdir -p ~/.cache/pool && echo ${b64} | base64 -d > ${script} && exec bash ${script} '${who}'`),
		{ stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' },
	)
	const kill = () => proc.kill()
	process.on('exit', kill)
	try {
		const output = lines(proc.stdout)[Symbol.asyncIterator]()
		for (;;) {
			const { value, done } = await output.next()
			if (done) refuse(`${name}: the lock process exited ${await proc.exited} before it held the lock`)
			if (value === 'locked') break
			console.error(`${name}: ${value}, as ${who}`)
		}
		return await then()
	} finally {
		void proc.stdin.end()
		await proc.exited
		process.off('exit', kill)
	}
}

/** The hosts `--hosts` names, else `defaultHosts`, else those not `onlyWhenNamed`; each `name` or `name:jobs`, `--jobs` the jobs of a host that gives none */
export const hostsOf = (hosts?: string, jobsEach?: string) =>
	(
		hosts ??
		R.keys(REMOTES)
			.filter((name) => !REMOTES[name].onlyWhenNamed)
			.join(',')
	)
		.split(',')
		.map((spec) => {
			const [name = '', jobs] = spec.split(':', 2)
			const remote =
				R.keys(REMOTES).find((x) => x === name) ?? refuse(`--hosts: no ${name}; one of ${R.keys(REMOTES).join(', ')}`)
			return { name: remote, jobs: Number(jobs ?? jobsEach ?? REMOTES[remote].jobs) }
		})

const flagged = (flag: string, arg: string, i: number, all: readonly string[]) =>
	arg === flag || arg.startsWith(`${flag}=`) || all[i - 1] === flag

/** `watch` or `profile` on the one host `--hosts` names, under its lock, with the command line it was given less `--hosts` and `--out`, printing the host's stdout; `out` is where watch's files come back to */
export const onHost = async (
	verb: 'watch' | 'profile',
	flags: { hosts?: string; jobs?: string; out?: string; script: string },
) => {
	const { out, script } = flags
	const [host, ...more] = hostsOf(flags.hosts, flags.jobs)
	if (!host || more.length) refuse(`--hosts: ${verb} runs on one host, so name one`)
	const remote = REMOTES[host.name]
	const remoteOut = `${verb}-out-${process.pid}`
	const args = [
		...process.argv
			.slice(2)
			.filter((arg, i, all) => !flagged('--hosts', arg, i, all) && !flagged('--out', arg, i, all)),
		...(out ? ['--here', '--out', remoteOut] : ['--here']),
	]
	const command = `cd ${remote.dir} && nice -n 10 bun --preload ./${PRELOAD} ${script} ${args.map((x) => `'${x}'`).join(' ')}`
	await withLock(host.name, verb, async () => {
		await deploy(host.name)
		const proc = Bun.spawn(remote.ssh(command), { stdout: 'pipe', stderr: 'inherit' })
		const [text] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
		if (out) {
			const copied = Bun.spawnSync([
				'rsync',
				'-a',
				...remote.rsync,
				`${remote.target}/${remoteOut}/`,
				`${resolve(out)}/`,
			])
			Bun.spawnSync(remote.ssh(`cd ${remote.dir} && rm -rf ${remoteOut}`))
			if (proc.exitCode === 0 && copied.exitCode)
				refuse(`copying ${host.name}'s ${remoteOut} to ${out} exited ${copied.exitCode}`)
		}
		process.stdout.write(out ? text.split(`${remoteOut}/`).join(`${out.replace(/\/$/, '')}/`) : text)
		if (proc.exitCode) refuse(`${verb} on ${host.name} exited ${proc.exitCode}`)
	})
}
