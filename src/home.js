import { homedir } from 'node:os'
import { join } from 'node:path'

/** The folder where dsh keeps sessions and settings. */
export const dshHome = () => process.env.DSH_HOME?.trim().replace(/^~(?=$|[\\/])/, homedir()) || join(homedir(), '.dsh')
