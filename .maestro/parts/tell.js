// Gives apps/ios/maestro/run.mjs an order: ride, stand, up or down.
const answer = http.get(`http://localhost:3260/${ORDER}`)
if (answer.body !== ORDER) throw new Error(`the runner did not take "${ORDER}"`)
