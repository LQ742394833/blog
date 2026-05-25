import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';

function devShellBridge() {
  let shell = null;
  let queue = Promise.resolve();
  let enabled = false;

  function ensureShell() {
    if (!enabled) {
      return null;
    }
    if (shell && !shell.killed) {
      return shell;
    }
    shell = spawn('powershell', [
      '-NoLogo',
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-NoExit',
      '-Command',
      '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8',
    ], {
      stdio: 'pipe',
      windowsHide: true,
    });
    shell.stdin.setDefaultEncoding('utf8');
    return shell;
  }

  function execute(command) {
    queue = queue.then(() => new Promise((resolve) => {
      const process = ensureShell();
      if (!process) {
        resolve({
          exitCode: 1,
          stdout: '',
          stderr: 'Dev shell bridge is not enabled.',
          durationMs: 0,
        });
        return;
      }
      const marker = `__AI_TERMINAL_DONE_${Date.now()}_${Math.random().toString(16).slice(2)}__`;
      const started = performance.now();
      let stdout = '';
      let stderr = '';
      let settled = false;

      const cleanup = () => {
        process.stdout.off('data', onStdout);
        process.stderr.off('data', onStderr);
        clearTimeout(timer);
      };
      const finish = (exitCode = 0) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        stdout = stdout.replace(marker, '').trimStart();
        resolve({
          exitCode,
          stdout,
          stderr,
          durationMs: Math.round(performance.now() - started),
        });
      };
      const onStdout = (chunk) => {
        stdout += chunk.toString();
        if (stdout.includes(marker)) {
          finish(0);
        }
      };
      const onStderr = (chunk) => {
        stderr += chunk.toString();
      };
      const timer = setTimeout(() => {
        finish(124);
      }, 120000);

      process.stdout.on('data', onStdout);
      process.stderr.on('data', onStderr);
      process.stdin.write(`${command}\nWrite-Output "${marker}"\n`);
    }));
    return queue;
  }

  return {
    name: 'dev-shell-bridge',
    apply: (_config, env) => env.command === 'serve' && process.env.VITEST !== 'true',
    configureServer(server) {
      enabled = true;
      ensureShell();
      server.httpServer?.once('close', () => {
        shell?.kill();
        shell = null;
      });

      server.middlewares.use('/__dev__/warmup', (_req, res) => {
        ensureShell();
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: true }));
      });

      server.middlewares.use('/__dev__/execute', (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end('Method not allowed');
          return;
        }

        let body = '';
        req.on('data', (chunk) => {
          body += chunk;
        });
        req.on('end', () => {
          try {
            const payload = JSON.parse(body || '{}');
            const command = String(payload.command || '').trim();
            if (!command) {
              res.statusCode = 400;
              res.end(JSON.stringify({ error: 'Command is required.' }));
              return;
            }

            execute(command).then((result) => {
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify(result));
            });
          } catch (error) {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
          }
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), devShellBridge()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
});
