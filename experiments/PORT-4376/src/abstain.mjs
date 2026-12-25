/**
 * Thrown whenever this front end meets something it does not model exactly.
 * It is not a failure: the engine hands the file to solc instead. Guessing is the only real bug here.
 */
export class Abstain extends Error {
	/**
	 * @param {string} reason short machine-readable reason, used in coverage statistics
	 * @param {string} [detail]
	 */
	constructor(reason, detail) {
		super(detail === undefined ? reason : `${reason}: ${detail}`)
		this.name = 'Abstain'
		this.reason = reason
	}
}
