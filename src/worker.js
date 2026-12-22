// Reads all session logs off the main thread, so dsh does not freeze meanwhile.
import { parentPort, workerData } from 'node:worker_threads'
import { overview } from './overview.js'
import { printOverview } from './print.js'

const view = overview(workerData.home, workerData.days)
parentPort.postMessage(view === undefined ? undefined : printOverview(view, { chat: true }))
