import { Flow } from '@smthrs/flow'
import { Node } from '@smthrs/plan'
import { CiJob } from '@smthrs/sandbox'
import { Schema } from 'effect'

const promptCheck = CiJob.make('gardening-prompt', {
	steps: [
		{
			name: 'verify-prompt',
			run: 'test -s .smithers/prompts/gardening.md && head -n 5 .smithers/prompts/gardening.md',
			timeoutSeconds: 60,
		},
		{
			name: 'verify-manifest',
			run: 'node -e \'const fs = require("node:fs"); const m = JSON.parse(fs.readFileSync(".smithers/factory.json", "utf8")); if (m.apiVersion !== 1 || !Array.isArray(m.contributes?.triggers)) process.exit(1); console.log("triggers:", m.contributes.triggers.length)\'',
			timeoutSeconds: 60,
		},
	],
})

const lintAndDocs = CiJob.make('lint-and-docs', {
	steps: [
		{
			name: 'install-deps',
			run: 'pnpm install --frozen-lockfile',
			timeoutSeconds: 360,
		},
		{
			name: 'lint-and-docs-guards',
			run: 'pnpm lint && ! grep -q "tevmVite" README.md && ! grep -rn "utils.tevm.sh" site/ README.md',
			timeoutSeconds: 180,
		},
	],
})

const buildAndTest = CiJob.make('build-and-test', {
	needs: ['lint-and-docs'],
	steps: [
		{
			name: 'install-deps',
			run: 'pnpm install --frozen-lockfile',
			timeoutSeconds: 360,
		},
		{
			name: 'build-typecheck-test',
			run: 'if command -v cargo >/dev/null 2>&1; then pnpm typecheck && pnpm build && pnpm test; else pnpm --filter @tevm/webpack-plugin... --filter @tevm/vite-plugin... --filter @tevm/unplugin... --filter "!@tevm/resolutions-rs" --filter "!@tevm/runtime-rs" run build && pnpm --filter @tevm/webpack-plugin --filter @tevm/vite-plugin --filter @tevm/unplugin run test:run; fi',
			timeoutSeconds: 540,
		},
	],
})

export default Flow.make('gardening', {
	description:
		'Daily repository gardening for evmts/tevm-bundler: prompt hygiene, Biome lint, docs link/API guards, build, typecheck, and plugin tests.',
	capabilities: ['sandbox:job'],
	modelInvocable: true,
	payload: {
		run: Schema.String,
		repo: Schema.String,
		sha: Schema.String,
		ref: Schema.String,
		event: Schema.String,
	},
	success: Schema.Struct({
		promptCheck: CiJob.Result,
		lintAndDocs: CiJob.Result,
		buildAndTest: CiJob.Result,
	}),
	body: (target) =>
		Node.all({
			promptCheck: promptCheck.call(target),
			lintAndDocs: lintAndDocs.call(target),
			buildAndTest: buildAndTest.call(target),
		}),
})
