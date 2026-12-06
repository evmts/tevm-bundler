import { Flow } from '@smthrs/flow'
import { Node } from '@smthrs/plan'
import { CiJob } from '@smthrs/sandbox'
import { Schema } from 'effect'

const depsBuildTest = CiJob.make('deps-build-test', {
	steps: [
		{
			name: 'install-and-lint',
			run: 'pnpm install --frozen-lockfile && pnpm lint',
			timeoutSeconds: 360,
		},
		{
			name: 'build-typecheck-and-test',
			run: 'if command -v cargo >/dev/null 2>&1; then pnpm typecheck && pnpm build && pnpm test; else pnpm --filter @tevm/webpack-plugin... --filter @tevm/vite-plugin... --filter @tevm/unplugin... --filter "!@tevm/resolutions-rs" --filter "!@tevm/runtime-rs" run build && pnpm --filter @tevm/webpack-plugin --filter @tevm/vite-plugin --filter @tevm/unplugin run test:run; fi',
			timeoutSeconds: 540,
		},
	],
})

const oidcAndDocsHygiene = CiJob.make('oidc-and-docs-hygiene', {
	steps: [
		{
			name: 'verify-oidc-and-links',
			run: 'test -s .github/workflows/release.yml && grep -q "id-token: write" .github/workflows/release.yml && ! grep -q "registry-url:" .github/workflows/release.yml && ! grep -q "NPM_TOKEN" .github/workflows/release.yml && ! grep -q "tevmVite" README.md && ! grep -rn "utils.tevm.sh" site/ README.md',
			timeoutSeconds: 60,
		},
		{
			name: 'build-docs-site',
			run: 'pnpm install --frozen-lockfile && pnpm docs:build',
			timeoutSeconds: 360,
		},
	],
})

export default Flow.make('deps-rebuild', {
	description:
		'Daily @tevm/* and viem dependency rebuild, OIDC release workflow guard, and docs build check for evmts/tevm-bundler.',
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
		depsBuildTest: CiJob.Result,
		oidcAndDocsHygiene: CiJob.Result,
	}),
	body: (target) =>
		Node.all({
			depsBuildTest: depsBuildTest.call(target),
			oidcAndDocsHygiene: oidcAndDocsHygiene.call(target),
		}),
})
