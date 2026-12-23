/** One night in its own process, so a test can kill it: node night-child.mjs <folder> <call to hang at> [--resume] */
import path from 'node:path';
import { runShift } from '../src/night/shift.mjs';
import { HOUR, START, company, jobAt, makeConfig, makeWorld } from './night.mjs';

const [dir, hangAt, resume] = process.argv.slice(2);
const { deps, now } = makeWorld({ dir, hangAt, world: [{ company: company('Lumen', 'lumen'), jobs: [jobAt('Lumen')] }] });
const outcome = await runShift({ config: makeConfig(dir, { stopAt: new Date(START + HOUR).toISOString() }), // too short for a second look at the boards
  runDir: path.join(dir, 'run'), resume: resume === '--resume', deps, now });
process.stdout.write(`${JSON.stringify(outcome)}\n`);
process.exit(0);
