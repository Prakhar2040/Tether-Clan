import { paths } from './config.js'
import { writeJsonAtomic } from './util.js'

// npm run ctl -- pause|run|stop|report   (stop --report also writes a final report)
const cmd = process.argv[2]
if (!['run', 'pause', 'stop', 'report'].includes(cmd)) {
  console.error('Usage: npm run ctl -- run|pause|stop|report [--report]')
  process.exit(1)
}
writeJsonAtomic(paths().control, { command: cmd, at: new Date().toISOString(), ...(cmd === 'stop' && process.argv.includes('--report') ? { report: true } : {}) })
console.log(`Sent: ${cmd}`)
