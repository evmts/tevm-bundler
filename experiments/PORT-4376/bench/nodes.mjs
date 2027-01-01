/**
 * Which Node executables to use. On Windows on ARM set both; an x64 Node there runs under emulation.
 *
 *   NODE_ARM64=C:\node-arm64\node.exe  NODE_X64=C:\node-x64\node.exe
 *
 * On other hosts EMULATOR_ARM64 or EMULATOR_X64 may hold a command prefix, for instance `qemu-aarch64 -L /sysroot`.
 */
import { spawnSync } from 'node:child_process'

const prefix = (/** @type {string | undefined} */ s) => (s ? s.split(' ') : [])
/** @returns {{ label: string, command: string[] }[]} */
export const nodes = () => {
	const out = []
	for (const arch of ['arm64', 'x64']) {
		const exe = process.env[`NODE_${arch.toUpperCase()}`]
		if (exe) out.push({ label: arch, command: [...prefix(process.env[`EMULATOR_${arch.toUpperCase()}`]), exe] })
	}
	if (out.length === 0) out.push({ label: process.arch, command: [process.execPath] })
	for (const node of out) {
		const [command = '', ...args] = node.command
		const real = spawnSync(command, [...args, '-p', 'process.arch'], { encoding: 'utf8' }).stdout?.trim()
		if (real !== node.label)
			throw new Error(`${node.command.join(' ')} reports ${real ?? 'nothing'}, expected ${node.label}`)
	}
	return out
}
