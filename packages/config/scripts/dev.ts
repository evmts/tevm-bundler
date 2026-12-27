import { runFixture, validFixtureNames } from './runFixture.js'

validFixtureNames.forEach((fixtureName) => {
	console.log(`Running fixture: ${fixtureName}\n\n`)
	runFixture(fixtureName)
})
