const { spawn } = require('node:child_process');
const path = require('node:path');

(async () => {
  const { createServer } = await import('vite');
  const server = await createServer({ root: path.resolve(__dirname, '..'), server: { host: '127.0.0.1', port: 1430, strictPort: true } });
  try {
    await server.listen();
    for (const file of process.argv.slice(2)) {
      const child = spawn(process.execPath, [path.join(__dirname, file)], { stdio: 'inherit', env: { ...process.env, MEMOPAWS_E2E_BASE_URL: 'http://127.0.0.1:1430', MEMOPAWS_BASE_URL: 'http://127.0.0.1:1430' } });
      const code = await new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject); });
      if (code) throw new Error(`${file}: exit ${code}`);
    }
  } finally { await server.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
